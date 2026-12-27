import { describe, expect, test } from "vitest";
import { START_OF_Q3, activationOf, type Activation, type Campaign } from "../src/index";

const campaign = (predictionId: Campaign["predictionId"], isActive = true): Campaign => ({ id: "test-campaign", predictionId, isActive });
const SEQUENCES = Array.from({ length: 73 }, (_, i) => i + 1);

const timeline = (c: Campaign, isCorrect: boolean, hasHalfTime?: boolean) =>
  SEQUENCES.map((seq) => activationOf(c, { seq, loopStartedAt: null, isCorrect, hasHalfTime }));

// Every sequence outside the given ranges, bounds included, is expected to be null.
type Range = [Activation, from: number, to: number];
const expected = (ranges: Range[]) =>
  SEQUENCES.map((seq) => ranges.find(([, from, to]) => seq >= from && seq <= to)?.[0] ?? null);

describe("activation over the 73 sequences, with a half-time", () => {
  test.each<{ predictionId: Campaign["predictionId"]; isCorrect: boolean; ranges: Range[] }>([
    { predictionId: "pred_h1_topscorer", isCorrect: false, ranges: [["presented", 17, 31]] },
    { predictionId: "pred_h1_topscorer", isCorrect: true, ranges: [["presented", 17, 30], ["win", 31, 31]] },
    // The half-time changes nothing for the others.
    { predictionId: "pred_q1_leader", isCorrect: true, ranges: [["presented", 3, 15], ["win", 16, 21]] },
    { predictionId: "pred_bronze", isCorrect: true, ranges: [["presented", 32, 71], ["win", 72, 73]] },
  ])("$predictionId, correct pick $isCorrect", ({ predictionId, isCorrect, ranges }) => {
    expect(timeline(campaign(predictionId), isCorrect, true)).toEqual(expected(ranges));
  });

  test("nothing from the opening of the third prediction, whatever the pick", () => {
    for (const isCorrect of [false, true]) {
      expect(timeline(campaign("pred_h1_topscorer"), isCorrect, true).slice(START_OF_Q3 - 1)).toEqual(Array(42).fill(null));
    }
  });

  test("false is the same as missing", () => {
    for (const isCorrect of [false, true]) {
      expect(timeline(campaign("pred_h1_topscorer"), isCorrect, false)).toEqual(timeline(campaign("pred_h1_topscorer"), isCorrect));
    }
  });

  test("an inactive campaign shows nothing", () => {
    expect(timeline(campaign("pred_h1_topscorer", false), true, true)).toEqual(expected([]));
  });
});
