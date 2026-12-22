import { describe, expect, test } from "vitest";
import { SEED_EVENTS, computeStandings, withPresent } from "../src/index";
import { CORRECT_ANSWERS, PREDICTIONS } from "./predictions.fixture";

type Picks = Record<string, Record<string, string>>;

const HUMAN_PICKS: Picks = { Ada: CORRECT_ANSWERS, Bob: { pred_q1_leader: "team_fra" } };

const standings = (seq: number, humanPicks: Picks) =>
  computeStandings({ cycleIndex: 1, seq, events: SEED_EVENTS, predictions: PREDICTIONS, humanPicks });

describe("present players", () => {
  test.each([0, 16, 73])("rank like players without a pick, at sequence %i", (seq) => {
    const expected = standings(seq, { ...HUMAN_PICKS, constructor: {}, "Zoé": {}, Al: {} });
    expect(withPresent(standings(seq, HUMAN_PICKS), ["Zoé", "constructor", "Al"])).toEqual(expected);
  });

  test("appear once, and keep their points if they already have a row", () => {
    const rows = withPresent(standings(73, HUMAN_PICKS), ["Zoé", "Ada", "Zoé", "Ada"]);
    expect(rows.filter((r) => r.name === "Zoé")).toEqual([{ rank: 3, id: "Zoé", name: "Zoé", isBot: false, points: 0 }]);
    expect(rows.filter((r) => r.name === "Ada")).toEqual([{ rank: 1, id: "Ada", name: "Ada", isBot: false, points: 30 }]);
  });

  test("are not mistaken for a bot of the same name", () => {
    expect(withPresent(standings(16, HUMAN_PICKS), ["Chalk"])).toEqual(standings(16, { ...HUMAN_PICKS, Chalk: {} }));
  });

  test("an empty roster changes nothing", () => {
    const rows = standings(73, HUMAN_PICKS);
    expect(withPresent(rows, [])).toEqual(rows);
  });

  test("the given rows are left untouched", () => {
    const rows = standings(73, HUMAN_PICKS);
    const before = structuredClone(rows);
    // Adding players with 0 points never changes the rank of the others, so a write could go
    // unnoticed: frozen rows throw on any write.
    rows.forEach((row) => Object.freeze(row));
    withPresent(Object.freeze(rows) as typeof rows, ["Zoé", "Al"]);
    expect(rows).toEqual(before);
  });
});
