import { describe, expect, test } from "vitest";
import {
  deriveClock, halfTimeLeftOf, loopMsOf, loopStartOf, sequenceStartOf, type Clock, type ClockAnchor,
} from "../src/index";

const BASE = 1_700_000_000_123;
const WITHOUT: ClockAnchor = { baseStartedAt: BASE, lastSequence: 73, tickMs: 1500, pauseMs: 15_000 };
const WITH: ClockAnchor = { ...WITHOUT, halfTimeMs: 15_000 };

describe("without a half-time", () => {
  // The clock as it was before the half-time existed, written here on purpose.
  function formerClock(elapsed: number): Clock {
    const playMs = 73 * 1500, loopMs = playMs + 15_000;
    const within = elapsed % loopMs;
    return {
      cycleIndex: Math.floor(elapsed / loopMs) + 1,
      seq: within < playMs ? Math.floor(within / 1500) + 1 : 73,
      paused: within >= playMs,
    };
  }

  test.each([
    { label: "missing", anchor: WITHOUT },
    { label: "0", anchor: { ...WITHOUT, halfTimeMs: 0 } },
  ])("halfTimeMs $label: the same clock as before, at every millisecond of two loops", ({ anchor }) => {
    let differences = 0;
    for (let elapsed = 0; elapsed < 2 * 124_500; elapsed++) {
      const expected = formerClock(elapsed), clock = deriveClock(anchor, BASE + elapsed);
      const isSame = clock.cycleIndex === expected.cycleIndex && clock.seq === expected.seq && clock.paused === expected.paused;
      if (!isSame || halfTimeLeftOf(anchor, BASE + elapsed) !== 0) differences++;
    }
    expect(differences).toBe(0);
  });
});

describe("with a half-time of 15 seconds", () => {
  test.each([
    { sequence: 31, startsAt: 45_000 },
    { sequence: 32, startsAt: 57_000 },
    { sequence: 33, startsAt: 63_000 },
    { sequence: 60, startsAt: 103_500 },
  ])("sequence $sequence starts at $startsAt ms", ({ sequence, startsAt }) => {
    expect(sequenceStartOf(WITH, sequence)).toBe(startsAt);
    expect(deriveClock(WITH, BASE + startsAt - 1)).toEqual({ cycleIndex: 1, seq: sequence - 1, paused: false });
    expect(deriveClock(WITH, BASE + startsAt)).toEqual({ cycleIndex: 1, seq: sequence, paused: false });
  });

  test("the final break starts at 124,500 ms", () => {
    expect(sequenceStartOf(WITH, 74)).toBe(124_500);
    expect(deriveClock(WITH, BASE + 124_499)).toEqual({ cycleIndex: 1, seq: 73, paused: false });
    expect(deriveClock(WITH, BASE + 124_500)).toEqual({ cycleIndex: 1, seq: 73, paused: true });
  });

  test("the loop ends at 139,500 ms", () => {
    expect(loopMsOf(WITH)).toBe(139_500);
    expect(deriveClock(WITH, BASE + 139_499)).toEqual({ cycleIndex: 1, seq: 73, paused: true });
    expect(deriveClock(WITH, BASE + 139_500)).toEqual({ cycleIndex: 2, seq: 1, paused: false });
  });

  test.each([
    { elapsed: 46_499, left: 0, seq: 31 },
    { elapsed: 46_500, left: 15_000, seq: 31 },
    { elapsed: 56_999, left: 4_501, seq: 31 },
    { elapsed: 57_000, left: 4_500, seq: 32 },
    { elapsed: 61_499, left: 1, seq: 32 },
    { elapsed: 61_500, left: 0, seq: 32 },
  ])("$left ms of half-time are left at $elapsed ms, in any loop", ({ elapsed, left, seq }) => {
    for (const cycleIndex of [-1, 0, 1, 2, 1_000]) {
      const now = BASE + (cycleIndex - 1) * 139_500 + elapsed;
      expect(halfTimeLeftOf(WITH, now)).toBe(left);
      expect(deriveClock(WITH, now)).toEqual({ cycleIndex, seq, paused: false }); // never the final break
    }
  });
});

describe("start of a loop", () => {
  test.each([-1_000, -1, 0, 1, 2, 1_000])("loop %i starts where the clock enters it, with and without a half-time", (cycleIndex) => {
    for (const anchor of [WITHOUT, WITH]) {
      const start = loopStartOf(anchor, cycleIndex);
      expect(start).toBe(BASE + (cycleIndex - 1) * (anchor === WITH ? 139_500 : 124_500));
      expect(deriveClock(anchor, start)).toEqual({ cycleIndex, seq: 1, paused: false });
      expect(deriveClock(anchor, start - 1)).toEqual({ cycleIndex: cycleIndex - 1, seq: 73, paused: true });
    }
  });
});
