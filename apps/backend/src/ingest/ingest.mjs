// The rules of the feed: which messages are kept, counted or refused, and what the room is told.
// No AWS here: the store, the broadcast, the clock and the switch are given.
import { deriveClock, feedIdOf, loopStartOf } from "../../../../packages/engine/src/index.ts";
import { checkMessage } from "./messages.mjs";
import { feedMessage } from "./outgoing.mjs";

const MAX_MESSAGES = 100;
const FEED_TTL_MS = 60 * 60_000; // the messages are only read during their loop

/**
 * `now()` gives the time in ms. `broadcast(message)` sends to the whole room and never throws: it gives
 * the number of connections reached, or null. Returns the function that handles one call.
 */
export function createIngest({ store, broadcast, now, isFeedOn }) {
  return async function handle(input) {
    // Read once, before anything else: a slow table must not make a message look less early.
    const at = now();
    const { cycleIndex, isCatchUp, messages } = input ?? {};
    if (!Array.isArray(messages) || messages.length > MAX_MESSAGES) throw new Error("malformed");

    // `delivered`: how many connections received the messages. Null when nothing could be sent.
    const counts = { accepted: 0, duplicates: 0, refused: 0, delivered: null };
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
    const kept = []; // what the room is told, in the order of the call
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
        if (ok) {
          counts[previous ? "duplicates" : "accepted"]++;
          // As the table now has it. A simultaneous copy has its own count.
          kept.push({ body, receivedAt: previous?.receivedAt ?? at, count: (previous?.count ?? 0) + 1 });
        } else if (current?.body !== body) {
          refuse("conflict");
        } // Otherwise a catch-up found the message already kept: there is nothing to count, or to tell.
      } catch (e) {
        failures.push(e); // the other messages are still written
      }
    }
    // After the writes: a page that asks for the loop once told finds these messages in the table.
    if (kept.length > 0) counts.delivered = await broadcast(feedMessage({ cycleIndex, isSnapshot: false, items: kept }));
    finish();
    if (failures.length > 0) throw failures[0];
    return counts;
  };
}
