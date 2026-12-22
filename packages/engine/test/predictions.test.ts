import { describe, expect, test } from "vitest";
import { SEED_EVENTS, blankState, deriveState, isWinningChoice, resolve } from "../src/index";
import { BRONZE, CORRECT_ANSWERS, H1_TOP_SCORER, PREDICTIONS } from "./predictions.fixture";

describe("predictions", () => {
  test.each(PREDICTIONS)("$id has exactly one correct answer", (p) => {
    expect(resolve(p, deriveState(SEED_EVENTS, p.resolveAtSequence))).toEqual([CORRECT_ANSWERS[p.id]]);
  });

  test.each([
    { sequence: 55, score: 46 },
    { sequence: 59, score: 50 },
  ])("both teams win when tied at $score, at sequence $sequence", ({ sequence, score }) => {
    const state = deriveState(SEED_EVENTS, sequence);
    expect(state.scoreByTeam).toEqual({ team_fra: score, team_aus: score });
    expect(resolve(BRONZE, state)).toEqual(["team_fra", "team_aus"]);
  });

  test.each(PREDICTIONS)("every option of $id wins on a blank state", (p) => {
    expect(resolve(p, blankState("test"))).toEqual(p.options);
  });

  test("a player outside the options never wins, even with more points", () => {
    const state = { ...blankState("test"), pointsByPlayer: { player_decolo: 30, player_mills: 5 } };
    expect(resolve(H1_TOP_SCORER, state)).toEqual(["player_mills"]);
    expect(isWinningChoice(H1_TOP_SCORER, state, "player_decolo")).toBe(false);
  });

  test("isWinningChoice accepts every tied option and refuses the others", () => {
    const state = { ...blankState("test"), pointsByPlayer: { player_ingles: 8, player_fournier: 3, player_mills: 8 } };
    expect(isWinningChoice(H1_TOP_SCORER, state, "player_ingles")).toBe(true);
    expect(isWinningChoice(H1_TOP_SCORER, state, "player_mills")).toBe(true);
    expect(isWinningChoice(H1_TOP_SCORER, state, "player_fournier")).toBe(false);
  });
});
