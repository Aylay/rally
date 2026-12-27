// clock.ts — the shared clock, DERIVED from the anchor. No sequence is ever stored.
// Every time of the match is computed here. This file imports nothing: Node can load it directly.

export interface ClockAnchor {
  baseStartedAt: number;   // start of loop 1, in ms
  lastSequence: number;
  tickMs: number;          // duration of a sequence
  pauseMs: number;         // break after the last sequence
  halfTimeMs?: number;     // break between the second and the third quarter, none by default
}

/** The durations of a loop, whatever the time it starts. */
export type ClockTiming = Omit<ClockAnchor, "baseStartedAt">;

export interface Clock {
  cycleIndex: number;      // current loop, starting at 1
  seq: number;             // current sequence, held at the last one during the break
  paused: boolean;         // the break after the last sequence, never the half-time
}

// The half-time adds no sequence: it makes the end of Q2 and the start of Q3 last longer.
export const END_OF_Q2 = 31;
export const START_OF_Q3 = 32;
const Q3_LEAD_MS = 4_500; // the end of the half-time, which belongs to the start of Q3

/**
 * Start of a sequence, in ms since the start of the loop. For `lastSequence + 1`: start of the
 * break after the last sequence.
 */
export function sequenceStartOf(timing: ClockTiming, sequence: number): number {
  const { tickMs, halfTimeMs = 0 } = timing;
  const leadMs = Math.min(halfTimeMs, Q3_LEAD_MS);
  return (sequence - 1) * tickMs
    + (sequence > END_OF_Q2 ? halfTimeMs - leadMs : 0)
    + (sequence > START_OF_Q3 ? leadMs : 0);
}

/** Duration of a loop, its breaks included. */
export const loopMsOf = (timing: ClockTiming): number =>
  sequenceStartOf(timing, timing.lastSequence + 1) + timing.pauseMs;

/** Time since the start of the current loop. Stays positive even before the anchor. */
function withinLoop(anchor: ClockAnchor, nowMs: number): number {
  const loopMs = loopMsOf(anchor);
  return (((nowMs - anchor.baseStartedAt) % loopMs) + loopMs) % loopMs;
}

/**
 * Position of the match at `nowMs`. The caller gives the time, already corrected by its
 * clock offset: the engine never reads the clock of the machine.
 */
export function deriveClock(anchor: ClockAnchor, nowMs: number): Clock {
  const within = withinLoop(anchor, nowMs);
  let seq = 1;
  while (seq < anchor.lastSequence && within >= sequenceStartOf(anchor, seq + 1)) seq++;
  return {
    cycleIndex: Math.floor((nowMs - anchor.baseStartedAt) / loopMsOf(anchor)) + 1,
    seq,
    paused: within >= sequenceStartOf(anchor, anchor.lastSequence + 1),
  };
}

/** Start of the loop `cycleIndex`, in ms: the instant when `deriveClock` enters it. */
export function loopStartOf(anchor: ClockAnchor, cycleIndex: number): number {
  return anchor.baseStartedAt + (cycleIndex - 1) * loopMsOf(anchor);
}

/** What is left of the half-time at `nowMs`, in ms. 0 outside. It starts once the end of Q2 has lasted `tickMs`. */
export function halfTimeLeftOf(anchor: ClockAnchor, nowMs: number): number {
  const { tickMs, halfTimeMs = 0 } = anchor;
  const elapsed = withinLoop(anchor, nowMs) - sequenceStartOf(anchor, END_OF_Q2) - tickMs;
  return elapsed >= 0 && elapsed < halfTimeMs ? halfTimeMs - elapsed : 0;
}
