import { describe, expect, test } from "vitest";
import { BOTS, SEED_EVENTS, computeStandings, type FeedMessage } from "../src/index";
import { FEED, TICK_MS, knownAt, without } from "./feed.fixture";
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

describe("leaderboard from the feed", () => {
  const PICKS: Picks = { Ada: CORRECT_ANSWERS, Bob: { pred_h1_topscorer: "player_mills" } };

  const fromFeed = (cycleIndex: number, seq: number, messages: FeedMessage[]) =>
    computeStandings({ cycleIndex, seq, messages, tickMs: TICK_MS, predictions: PREDICTIONS, humanPicks: PICKS });
  const rowsOf = (messages: FeedMessage[], seq: number) =>
    fromFeed(1, seq, messages).map((s) => `${s.name} ${s.points}`);

  test("the whole feed gives the leaderboard of the real match, in loops 1 to 200", () => {
    const sequences = [15, 16, 30, 31, 71, 72, 73];
    for (let cycle = 1; cycle <= 200; cycle++) {
      expect(sequences.map((seq) => fromFeed(cycle, seq, FEED)))
        .toEqual(sequences.map((seq) => standings(cycle, seq, PICKS)));
    }
  });

  test.each([
    { at: 45_000, rows: ["Ada 10", "Rebel 10", "Bob 0", "Chalk 0", "Flip 0"] },
    { at: 50_000, rows: ["Ada 10", "Bob 10", "Chalk 10", "Flip 10", "Rebel 10"] },
    { at: 50_250, rows: ["Ada 20", "Rebel 10", "Bob 0", "Chalk 0", "Flip 0"] },
  ])("follows the messages known at $at ms, in loop 1 at sequence 36", ({ at, rows }) => {
    expect(rowsOf(knownAt(at), 36)).toEqual(rows);
  });

  test("a known result does not count before its sequence", () => {
    expect(rowsOf(FEED, 15)).toEqual(["Ada 0", "Bob 0", "Chalk 0", "Flip 0", "Rebel 0"]);
  });

  test("without the tally at the lock, players score and bots do not", () => {
    // Sequence 4 is known, but only through a correction planned after both locks.
    const late: FeedMessage[] = FEED.map((m) =>
      m.kind === "event" && m.event.sequence === 4 ? { ...m, rev: 2, at: 40_000 } : m);
    expect(rowsOf(late, 31)).toEqual(["Ada 20", "Bob 0", "Chalk 0", "Flip 0", "Rebel 0"]);
    expect(rowsOf(without(FEED, "event#004#1"), 31)).toEqual(["Ada 0", "Bob 0", "Chalk 0", "Flip 0", "Rebel 0"]);
  });
});
