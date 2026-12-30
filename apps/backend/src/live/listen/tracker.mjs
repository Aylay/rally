// The match as a listener knows it: the state of the engine, the closed questions, and what is not written yet.
// Pure: the time is always given. The rules of the match are in the engine.
import {
  applyMessage, closeQuestions, createFootballMatch, openGap, reachedTime,
} from "../../../../../packages/engine/src/index.ts";
import { isSameTotal } from "../made-up.mjs";
import { momentAt } from "../played.mjs";

const MINUTE_MS = 60_000;
const MAX_PLAYS = 99; // written at once: a transaction has 100 items at most, and the match is one of them
const LAST_WORD_MS = 2 * MINUTE_MS;     // after the confirmation: the time of a last correction
const UNCONFIRMED_MS = 10 * MINUTE_MS;  // after the end of a match that the source does not confirm
const BREAKS_MS = { 1: 6 * MINUTE_MS, 2: 20 * MINUTE_MS, 3: 6 * MINUTE_MS }; // expected length, by quarter that ends

/**
 * `live` and `plays`: the match as it was written, by this listener's predecessor. `takenAt`: when the lease was taken.
 * `speed`: of the time of the match, for a made-up one. The other delays are always in real time.
 */
export function createTracker({ live, plays, startAt, takenAt, quarterCloseLeadMs, speed = 1 }) {
  let state = live.state ? { ...JSON.parse(live.state), plays } : createFootballMatch();
  let closed = live.closed ? JSON.parse(live.closed) : {};
  let { sourceAt, clockAt, phaseAt } = live;
  let confirmedAt = state.isConfirmed ? takenAt : undefined;
  let lastConnection; // the one whose messages were applied last
  const unsaved = new Map(); // number → play, or null once removed
  let version = 0;           // goes up with each change that must be written at once
  let savedVersion = 0;

  function close(time, totals) {
    const next = closeQuestions(closed, time, totals);
    if (next === closed) return;
    closed = next;
    version += 1;
  }

  function apply({ message, receivedAt }) {
    const before = state;
    let update = applyMessage(before, message, receivedAt);
    const touched = new Set([...unsaved.keys(), ...update.changes.map(({ play }) => play.n)]);
    if (update.changes.length > 0 && touched.size > MAX_PLAYS) {
      update = applyMessage(before, { ...message, totals: "refused" }, receivedAt);
    }
    ({ state } = update);
    for (const { change, play } of update.changes) unsaved.set(play.n, change === "removed" ? null : play);
    // The quarter counts too: after lost messages, a break may follow the previous one.
    const hasMoved = state.phase !== before.phase || state.quarter !== before.quarter;
    if (hasMoved) phaseAt = receivedAt;
    if (state.isConfirmed) confirmedAt ??= receivedAt;
    if (message.label?.kind === "clock" && !update.notes.includes("inconsistent-total")) clockAt = receivedAt;
    if (update.changes.length > 0 || hasMoved || state.isConfirmed !== before.isConfirmed) version += 1;
    close(reachedTime(state), before.totals);
    return update.notes;
  }

  /** The quarter to come and when it should start, or undefined. */
  function nextStart() {
    if (state.phase === "before") return { quarter: 1, at: startAt };
    if (state.phase !== "break" || !BREAKS_MS[state.quarter]) return undefined;
    return { quarter: state.quarter + 1, at: phaseAt + BREAKS_MS[state.quarter] / speed };
  }

  return {
    get state() { return state; },
    get isUrgent() { return version !== savedVersion; },

    /**
     * Applies messages of a connection, `[{ message, receivedAt }]`, and gives the notes of the engine.
     * The first ones of a connection come after a time when nothing was heard. Those that come before the
     * last total already known are counted in it: applying them would remove points, then add them again.
     */
    receive(connection, messages) {
      if (messages.length === 0) return [];
      let first = 0;
      if (connection !== lastConnection) {
        first = Math.max(0, messages.findLastIndex(({ message }) => isSameTotal(message.totals, state.totals)));
        state = openGap(state);
        lastConnection = connection;
      }
      return messages.slice(first).flatMap(apply);
    },

    /** Any message of the match shows that the source is alive, even one that the engine does not use. */
    hear(receivedAt) { sourceAt = receivedAt; },

    /** Closes what the time alone closes, without any message. */
    closeByTime(now) {
      if (state.phase === "playing") close(momentAt(state, clockAt, now, speed), state.totals);
      const next = quarterCloseLeadMs > 0 ? nextStart() : undefined;
      if (next && now >= next.at - quarterCloseLeadMs) close({ quarter: next.quarter, clock: 0 }, state.totals);
    },

    /** When the listening ends for good. A listener that comes late still gives the source the time to speak. */
    endsAt() {
      if (confirmedAt !== undefined) return confirmedAt + LAST_WORD_MS;
      return state.phase === "full" ? Math.max(phaseAt + UNCONFIRMED_MS, takenAt + LAST_WORD_MS) : Infinity;
    },

    /** What to write now. `plays`: every play changed since the last write that succeeded. `state` and `closed`: as objects. */
    draft() {
      const { plays: _, ...rest } = state;
      return {
        fields: { state: JSON.stringify(rest), closed: JSON.stringify(closed), phase: state.phase, sourceAt, clockAt, phaseAt },
        plays: [...unsaved], version, state, closed,
      };
    },

    /** The draft is written. A play changed again in the meantime is still to be written. */
    saved({ plays: written, version: writtenVersion }) {
      for (const [n, play] of written) if (unsaved.get(n) === play) unsaved.delete(n);
      savedVersion = writtenVersion;
    },
  };
}
