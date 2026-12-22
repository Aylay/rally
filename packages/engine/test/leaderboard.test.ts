import { describe, expect, test } from "vitest";
import { BOTS, SEED_EVENTS, computeStandings } from "../src/index";
import { CORRECT_ANSWERS, PREDICTIONS } from "./predictions.fixture";

type Picks = Record<string, Record<string, string>>;

const HUMAN_PICKS: Picks = { Ada: CORRECT_ANSWERS, Bob: { pred_q1_leader: "team_fra" } };

const standings = (cycleIndex: number, seq: number, humanPicks: Picks) =>
  computeStandings({ cycleIndex, seq, events: SEED_EVENTS, predictions: PREDICTIONS, humanPicks, pointsPerHit: 10 });

describe("leaderboard", () => {
  test.each([
    { cycle: 1, seq: 15, rows: ["1 Ada 0", "1 Bob 0", "1 Chalk 0", "1 Flip 0", "1 Rebel 0"] },
    { cycle: 1, seq: 16, rows: ["1 Ada 10", "1 Rebel 10", "3 Bob 0", "3 Chalk 0", "3 Flip 0"] },
    { cycle: 1, seq: 73, rows: ["1 Ada 30", "2 Rebel 20", "3 Bob 0", "3 Chalk 0", "3 Flip 0"] },
    { cycle: 2, seq: 73, rows: ["1 Ada 30", "2 Chalk 10", "2 Flip 10", "2 Rebel 10", "5 Bob 0"] },
  ])("ranks players and bots in loop $cycle at sequence $seq", ({ cycle, seq, rows }) => {
    expect(standings(cycle, seq, HUMAN_PICKS).map((s) => `${s.rank} ${s.name} ${s.points}`)).toEqual(rows);
  });

  test.each(PREDICTIONS)("$id counts from its resolution, not one sequence earlier", (p) => {
    const picks = { Ada: { [p.id]: CORRECT_ANSWERS[p.id] } };
    const pointsAt = (seq: number) => standings(1, seq, picks).find((s) => s.name === "Ada")?.points;
    expect(pointsAt(p.resolveAtSequence - 1)).toBe(0);
    expect(pointsAt(p.resolveAtSequence)).toBe(10);
  });

  test("orders tied names by code units", () => {
    const rows = standings(1, 0, { "Éva": {}, ada: {}, "Zoé": {}, Bob: {} });
    expect(rows.map((s) => s.name)).toEqual(["Bob", "Chalk", "Flip", "Rebel", "Zoé", "ada", "Éva"]);
    expect(rows.map((s) => s.points)).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });

  test("does not depend on the order in which players are given", () => {
    const entries = Object.entries({ ...HUMAN_PICKS, "Éva": {}, ada: {}, "Zoé": CORRECT_ANSWERS });
    const expected = standings(1, 73, Object.fromEntries(entries));
    for (let i = 0; i < entries.length; i++) {
      const rotated = [...entries.slice(i), ...entries.slice(0, i)];
      expect(standings(1, 73, Object.fromEntries(rotated))).toEqual(expected);
      expect(standings(1, 73, Object.fromEntries(rotated.reverse()))).toEqual(expected);
    }
  });

  test("marks only the bots with isBot", () => {
    const rows = standings(1, 73, HUMAN_PICKS);
    expect(rows.filter((s) => s.isBot).map((s) => s.name).sort()).toEqual(BOTS.map((b) => b.name).sort());
    expect(rows.filter((s) => !s.isBot).map((s) => s.name).sort()).toEqual(["Ada", "Bob"]);
  });
});
