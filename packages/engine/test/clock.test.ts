import { describe, expect, test } from "vitest";
import { deriveClock } from "../src/index";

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
