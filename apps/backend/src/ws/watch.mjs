// What starts the simulated feed: an active visitor, when nobody sends it yet. Tells whether it runs.
import { IDLE_MS } from "../feed/lease.mjs";

const ACTIVITY_MS = 60_000; // the last activity is written at most once a minute

/**
 * `startFeed(runId)` starts rally-feed without waiting for it to run.
 * `start` handles the `watch` of a visitor, received at `at`, when the feed is on. It gives the status:
 * "paused" when nobody sends the feed for lack of an active visitor, and "on" otherwise. That includes a
 * start that failed: the page asks again.
 */
export function createWatch({ isFeedOn, lease, startFeed, newRunId }) {
  async function start({ isActive, at, logError }) {
    // Most of the time, this read is all there is to do.
    const { until, activeAt } = await lease.get() ?? {};
    let lastActiveAt = activeAt;
    if (isActive && (activeAt === undefined || at - activeAt >= ACTIVITY_MS)) {
      await lease.noteActivity(at);
      lastActiveAt = at;
    }
    if (until >= at) return "on";
    if (lastActiveAt === undefined || at - lastActiveAt >= IDLE_MS) return "paused";

    const runId = newRunId();
    if (!(await lease.take(runId, at)).ok) return "on"; // a simultaneous visitor came first
    try {
      await startFeed(runId);
    } catch (e) {
      logError("feed-start-failed", e);
      await lease.release(runId);
    }
    return "on";
  }
  return { isFeedOn, start };
}
