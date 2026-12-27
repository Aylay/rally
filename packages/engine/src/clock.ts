// clock.ts — the shared clock, DERIVED from the anchor. No sequence is ever stored.

export interface ClockAnchor {
  baseStartedAt: number;   // start of loop 1, in ms
  lastSequence: number;
  tickMs: number;          // duration of a sequence
  pauseMs: number;         // break after the last sequence
}

export interface Clock {
  cycleIndex: number;      // current loop, starting at 1
  seq: number;             // current sequence, held at the last one during the break
  paused: boolean;
}

/**
 * Position of the match at `nowMs`. The caller gives the time, already corrected by its
 * clock offset: the engine never reads the clock of the machine.
 */
export function deriveClock(anchor: ClockAnchor, nowMs: number): Clock {
  const playMs = anchor.lastSequence * anchor.tickMs;
  const cycleMs = playMs + anchor.pauseMs;
  const total = nowMs - anchor.baseStartedAt;
  const within = ((total % cycleMs) + cycleMs) % cycleMs; // stays positive even if `total` is negative
  return {
    cycleIndex: Math.floor(total / cycleMs) + 1,
    seq: within < playMs ? Math.min(Math.floor(within / anchor.tickMs) + 1, anchor.lastSequence) : anchor.lastSequence,
    paused: within >= playMs,
  };
}

/** Start of the loop `cycleIndex`, in ms: the instant when `deriveClock` enters it. */
export function loopStartOf(anchor: ClockAnchor, cycleIndex: number): number {
  const cycleMs = anchor.lastSequence * anchor.tickMs + anchor.pauseMs;
  return anchor.baseStartedAt + (cycleIndex - 1) * cycleMs;
}
