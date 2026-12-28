// The rules of the feed: which messages are kept, counted or refused.
// No AWS here: the store, the clock and the switch are given.
import { deriveClock, feedIdOf, loopStartOf } from "../../../../packages/engine/src/index.ts";
import { checkMessage } from "./messages.mjs";

const MAX_MESSAGES = 100;
const FEED_TTL_MS = 60 * 60_000; // the messages are only read during their loop

/** `now()` gives the time in ms. Returns the function that handles one call. */
export function createIngest({ store, now, isFeedOn }) {
  return async function handle(input) {
    // Read once, before anything else: a slow table must not make a message look less early.
    const at = now();
    const { cycleIndex, isCatchUp, messages } = input ?? {};
    if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) throw new Error("malformed");

    const counts = { accepted: 0, duplicates: 0, refused: 0 };
    const refusals = new Map(); // how many messages, by reason
    const refuse = (reason, count = 1) => {
      counts.refused += count;
      refusals.set(reason, (refusals.get(reason) ?? 0) + count);
    };
    // Logs say what happened and how many times, never what a message contains.
    const finish = () => {
      for (const [reason, count] of refusals) {
        if (count > 0) console.log(JSON.stringify({ route: "ingest", reason, count }));
      }
      return counts;
    };

    if (!isFeedOn) {
      refuse("feed_off", messages.length);
      return finish();
    }
    // Read at every call: the half-time can be switched on or off while an instance runs.
    const anchor = await store.getAnchor();
    if (!anchor) throw new Error("anchor-missing");
    if (cycleIndex !== deriveClock(anchor, at).cycleIndex) {
      refuse("wrong_loop", messages.length);
      return finish();
    }

    const elapsedMs = at - loopStartOf(anchor, cycleIndex);
    const failures = [];
    // One after the other: between two contents with the same id, the first of the call is kept.
    for (const raw of messages) {
      const { message, reason } = checkMessage(raw, elapsedMs);
      if (!message) {
        refuse(reason);
        continue;
      }
      const body = JSON.stringify(message);
      try {
        const { ok, previous, current } = await store.keep({
          cycleIndex, id: feedIdOf(message), body, receivedAt: at, expiresAt: at + FEED_TTL_MS, isCatchUp: isCatchUp === true,
        });
        if (ok) counts[previous ? "duplicates" : "accepted"]++;
        else if (current?.body !== body) refuse("conflict");
        // Otherwise a catch-up found the message already kept: there is nothing to count.
      } catch (e) {
        failures.push(e); // the other messages are still written
      }
    }
    finish();
    if (failures.length > 0) throw failures[0];
    return counts;
  };
}
