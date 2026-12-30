// Replays the recording of a match with the code that listens to it. On the preview only: it reads the tables,
// and neither writes nor starts anything.
import { MADE_UP_SEASON, isMatchId } from "../matches.mjs";
import { answersIn, countUnknown, isSameTotal, parseScript } from "../made-up.mjs";
import { LABEL_LENGTH, MAX_LABELS, applyReceived, readReceived } from "./received.mjs";
import { createListenStore } from "./store.mjs";
import { createTracker } from "./tracker.mjs";

const TICK_MS = 1_000;

/** The listeners in the order in which they took the lease, each with its messages. `items`: by number. */
function readRuns(items) {
  const runs = new Map();
  for (const { listener, takenAt, messages } of items) {
    if (!runs.has(listener)) runs.set(listener, { listener, takenAt, messages: [] });
    runs.get(listener).messages.push(...JSON.parse(messages));
  }
  return [...runs.values()].sort((a, b) => a.takenAt - b.takenAt);
}

export function createReplay({ isPreview, send, matchesTable, playsTable, recordingsTable, quarterCloseLeadMs }) {
  return async function replay({ recording: matchId }) {
    if (!isPreview) throw new Error("not-preview");
    if (!isMatchId(matchId)) throw new Error("malformed-recording");
    const [season, id] = matchId.split("-");
    const store = createListenStore({ send, matchesTable, playsTable, recordingsTable, matchId });
    const runs = readRuns(await store.loadRecording());
    if (runs.length === 0) throw new Error("unknown-recording");
    const [match, recorded] = [await store.loadMatch(), await store.load()];
    if (!match || !recorded.live) throw new Error("unknown-match");
    const script = Number(season) === MADE_UP_SEASON ? parseScript(recorded.live.script) : { speed: 1 };
    if (!script) throw new Error("script-invalid");

    const labels = new Set();
    const connections = new Set();
    let tracker;
    let written = { live: {}, plays: [] };

    runs.forEach(({ listener, takenAt, messages }, i) => {
      // As at the relay: this listener starts from what the previous one has written.
      tracker = createTracker({ ...written, startAt: match.startAt, takenAt, quarterCloseLeadMs, speed: script.speed });

      let batches = []; // the messages received together on a connection: before the lease, all of them
      const nextTakenAt = runs[i + 1]?.takenAt ?? Infinity;
      for (const { connection, receivedAt, ...received } of messages) {
        connections.add(`${listener} ${connection}`);
        const read = readReceived(received, id);
        if (read?.label && labels.size < MAX_LABELS) labels.add(read.label.slice(0, LABEL_LENGTH));
        if (receivedAt >= nextTakenAt) continue; // the next listener has it
        const at = Math.max(receivedAt, takenAt);
        const last = batches.at(-1);
        if (last?.connection !== connection || last.at !== at) batches.push({ connection, at, messages: [] });
        if (read) batches.at(-1).messages.push({ message: read.message, receivedAt });
      }

      let tickAt = takenAt + TICK_MS;
      const tickUntil = (time) => { for (; tickAt <= time; tickAt += TICK_MS) tracker.closeByTime(tickAt); };
      for (const batch of batches) {
        tickUntil(batch.at - 1);
        applyReceived(tracker, batch);
        tracker.saved(tracker.draft());
      }
      if (nextTakenAt !== Infinity) tickUntil(nextTakenAt - 1);
      written = { live: tracker.draft().fields, plays: tracker.state.plays };
    });

    const { state } = tracker;
    const answers = answersIn(state);
    const before = recorded.live.state && { ...JSON.parse(recorded.live.state), plays: recorded.plays };
    const result = {
      matchId, listeners: runs.length, connections: connections.size,
      messages: runs.reduce((sum, { messages }) => sum + messages.length, 0),
      labels: [...labels], totals: state.totals, phase: state.phase, isConfirmed: state.isConfirmed, answers,
      unknownPlays: countUnknown(state),
      isSame: Boolean(before) && isSameTotal(before.totals, state.totals) && JSON.stringify(answersIn(before)) === JSON.stringify(answers),
    };
    console.log(JSON.stringify({ route: "live-listen", reason: "replayed", ...result }));
    return result;
  };
}
