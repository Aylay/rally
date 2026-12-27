// Switches the half-time on or off, as a pure calculation. set-half-time.mjs writes its result.
import { deriveClock, loopMsOf } from "../../../packages/engine/src/clock.ts";

/**
 * The fields to change in `anchor`. The duration of a loop changes with the half-time, so the base
 * moves too: at `nowMs`, the match starts the loop that follows the current one. The number of
 * the loop therefore never goes back.
 */
export function switchHalfTime(anchor, halfTimeMs, nowMs) {
  const { cycleIndex } = deriveClock(anchor, nowMs);
  return { halfTimeMs, baseStartedAt: nowMs - cycleIndex * loopMsOf({ ...anchor, halfTimeMs }) };
}
