import { describe, expect, test } from "vitest";
import { CAMPAIGN, PREDICTIONS, activationOf, isCampaignOn, type Activation, type Campaign } from "../src/index";

const campaign = (fields: Partial<Campaign> = {}): Campaign =>
  ({ id: "test-campaign", predictionId: "pred_h1_topscorer", isActive: true, ...fields });

const SEQUENCES = Array.from({ length: 73 }, (_, i) => i + 1);

const timeline = (c: Campaign, isCorrect: boolean, loopStartedAt: number | null = null) =>
  SEQUENCES.map((seq) => activationOf(c, { seq, loopStartedAt, isCorrect }));

// Every sequence outside the given ranges, bounds included, is expected to be null.
type Range = [Activation, from: number, to: number];
const expected = (ranges: Range[]) =>
  SEQUENCES.map((seq) => ranges.find(([, from, to]) => seq >= from && seq <= to)?.[0] ?? null);

const STARTS_AT = "2027-01-07T00:00:00Z";
const ENDS_AT = "2027-01-14T00:00:00Z";
const START_MS = Date.UTC(2027, 0, 7);
const END_MS = Date.UTC(2027, 0, 14);

describe("activation over the 73 sequences", () => {
  test.each<{ predictionId: Campaign["predictionId"]; isCorrect: boolean; ranges: Range[] }>([
    { predictionId: "pred_h1_topscorer", isCorrect: false, ranges: [["presented", 17, 31]] },
    { predictionId: "pred_h1_topscorer", isCorrect: true, ranges: [["presented", 17, 30], ["win", 31, 36]] },
    { predictionId: "pred_q1_leader", isCorrect: false, ranges: [["presented", 3, 16]] },
    { predictionId: "pred_q1_leader", isCorrect: true, ranges: [["presented", 3, 15], ["win", 16, 21]] },
    { predictionId: "pred_bronze", isCorrect: false, ranges: [["presented", 32, 73]] },
    { predictionId: "pred_bronze", isCorrect: true, ranges: [["presented", 32, 71], ["win", 72, 73]] },
  ])("$predictionId, correct pick $isCorrect", ({ predictionId, isCorrect, ranges }) => {
    expect(timeline(campaign({ predictionId }), isCorrect)).toEqual(expected(ranges));
  });

  test.each([
    { why: "inactive", fields: { isActive: false }, loopStartedAt: START_MS },
    { why: "not started", fields: { startsAt: STARTS_AT }, loopStartedAt: START_MS - 1 },
    { why: "ended", fields: { endsAt: ENDS_AT }, loopStartedAt: END_MS },
  ])("nothing at all when the campaign is off: $why", ({ fields, loopStartedAt }) => {
    for (const isCorrect of [false, true]) {
      expect(timeline(campaign(fields), isCorrect, loopStartedAt)).toEqual(expected([]));
    }
  });

  test("a loop started before the end date keeps the campaign until its last sequence", () => {
    const c = campaign({ predictionId: "pred_bronze", endsAt: ENDS_AT });
    expect(timeline(c, false, END_MS - 1)).toEqual(expected([["presented", 32, 73]]));
    expect(timeline(c, true, END_MS - 1)).toEqual(expected([["presented", 32, 71], ["win", 72, 73]]));
  });
});

describe("campaign dates", () => {
  test.each([
    { dates: "both dates", fields: { startsAt: STARTS_AT, endsAt: ENDS_AT }, on: [false, true, true, false] },
    { dates: "a start date only", fields: { startsAt: STARTS_AT }, on: [false, true, true, true] },
    { dates: "an end date only", fields: { endsAt: ENDS_AT }, on: [true, true, true, false] },
    { dates: "no date", fields: {}, on: [true, true, true, true] },
  ])("with $dates, the start is included and the end excluded", ({ fields, on }) => {
    const loopStarts = [START_MS - 1, START_MS, END_MS - 1, END_MS];
    expect(loopStarts.map((ms) => isCampaignOn(campaign(fields), ms))).toEqual(on);
  });

  test("an unknown loop start is on without a date, off with one", () => {
    expect(isCampaignOn(campaign(), null)).toBe(true);
    expect(isCampaignOn(campaign({ startsAt: STARTS_AT }), null)).toBe(false);
    expect(isCampaignOn(campaign({ endsAt: ENDS_AT }), null)).toBe(false);
    expect(isCampaignOn(campaign({ startsAt: STARTS_AT, endsAt: ENDS_AT }), null)).toBe(false);
  });

  test("an inactive campaign is off, whatever its dates", () => {
    expect(isCampaignOn(campaign({ isActive: false }), null)).toBe(false);
    expect(isCampaignOn(campaign({ isActive: false, startsAt: STARTS_AT, endsAt: ENDS_AT }), START_MS)).toBe(false);
  });
});

describe("the campaign file", () => {
  test("presents a prediction that exists", () => {
    expect(PREDICTIONS.map((p) => p.id)).toContain(CAMPAIGN.predictionId);
  });

  test("has valid UTC dates, in order, when it has any", () => {
    const { startsAt, endsAt } = CAMPAIGN;
    for (const date of [startsAt, endsAt]) {
      if (date === undefined) continue;
      // The round trip refuses a date without a time zone and a day that does not exist.
      expect(new Date(date).toISOString().replace(".000Z", "Z")).toBe(date);
    }
    if (startsAt !== undefined && endsAt !== undefined) {
      expect(Date.parse(startsAt)).toBeLessThan(Date.parse(endsAt));
    }
  });
});
