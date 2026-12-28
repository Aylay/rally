// What starts the simulated feed: an active visitor, when nobody sends it yet.
import { IDLE_MS } from "../feed/lease.mjs";

const ACTIVITY_MS = 60_000; // the last activity is written at most once a minute

/**
 * `startFeed(runId)` starts rally-feed without waiting for it to run.
 * Returns the function that handles the `watch` of a visitor, received at `at`.
 */
export function createWatch({ isFeedOn, lease, startFeed, newRunId }) {
  return async function watch({ isActive, at, logError }) {
    if (!isFeedOn) return;
    // Most of the time, this read is all there is to do.
    const { until, activeAt } = await lease.get() ?? {};
    let lastActiveAt = activeAt;
    if (isActive && (activeAt === undefined || at - activeAt >= ACTIVITY_MS)) {
      await lease.noteActivity(at);
      lastActiveAt = at;
    }
    if (until >= at) return;
    if (lastActiveAt === undefined || at - lastActiveAt >= IDLE_MS) return;

    const runId = newRunId();
    if (!(await lease.take(runId, at)).ok) return; // a simultaneous visitor came first
    try {
      await startFeed(runId);
    } catch (e) {
      logError("feed-start-failed", e);
      await lease.release(runId);
    }
  };
}
