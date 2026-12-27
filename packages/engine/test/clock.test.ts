import { describe, expect, test } from "vitest";
import { deriveClock, loopStartOf } from "../src/index";

const BASE = 1_700_000_000_123;
const ANCHOR = { baseStartedAt: BASE, lastSequence: 73, tickMs: 1500, pauseMs: 15_000 };

describe("shared clock", () => {
  test.each([
    { elapsed: 0, cycleIndex: 1, seq: 1, paused: false },
    { elapsed: 1_499, cycleIndex: 1, seq: 1, paused: false },
    { elapsed: 1_500, cycleIndex: 1, seq: 2, paused: false },
    { elapsed: 14_999, cycleIndex: 1, seq: 10, paused: false },
    { elapsed: 15_000, cycleIndex: 1, seq: 11, paused: false },
    { elapsed: 109_499, cycleIndex: 1, seq: 73, paused: false },
    { elapsed: 109_500, cycleIndex: 1, seq: 73, paused: true },
    { elapsed: 124_499, cycleIndex: 1, seq: 73, paused: true },
    { elapsed: 124_500, cycleIndex: 2, seq: 1, paused: false },
    { elapsed: -1, cycleIndex: 0, seq: 73, paused: true },
  ])("$elapsed ms after the base: loop $cycleIndex, sequence $seq, paused $paused", ({ elapsed, ...clock }) => {
    expect(deriveClock(ANCHOR, BASE + elapsed)).toEqual(clock);
  });
});

describe("start of a loop", () => {
  test.each([
    { cycleIndex: 0, elapsed: -124_500 },
    { cycleIndex: 1, elapsed: 0 },
    { cycleIndex: 2, elapsed: 124_500 },
    { cycleIndex: 1_000, elapsed: 124_375_500 },
  ])("loop $cycleIndex starts $elapsed ms after the base", ({ cycleIndex, elapsed }) => {
    const start = loopStartOf(ANCHOR, cycleIndex);
    expect(start).toBe(BASE + elapsed);
    expect(deriveClock(ANCHOR, start)).toEqual({ cycleIndex, seq: 1, paused: false });
    expect(deriveClock(ANCHOR, start - 1)).toEqual({ cycleIndex: cycleIndex - 1, seq: 73, paused: true });
  });
});
