import { describe, expect, test } from "vitest";
import { BOTS, SEED_EVENTS, botPick, deriveState } from "../src/index";
import { BRONZE, H1_TOP_SCORER, PREDICTIONS, Q1_LEADER, type MatchPrediction } from "./predictions.fixture";

const picksAtLock = (cycle: number, p: MatchPrediction) => {
  const state = deriveState(SEED_EVENTS, p.lockAtSequence);
  const tally = p.resolveOn === "player" ? state.pointsByPlayer : state.scoreByTeam;
  return BOTS.map((bot) => botPick(cycle, p.id, bot, p.options, tally));
};

describe("bots", () => {
  test("are Chalk, Flip and Rebel, with their skills", () => {
    expect(BOTS.map(({ name, skill }) => ({ name, skill }))).toEqual([
      { name: "Chalk", skill: 0.85 },
      { name: "Flip", skill: 0.55 },
      { name: "Rebel", skill: 0.3 },
    ]);
  });

  // Picks are listed in the order Chalk, Flip, Rebel.
  test.each([
    { cycle: 1, p: Q1_LEADER, picks: ["team_fra", "team_fra", "team_aus"] },
    { cycle: 1, p: H1_TOP_SCORER, picks: ["player_mills", "player_mills", "player_fournier"] },
    { cycle: 1, p: BRONZE, picks: ["team_aus", "team_aus", "team_fra"] },
    { cycle: 2, p: Q1_LEADER, picks: ["team_aus", "team_fra", "team_fra"] },
    { cycle: 2, p: H1_TOP_SCORER, picks: ["player_mills", "player_mills", "player_fournier"] },
    { cycle: 2, p: BRONZE, picks: ["team_aus", "team_fra", "team_fra"] },
    { cycle: 3, p: Q1_LEADER, picks: ["team_aus", "team_aus", "team_fra"] },
    { cycle: 3, p: H1_TOP_SCORER, picks: ["player_mills", "player_mills", "player_fournier"] },
    { cycle: 3, p: BRONZE, picks: ["team_aus", "team_aus", "team_aus"] },
  ])("make their seeded picks for $p.id in loop $cycle", ({ cycle, p, picks }) => {
    expect(picksAtLock(cycle, p)).toEqual(picks);
  });

  test.each([
    { cycle: 1, picks: ["c", "a", "c"] },
    { cycle: 2, picks: ["b", "a", "b"] },
    { cycle: 3, picks: ["a", "c", "c"] },
    { cycle: 4, picks: ["c", "a", "c"] },
  ])("make a seeded pick without any information in loop $cycle", ({ cycle, picks }) => {
    expect(BOTS.map((bot) => botPick(cycle, "pred_test", bot, ["a", "b", "c"], {}))).toEqual(picks);
  });

  test("never call Math.random", () => {
    const original = Math.random;
    let calls = 0;
    Math.random = () => {
      calls += 1;
      return original();
    };
    try {
      for (const cycle of [1, 2, 3]) {
        for (const p of PREDICTIONS) picksAtLock(cycle, p);
        for (const bot of BOTS) botPick(cycle, "pred_test", bot, ["a", "b", "c"], {});
      }
    } finally {
      Math.random = original;
    }
    expect(calls).toBe(0);
  });
});
