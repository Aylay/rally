// Applies the final score to a match that nobody listens to any more, with the rules of the listener.
import { isSameTotal } from "../made-up.mjs";
import { createTracker } from "../listen/tracker.mjs";

const MATCH_START = { quarter: 1, clock: 0 };

/**
 * `{ hasChanged, fields, plays }`: what to write, or undefined when the engine refuses the total. A point that the
 * listener never had may come from any moment of the match. When the end was not heard either, it comes after the last
 * known moment, as after any lost connection. Without a `message`, the match as it is.
 */
export function applyFinalScore({ live, plays, startAt, message, now }) {
  const before = live.state && JSON.parse(live.state);
  const state = before?.phase === "full" ? JSON.stringify({ ...before, gapFrom: MATCH_START }) : live.state;
  const tracker = createTracker({ live: message ? { ...live, state } : live, plays, startAt, takenAt: now, quarterCloseLeadMs: 0 });
  if (message) {
    tracker.receive(1, [{ message, receivedAt: now }]);
    if (!tracker.state.isConfirmed || !isSameTotal(message.totals, tracker.state.totals)) return undefined;
  }
  const { fields, plays: changes } = tracker.draft();
  return { hasChanged: !before?.isConfirmed || !isSameTotal(before.totals, tracker.state.totals), fields, plays: changes };
}
