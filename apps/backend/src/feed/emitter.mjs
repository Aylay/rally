// The provider of the simulated feed: plays the script of each loop, and hands every message over
// at its time. No AWS here: the store, the lease, the clock, the wait, the ids and the delivery are given.
import { deriveClock, feedOf, loopStartOf } from "../../../../packages/engine/src/index.ts";
import { IDLE_MS } from "./lease.mjs";

const RENEW_MS = 10_000;
const EMPTY_MS = 30_000; // looked at on each answer: no timer watches the room
const MAX_RUN_MS = 10 * 60_000; // checked after the last message of a loop: a run always ends with a whole loop

// Logs say what happened, never who: a run is never named.
const logStop = (reason, count) => console.log(JSON.stringify({ route: "feed", reason, count }));
const logError = (reason, error) => console.error(JSON.stringify({ route: "feed", reason, error: error?.name }));

/**
 * `now()` gives the time in ms. `wait(ms, signal)` resolves after `ms`, or as soon as `signal` is
 * aborted. `deliver({ cycleIndex, isCatchUp, messages })` gives the answer of rally-ingest.
 * Returns the function that performs one run, from the id written in the lease by its caller.
 */
export function createEmitter({ store, lease, now, wait, newRunId, deliver }) {
  return async function run(given) {
    const startedAt = now();
    const runId = newRunId();
    if (!(await lease.start(given, runId, startedAt)).ok) return logStop("lease-lost", 0);

    let count = 0;
    let emptySince; // when an answer first said that nobody received anything
    let reason; // why the run stops: the first reason found
    const stopping = new AbortController();
    const { signal } = stopping;
    const stop = (why) => {
      reason ??= why;
      stopping.abort();
    };

    // A timer may ring slightly early.
    async function waitUntil(time) {
      while (!signal.aborted && now() < time) await wait(time - now(), signal);
    }

    /** Renews the lease until the run stops, even while a slow call is being answered. Never throws. */
    async function keepLease() {
      let renewAt = startedAt + RENEW_MS;
      for (;;) {
        await waitUntil(renewAt);
        if (signal.aborted) return;
        const at = now();
        renewAt = at + RENEW_MS;
        try {
          const { ok, previous } = await lease.renew(runId, at);
          if (!ok) return stop("lease-lost");
          if (!(at - previous.activeAt < IDLE_MS)) return stop("idle");
        } catch (e) {
          logError("renew-failed", e); // the next renewal may work
        }
      }
    }

    /** `delivered`: connections that received the last messages, or null when it is not known: nothing changes. */
    function noteRoom(delivered) {
      if (delivered > 0) emptySince = undefined;
      if (delivered !== 0) return;
      const at = now();
      emptySince ??= at;
      if (at - emptySince >= EMPTY_MS) stop("empty");
    }

    /** Sends messages in one call, and once more if it fails. After that, they will be missing. */
    async function send(cycleIndex, messages, isCatchUp) {
      count += messages.length;
      for (let tries = 0; tries < 2 && !signal.aborted; tries++) {
        try {
          const { refused, delivered } = await deliver({ cycleIndex, isCatchUp, messages });
          if (refused > 0) stop("refused");
          noteRoom(delivered);
          return;
        } catch (e) {
          logError("send-failed", e);
        }
      }
    }

    /** Plays loop after loop, until the run stops. */
    async function play() {
      while (!signal.aborted) {
        const anchor = await store.getAnchor(); // it may have changed since the last loop
        if (!anchor) return stop("anchor-missing");
        const { cycleIndex } = deriveClock(anchor, now());
        const loopStartedAt = loopStartOf(anchor, cycleIndex);
        const sends = feedOf(cycleIndex, anchor);

        let next = 0;
        /** Everything that is due and not sent yet: what became due during a slow call is not lost. */
        const takeDue = () => {
          const first = next;
          const elapsedMs = now() - loopStartedAt;
          while (next < sends.length && sends[next].sentAt <= elapsedMs) next++;
          return sends.slice(first, next).map(({ message }) => message);
        };

        const missed = takeDue();
        if (missed.length > 0) await send(cycleIndex, missed, true);
        while (next < sends.length) {
          await waitUntil(loopStartedAt + sends[next].sentAt);
          if (signal.aborted) return;
          await send(cycleIndex, takeDue(), false);
        }
        if (now() - startedAt >= MAX_RUN_MS) return stop("duration");
        await waitUntil(loopStartOf(anchor, cycleIndex + 1));
      }
    }

    const keeping = keepLease();
    try {
      await play();
    } finally {
      stopping.abort();
      await keeping; // a renewal under way must not land after the release
      if (reason) logStop(reason, count); // otherwise an error is thrown, and the runtime logs it
      if (reason !== "lease-lost") await lease.release(runId);
    }
  };
}
