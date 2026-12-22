import { describe, expect, test } from "vitest";
import { PREDICTIONS, deriveClock, lifecycle } from "../src/index";

const BASE = 1_700_000_000_123;
const ANCHOR = { baseStartedAt: BASE, lastSequence: 73, tickMs: 1500, pauseMs: 15_000 };

describe("prediction windows", () => {
  test("are those of the three predictions, in match order", () => {
    expect(PREDICTIONS.map((p) => p.id)).toEqual(["pred_q1_leader", "pred_h1_topscorer", "pred_bronze"]);
  });

  test.each([
    { id: "pred_q1_leader", opensAt: 3_000, locksAt: 15_000, resolvesAt: 22_500 },
    { id: "pred_h1_topscorer", opensAt: 24_000, locksAt: 34_500, resolvesAt: 45_000 },
    { id: "pred_bronze", opensAt: 46_500, locksAt: 88_500, resolvesAt: 106_500 },
  ])("$id changes phase at the exact millisecond", ({ id, opensAt, locksAt, resolvesAt }) => {
    const prediction = PREDICTIONS.find((p) => p.id === id)!;
    const phaseAt = (elapsed: number) => lifecycle(prediction, deriveClock(ANCHOR, BASE + elapsed).seq);
    expect([opensAt - 1, opensAt].map(phaseAt)).toEqual(["hidden", "open"]);
    expect([locksAt - 1, locksAt].map(phaseAt)).toEqual(["open", "locked"]);
    expect([resolvesAt - 1, resolvesAt].map(phaseAt)).toEqual(["locked", "resolved"]);
  });
});
