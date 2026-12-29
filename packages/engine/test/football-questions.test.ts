import { describe, expect, test } from "vitest";
import {
  BOTS, FOOTBALL_QUESTIONS, answersOf, applyMessage, botPick, closeQuestions, computeFootballStandings,
  createFootballMatch, estimateTime, footballBotPick, isQuestionOpen, openGap, reachedTime, readSourceMessage,
  type ClosedQuestions, type FootballState, type FootballTotals, type MatchTime,
} from "../src/index";
import { PREDICTIONS } from "./predictions.fixture";

type Raw = [event: string, data: unknown];
type Counts = [hgoals: number, hbehinds: number, agoals: number, abehinds: number];

const totalsOf = ([hgoals, hbehinds, agoals, abehinds]: Counts) => ({
  hscore: 6 * hgoals + hbehinds, hgoals, hbehinds, ascore: 6 * agoals + abehinds, agoals, abehinds,
});
const game = (timestr: string | null, counts: Counts, more: object = {}): Raw =>
  ["game", { complete: 50, is_final: 0, ...totalsOf(counts), timestr, ...more }];
const score = (timestr: string, counts: Counts): Raw =>
  ["score", { gameid: 1, type: "goal", side: "hteam", timestr, score: totalsOf(counts) }];
const time = (timestr: string): Raw => ["timestr", { gameid: 1, timestr }];
const LOST = null;
const START = game(null, [0, 0, 0, 0], { complete: 0 });
const FINAL = game(null, [0, 0, 0, 0], { complete: 0, is_final: 1 });
const end = (counts: Counts, more: object = {}) => game("Full Time", counts, { complete: 100, ...more });

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) Object.values(Object.freeze(value)).forEach(deepFreeze);
  return value;
}

/** Applies every message after `state`, which is left frozen. `null` opens a gap. */
const follow = (state: FootballState, ...raws: (Raw | null)[]) => raws.reduce<FootballState>(
  (s, raw, i) => deepFreeze(raw ? applyMessage(s, readSourceMessage(...raw)!, i + 1).state : openGap(s)), state);
const run = (...raws: (Raw | null)[]) => follow(createFootballMatch(), ...raws);

const at = (quarter: number, clock: number | null): MatchTime => ({ quarter, clock });
const ask = (id: string) => FOOTBALL_QUESTIONS.find((q) => q.id === id)!;
const answer = (id: string, state: FootballState) => answersOf(ask(id), state);
const total = (home: number, away: number): FootballTotals =>
  ({ home: { goal: 0, behind: home }, away: { goal: 0, behind: away } });
const NIL = total(0, 0);
const closedAt = (moment: MatchTime, closed: ClosedQuestions = {}) => Object.keys(closeQuestions(closed, moment, NIL));
const openAt = (moment: MatchTime, closed: ClosedQuestions = {}) =>
  FOOTBALL_QUESTIONS.filter((q) => isQuestionOpen(q, moment, closed)).map((q) => q.id);

describe("list", () => {
  test("five questions per quarter, then the match", () => {
    expect(FOOTBALL_QUESTIONS.map((q) => q.id)).toEqual([
      "q1_win", "q1_first", "q1_goals", "q1_w10", "q1_w20", "q2_win", "q2_first", "q2_goals", "q2_w10", "q2_w20",
      "q3_win", "q3_first", "q3_goals", "q3_w10", "q3_w20", "q4_win", "q4_first", "q4_goals", "q4_w10", "q4_w20",
      "match",
    ]);
    const sides = ["home", "away"];
    const whole = { quarter: 3, from: null, until: null };
    expect(FOOTBALL_QUESTIONS.slice(10, 15)).toEqual([
      { id: "q3_win", kind: "win", ...whole, options: sides },
      { id: "q3_first", kind: "first", ...whole, options: sides },
      { id: "q3_goals", kind: "goals", ...whole, options: ["low", "mid", "high"] },
      { id: "q3_w10", kind: "window", quarter: 3, from: 600, until: 900, options: [...sides, "level"] },
      { id: "q3_w20", kind: "window", quarter: 3, from: 1200, until: 1500, options: [...sides, "level"] },
    ]);
    expect(ask("match")).toEqual({ id: "match", kind: "match", quarter: null, from: null, until: null, options: sides });
  });
});

describe("where the match is", () => {
  test("before, playing, stopped, in extra time and finished", () => {
    expect(reachedTime(run(START))).toEqual(at(0, null));
    expect(reachedTime(run(START, time("Q2 12:00")))).toEqual(at(2, 720));
    expect(reachedTime(run(START, time("Q2 12:00"), time("Delay")))).toEqual(at(2, null));
    expect(reachedTime(run(FINAL, time("Q4 28:00"), time("Extra Time")))).toEqual(at(5, null));
    expect(reachedTime(run(START, time("Q4 28:00"), time("Full Time")))).toEqual(at(4, null));
  });

  test("the estimate only adds whole seconds to a running clock", () => {
    const playing = run(START, time("Q1  7:50"));
    expect(estimateTime(playing, 0)).toEqual(at(1, 470));
    expect(estimateTime(playing, 9_999)).toEqual(at(1, 479));
    expect(estimateTime(playing, 10_000)).toEqual(at(1, 480));
    expect(estimateTime(run(START), 60_000)).toEqual(at(0, null));
    expect(estimateTime(run(START, time("Q1 28:00"), time("Quarter Time")), 60_000)).toEqual(at(1, null));
  });
});

describe("opening and closing", () => {
  const Q1 = ["q1_win", "q1_first", "q1_goals"];
  const Q2 = ["q2_win", "q2_first", "q2_goals"];

  test("before the match, the first quarter and the match are open", () => {
    expect(openAt(at(0, null))).toEqual([...Q1, "match"]);
    expect(closedAt(at(0, null))).toEqual([]);
  });

  test("the start of a quarter closes its three questions and opens the next ones", () => {
    expect(closedAt(at(1, 0))).toEqual(Q1);
    expect(openAt(at(1, 0))).toEqual(["q1_w10", ...Q2, "match"]);
    expect(openAt(at(1, null))).toEqual([...Q2, "match"]);
    expect(openAt(at(2, 0))).toEqual(["q2_w10", "q3_win", "q3_first", "q3_goals", "match"]);
  });

  test("7:59 and 8:00: the first five minutes close, the second ones open", () => {
    expect(closedAt(at(1, 479))).toEqual(Q1);
    expect(openAt(at(1, 479))).toEqual(["q1_w10", ...Q2, "match"]);
    expect(closedAt(at(1, 480))).toEqual([...Q1, "q1_w10"]);
    expect(openAt(at(1, 480))).toEqual(["q1_w20", ...Q2, "match"]);
  });

  test("17:59 and 18:00: the second five minutes close", () => {
    expect(openAt(at(1, 1079))).toContain("q1_w20");
    expect(closedAt(at(1, 1079))).not.toContain("q1_w20");
    expect(openAt(at(1, 1080))).not.toContain("q1_w20");
    expect(closedAt(at(1, 1080))).toContain("q1_w20");
  });

  test("the match closes at the start of the last quarter", () => {
    expect(openAt(at(3, null))).toEqual(["q4_win", "q4_first", "q4_goals", "match"]);
    expect(closedAt(at(3, null))).not.toContain("match");
    expect(openAt(at(4, 0))).toEqual(["q4_w10"]);
    expect(closedAt(at(4, 0))).toContain("match");
    for (const moment of [at(4, null), at(5, null)]) {
      expect(openAt(moment)).toEqual([]);
      expect(closedAt(moment)).toHaveLength(21);
    }
  });

  test("a closed question keeps its total, and nothing to close gives the same object", () => {
    const first = deepFreeze(closeQuestions({}, at(1, 0), total(1, 0)));
    expect(closeQuestions(first, at(1, 479), total(2, 0))).toBe(first);
    const second = closeQuestions(first, at(1, 480), total(3, 0));
    expect(second).toEqual({ q1_win: total(1, 0), q1_first: total(1, 0), q1_goals: total(1, 0), q1_w10: total(3, 0) });
  });

  test("closes from the estimate, without any message", () => {
    const state = run(START, time("Q1  7:50"));
    const closed = closeQuestions({}, reachedTime(state), NIL);
    expect(closeQuestions(closed, estimateTime(state, 9_999), NIL)).toBe(closed);
    expect(Object.keys(closeQuestions(closed, estimateTime(state, 10_000), NIL))).toEqual([...Q1, "q1_w10"]);
  });

  test("a clock that goes back reopens nothing", () => {
    const before = run(START, time("Q1  7:50"), score("Q1  8:00", [1, 0, 0, 0]));
    const closed = closeQuestions({}, reachedTime(before), NIL);
    const back = follow(before, score("Q1  7:58", [0, 0, 0, 0]));
    expect(reachedTime(back)).toEqual(at(1, 478));
    expect(isQuestionOpen(ask("q1_w10"), reachedTime(back), closed)).toBe(false);
    expect(closeQuestions(closed, reachedTime(back), total(9, 9))).toBe(closed);
    // The second five minutes were opened by that closing, and stay open.
    expect(isQuestionOpen(ask("q1_w20"), reachedTime(back), closed)).toBe(true);
  });
});

describe("limits of the five minutes", () => {
  /** A single home behind at that clock of the first quarter, then the end of the period. */
  const withPointAt = (clock: string) => run(START, time("Q1  0:10"), score(`Q1 ${clock}`, [0, 1, 0, 0]), time("Q1 25:00"));

  test.each([
    ["q1_w10", " 9:59", "level"], ["q1_w10", "10:00", "home"], ["q1_w10", "14:59", "home"], ["q1_w10", "15:00", "level"],
    ["q1_w20", "19:59", "level"], ["q1_w20", "20:00", "home"], ["q1_w20", "24:59", "home"], ["q1_w20", "25:00", "level"],
  ])("%s with a point at %s: %s", (id, clock, expected) => {
    expect(answer(id, withPointAt(clock))).toEqual([expected]);
  });

  test("the answer comes at 15:00 and at 25:00", () => {
    expect(answer("q1_w10", run(START, time("Q1 14:59")))).toBeNull();
    expect(answer("q1_w10", run(START, time("Q1 15:00")))).toEqual(["level"]);
    expect(answer("q1_w20", run(START, time("Q1 24:59")))).toBeNull();
    expect(answer("q1_w20", run(START, time("Q1 25:00")))).toEqual(["level"]);
  });

  test("a quarter that ends before 25:00 gives the answer at its end", () => {
    const played = run(START, time("Q1 20:30"), score("Q1 21:00", [0, 0, 0, 1]), time("Q1 23:00"));
    expect(answer("q1_w20", played)).toBeNull();
    expect(answer("q1_w20", follow(played, time("Quarter Time")))).toEqual(["away"]);
  });
});

describe("end of a quarter", () => {
  test("19:59 and 20:00: only the second one can be the end", () => {
    const stoppedAt = (clock: string) => run(START, score("Q1  1:00", [1, 0, 0, 0]), time(`Q1 ${clock}`), time("Quarter Time"));
    for (const id of ["q1_win", "q1_goals", "q1_w20"]) expect(answer(id, stoppedAt("19:59")), id).toBeNull();
    expect(answer("q1_win", stoppedAt("20:00"))).toEqual(["home"]);
    expect(answer("q1_goals", stoppedAt("20:00"))).toEqual(["low"]);
    expect(answer("q1_w20", stoppedAt("20:00"))).toEqual(["level"]);
  });

  test("a stop at 12:00 waits, but still closes the questions", () => {
    const stopped = run(START, score("Q1 11:00", [1, 0, 0, 0]), time("Q1 12:00"), time("Delay"));
    for (const id of ["q1_win", "q1_goals", "q1_w10", "q1_w20"]) expect(answer(id, stopped), id).toBeNull();
    expect(answer("q1_first", stopped)).toEqual(["home"]);
    expect(closedAt(reachedTime(stopped))).toContain("q1_w20");
    const resumed = follow(stopped, score("Q1 14:00", [1, 0, 2, 0]), time("Q1 28:00"), time("Quarter Time"));
    expect(answer("q1_win", resumed)).toEqual(["away"]);
    expect(answer("q1_w10", resumed)).toEqual(["away"]);
  });

  test("a stop at 16:00 gives what its clock has already settled", () => {
    const stopped = run(START, score("Q1 11:00", [1, 0, 0, 0]), time("Q1 16:00"), time("Delay"));
    expect(answer("q1_w10", stopped)).toEqual(["home"]);
    expect(answer("q1_w20", stopped)).toBeNull();
    expect(answer("q1_win", stopped)).toBeNull();
  });

  test("a break whose start was missed waits for the next quarter", () => {
    const missed = run(START, score("Q1  1:00", [1, 0, 0, 0]), time("Q1 10:00"), LOST, game("Quarter Time", [1, 0, 0, 0]));
    expect(answer("q1_win", missed)).toBeNull();
    expect(answer("q1_win", follow(missed, time("Q2  0:10")))).toEqual(["home"]);
  });

  test("an unknown label at 12:00 of the last quarter of a final does not end it", () => {
    const stopped = run(FINAL, score("Q4 11:00", [1, 0, 0, 0]), time("Q4 12:00"), time("Delay"));
    expect(stopped.phase).toBe("extra");
    expect(answer("q4_win", stopped)).toBeNull();
    expect(answer("q4_w10", stopped)).toBeNull();
    const resumed = follow(stopped, score("Q4 12:30", [1, 0, 2, 0]), time("Q4 28:00"), time("Full Time"));
    expect(answer("q4_win", resumed)).toEqual(["away"]);
  });
});

describe("answers", () => {
  const endOfFirst = (counts: Counts) => {
    const [homeGoals, homeBehinds, awayGoals, awayBehinds] = counts;
    const raws: Raw[] = [];
    const known: Counts = [0, 0, 0, 0];
    [homeGoals, homeBehinds, awayGoals, awayBehinds].forEach((count, i) => {
      for (let k = 0; k < count; k++) {
        known[i]++;
        raws.push(score(`Q1 ${String(raws.length + 1).padStart(2)}:00`, [...known]));
      }
    });
    return run(START, ...raws, time("Q1 28:00"), time("Quarter Time"));
  };

  test.each([[5, "low"], [6, "mid"], [7, "mid"], [8, "high"]])("%i goals: %s", (goals, expected) => {
    expect(answer("q1_goals", endOfFirst([3, 1, goals - 3, 2]))).toEqual([expected]);
  });

  test("no goal: low, and no first one", () => {
    const state = endOfFirst([0, 2, 0, 1]);
    expect(answer("q1_goals", state)).toEqual(["low"]);
    expect(answer("q1_first", state)).toEqual([]);
    expect(answer("q1_win", state)).toEqual(["home"]);
  });

  test("a goal is worth six behinds, and both sides are right when level", () => {
    expect(answer("q1_win", endOfFirst([1, 0, 0, 6]))).toEqual(["home", "away"]);
    expect(answer("q1_win", endOfFirst([1, 0, 0, 7]))).toEqual(["away"]);
  });

  test("the first goal is known at once", () => {
    const state = run(START, score("Q1  1:00", [0, 0, 0, 1]), time("Q1  2:00"));
    expect(answer("q1_first", state)).toBeNull();
    const scored = follow(state, score("Q1  3:00", [0, 0, 1, 1]));
    expect(answer("q1_first", scored)).toEqual(["away"]);
    expect(answer("q1_first", follow(scored, score("Q1  4:00", [1, 0, 1, 1])))).toEqual(["away"]);
  });

  test("two goals at the same exact second follow their order of arrival", () => {
    expect(answer("q1_first", run(START, score("Q1  3:00", [0, 0, 1, 0]), score("Q1  3:00", [1, 0, 1, 0])))).toEqual(["away"]);
    expect(answer("q1_first", run(START, score("Q1  3:00", [1, 0, 0, 0]), score("Q1  3:00", [1, 0, 1, 0])))).toEqual(["home"]);
  });

  test("the match is only known once confirmed, and may end level", () => {
    const played = run(START, score("Q4  1:00", [1, 0, 0, 0]), time("Q4 28:00"), time("Full Time"));
    expect(answer("match", played)).toBeNull();
    expect(answer("match", follow(played, end([1, 0, 0, 0])))).toEqual(["home"]);
    expect(answer("match", follow(played, end([1, 0, 0, 6])))).toEqual(["home", "away"]);
    expect(answer("match", follow(played, end([1, 0, 0, 7])))).toEqual(["away"]);
  });

  test("extra time only counts for the match", () => {
    const state = run(FINAL, score("Q4  1:00", [1, 0, 0, 0]), score("Q4 21:00", [1, 0, 1, 0]), time("Q4 28:00"),
      time("Extra Time"), score("Extra Time", [1, 0, 2, 0]), end([1, 0, 2, 0], { is_final: 1 }));
    expect(answer("q4_win", state)).toEqual(["home", "away"]);
    expect(answer("q4_goals", state)).toEqual(["low"]);
    expect(answer("q4_first", state)).toEqual(["home"]);
    expect(answer("q4_w20", state)).toEqual(["away"]);
    expect(answer("match", state)).toEqual(["away"]);
  });

  test("a gap still open blocks, unless it starts after the period", () => {
    const over = time("Q2  0:10");
    const lostAt = (clock: string) => run(START, score("Q1 11:00", [1, 0, 0, 0]), time(`Q1 ${clock}`), LOST, over);
    for (const id of ["q1_win", "q1_first", "q1_goals", "q1_w10", "q1_w20"]) expect(answer(id, lostAt("14:59")), id).toBeNull();
    expect(answer("q1_w10", lostAt("15:00"))).toEqual(["home"]);
    expect(answer("q1_w20", lostAt("24:59"))).toBeNull();
    expect(answer("q1_w20", lostAt("25:00"))).toEqual(["level"]);
    expect(answer("q1_win", lostAt("28:00"))).toBeNull();
    expect(answer("q1_win", follow(lostAt("28:00"), game("Q2  0:20", [1, 0, 0, 0])))).toEqual(["home"]);
    expect(answer("q1_win", run(START, score("Q1 11:00", [1, 0, 0, 0]), over, LOST))).toEqual(["home"]);
  });
});

describe("uncertain moments", () => {
  // The points of the gap are somewhere between 24:00 in the first quarter and 1:00 in the second.
  const overTheBreak = (known: Counts, after: Counts) =>
    run(START, game("Q1  1:00", [0, 0, 0, 0]), game("Q1 23:00", [0, 0, 0, 0]), LOST, game("Q1 23:10", known),
      time("Q1 24:00"), LOST, game("Q2  1:00", after), time("Q2 28:00"), time("Half Time"));

  test("win: one point more or less may matter, or not", () => {
    expect(answer("q1_win", overTheBreak([1, 0, 0, 0], [1, 0, 0, 5]))).toEqual(["home"]);
    expect(answer("q1_win", overTheBreak([1, 0, 0, 0], [1, 0, 1, 0]))).toEqual([]);
    expect(answer("q1_win", overTheBreak([1, 0, 0, 0], [1, 0, 1, 1]))).toEqual([]);
    // Level so far, but a point may have been scored.
    expect(answer("q1_win", overTheBreak([0, 0, 0, 0], [0, 1, 0, 0]))).toEqual([]);
  });

  test("goals: the bracket may change, or not", () => {
    expect(answer("q1_goals", overTheBreak([4, 0, 0, 0], [5, 0, 0, 0]))).toEqual(["low"]);
    expect(answer("q1_goals", overTheBreak([4, 0, 0, 0], [6, 0, 0, 0]))).toEqual([]);
    expect(answer("q1_goals", overTheBreak([6, 0, 0, 0], [7, 0, 0, 3]))).toEqual(["mid"]);
    expect(answer("q1_goals", overTheBreak([8, 0, 0, 0], [9, 0, 4, 0]))).toEqual(["high"]);
  });

  test("first: a goal of the gap may be the first one, or not", () => {
    const thenGoal = (lost: Counts, after: Counts) =>
      run(START, time("Q1 24:00"), LOST, game("Q2  1:00", lost), score("Q2  2:00", after));
    expect(answer("q2_first", thenGoal([1, 0, 0, 0], [1, 0, 1, 0]))).toEqual([]);
    expect(answer("q2_first", thenGoal([1, 0, 0, 0], [2, 0, 0, 0]))).toEqual(["home"]);
    expect(answer("q2_first", thenGoal([0, 3, 0, 0], [0, 3, 1, 0]))).toEqual(["away"]);
    // The first quarter has no goal it can be sure of.
    expect(answer("q1_first", thenGoal([1, 0, 0, 0], [2, 0, 0, 0]))).toEqual([]);
    // A certain goal before the gap settles it.
    const before = run(START, score("Q1  2:00", [1, 0, 0, 0]), time("Q1  3:00"), LOST, game("Q1  9:00", [1, 0, 2, 0]));
    expect(answer("q1_first", before)).toEqual(["home"]);
    // Two goals of the same gap: nobody knows which one came first.
    const both = run(START, time("Q1  3:00"), LOST, game("Q1  9:00", [1, 0, 1, 0]));
    expect(answer("q1_first", both)).toEqual([]);
  });

  test("five minutes: a point around a limit may count, or not", () => {
    const lost = (from: string, to: string, after: Counts) =>
      run(START, score("Q1 10:20", [0, 1, 0, 0]), score("Q1 10:30", [0, 2, 0, 0]), time(`Q1 ${from}`), LOST, game(`Q1 ${to}`, after), time("Q1 25:00"));
    expect(answer("q1_w10", lost("14:50", "15:10", [0, 2, 0, 1]))).toEqual(["home"]);
    expect(answer("q1_w10", lost("14:50", "15:10", [0, 2, 1, 0]))).toEqual([]);
    expect(answer("q1_w10", lost("14:00", "14:59", [0, 2, 1, 0]))).toEqual(["away"]);
    expect(answer("q1_w10", lost("14:00", "15:00", [0, 2, 1, 0]))).toEqual([]);
    expect(answer("q1_w10", lost("15:00", "15:10", [0, 2, 1, 0]))).toEqual(["home"]);
    expect(answer("q1_w20", lost("19:59", "20:10", [0, 2, 1, 0]))).toEqual([]);
    expect(answer("q1_w20", lost("20:00", "20:10", [0, 2, 1, 0]))).toEqual(["away"]);
    expect(answer("q1_w20", lost("16:00", "19:59", [0, 2, 1, 0]))).toEqual(["level"]);
  });

  test("a moment without a clock starts at the last second of its quarter, or at 0", () => {
    const played = run(START, score("Q1 11:00", [1, 0, 0, 0]), time("Q1 28:00"), time("Quarter Time"));
    const [play] = played.plays;
    const withLengths = (lengths: (number | null)[]) => ({
      ...played, lengths, plays: [{ ...play, from: at(1, null), to: at(1, null) }],
    });
    expect(answer("q1_w20", withLengths([1680, null, null, null]))).toEqual(["level"]);
    expect(answer("q1_w20", withLengths([1300, null, null, null]))).toEqual([]);
    expect(answer("q1_w20", withLengths([null, null, null, null]))).toEqual([]);
  });
});

describe("CPU players", () => {
  test("a number and the same number as a text give the same pick, in loops 1 to 200", () => {
    for (let cycle = 1; cycle <= 200; cycle++) {
      for (const { id, options } of PREDICTIONS) {
        for (const bot of BOTS) {
          for (const tally of [{}, { [options[0]]: 3 }]) {
            expect(botPick(String(cycle), id, bot, options, tally)).toBe(botPick(cycle, id, bot, options, tally));
          }
        }
      }
    }
  });

  test("never pick level, and pick the three brackets of goals, over 200 matches", () => {
    const goals = new Set<string>();
    for (let i = 0; i < 200; i++) {
      for (const question of FOOTBALL_QUESTIONS) {
        for (const bot of BOTS) {
          for (const totals of [NIL, total(3, 1)]) {
            const pick = footballBotPick(`match:${i}`, question, bot, totals);
            if (question.kind === "goals") goals.add(pick);
            else expect(["home", "away"]).toContain(pick);
          }
        }
      }
    }
    expect([...goals].sort()).toEqual(["high", "low", "mid"]);
  });

  test("follow the points when the question closed, not the goals, and draw the bracket", () => {
    const behindWins: FootballTotals = { home: { goal: 1, behind: 0 }, away: { goal: 0, behind: 7 } };
    const goalWins: FootballTotals = { home: { goal: 1, behind: 0 }, away: { goal: 0, behind: 5 } };
    const [chalk] = BOTS;
    const homeShare = (totals: FootballTotals) =>
      Array.from({ length: 200 }, (_, i) => footballBotPick(`m${i}`, ask("q2_win"), chalk, totals)).filter((p) => p === "home").length / 200;
    expect(homeShare(goalWins)).toBeGreaterThan(0.75);
    expect(homeShare(behindWins)).toBeLessThan(0.25);
    for (const bot of BOTS) {
      expect(footballBotPick("m", ask("q2_goals"), bot, goalWins)).toBe(footballBotPick("m", ask("q2_goals"), bot, NIL));
    }
  });
});

describe("leaderboard", () => {
  // The home side wins the first quarter with the only goal, and leads from 10:00 to 15:00.
  const state = run(START, score("Q1 11:00", [1, 0, 0, 0]), time("Q1 28:00"), time("Quarter Time"));
  const closed = closeQuestions({}, reachedTime(state), NIL);
  const RIGHT = { q1_win: "home", q1_first: "home", q1_goals: "low", q1_w10: "home", q1_w20: "level" };
  const standings = (picks: Record<string, Record<string, string>>, more: object = {}) =>
    computeFootballStandings({ matchId: "m1", state, closed, picks, ...more });
  const humansOf = (rows: ReturnType<typeof standings>) => rows.filter((row) => !row.isBot);

  test("ten points per right answer, and the total of the questions with a result", () => {
    const rows = standings({ Ana: RIGHT, Bo: { q1_win: "home", q1_first: "away", match: "home", q2_win: "home" }, Cy: {} });
    expect(humansOf(rows).map(({ name, points, correct, total: count }) => [name, points, correct, count]))
      .toEqual([["Ana", 50, 5, 5], ["Bo", 10, 1, 5], ["Cy", 0, 0, 5]]);
    expect(rows).toHaveLength(3 + BOTS.length);
    for (const row of rows) expect([row.points, row.total]).toEqual([10 * row.correct, 5]);
  });

  test("ties share a rank, by nickname, and a player comes before a CPU player of the same name", () => {
    const rows = standings({ bo: RIGHT, Zed: RIGHT, Ana: RIGHT, Chalk: {} }, { closed: {} });
    expect(rows.map(({ rank, name, isBot }) => [rank, name, isBot])).toEqual([
      [1, "Ana", false], [1, "Zed", false], [1, "bo", false],
      [4, "Chalk", false], [4, "Chalk", true], [4, "Flip", true], [4, "Rebel", true],
    ]);
  });

  test("a question without a result is not in the total", () => {
    const noGoal = run(START, score("Q1 11:00", [0, 1, 0, 0]), time("Q1 28:00"), time("Quarter Time"));
    expect(humansOf(standings({ Ana: RIGHT }, { state: noGoal }))).toMatchObject([{ correct: 4, total: 4, points: 40 }]);
    expect(standings({}, { state: run(START) }).map((row) => row.total)).toEqual([0, 0, 0]);
  });

  test("both sides score when level", () => {
    const level = run(START, time("Q1 28:00"), time("Quarter Time"));
    expect(humansOf(standings({ Ana: { q1_win: "home" }, Bo: { q1_win: "away" } }, { state: level })).map((row) => row.points))
      .toEqual([10, 10]);
  });

  test("a question missing from the closed ones gives nothing to the CPU players", () => {
    const rows = standings({ Ana: RIGHT }, { closed: {} });
    expect(rows.filter((row) => row.isBot).map(({ points, total: count }) => [points, count])).toEqual([[0, 5], [0, 5], [0, 5]]);
    expect(humansOf(rows)[0].points).toBe(50);
  });

  test("the CPU players score with their own picks", () => {
    for (const row of standings({}).filter((r) => r.isBot)) {
      const bot = BOTS.find((b) => b.id === row.id)!;
      const hits = Object.entries(RIGHT).filter(([id, right]) => footballBotPick("m1", ask(id), bot, closed[id]) === right);
      expect(row.correct).toBe(hits.length);
    }
  });

  test("nicknames and ids of the prototype are only text", () => {
    const picks = JSON.parse(`{"__proto__": ${JSON.stringify(RIGHT)}, "constructor": {"__proto__": "home", "q1_win": "home"}, "toString": {}}`);
    expect(humansOf(standings(picks)).map(({ name, points }) => [name, points]))
      .toEqual([["__proto__", 50], ["constructor", 10], ["toString", 0]]);
    // An inherited pick is not a pick.
    expect(humansOf(standings({ Ana: Object.create(RIGHT) }))[0].points).toBe(0);
    // Nor is an inherited closing.
    expect(standings({}, { closed: Object.create(closed) }).map((row) => row.points)).toEqual([0, 0, 0]);
    expect(isQuestionOpen(ask("match"), at(1, 0), Object.create({ match: NIL }))).toBe(true);
  });

  test("a correction changes the answers and the points, not the picks of the CPU players", () => {
    const corrected = follow(state, game("Quarter Time", [0, 1, 0, 0]), time("Q2  0:10"), score("Q2  1:00", [0, 1, 1, 0]));
    const picks = { Ana: RIGHT };
    expect(answer("q1_first", state)).toEqual(["home"]);
    expect(answer("q1_first", corrected)).toEqual([]);
    expect(humansOf(standings(picks))).toMatchObject([{ points: 50, total: 5 }]);

    const later = closeQuestions(closed, reachedTime(corrected), corrected.totals);
    expect(humansOf(standings(picks, { state: corrected, closed: later }))[0]).toMatchObject({ correct: 4, points: 40 });
    for (const id of Object.keys(closed)) {
      expect(later[id]).toBe(closed[id]);
      for (const bot of BOTS) expect(footballBotPick("m1", ask(id), bot, later[id])).toBe(footballBotPick("m1", ask(id), bot, closed[id]));
    }
  });

  test("a side that loses the lead after a correction loses the answer", () => {
    const ahead = run(START, score("Q1  2:00", [0, 0, 0, 2]), score("Q1 11:00", [1, 0, 0, 2]), time("Q1 28:00"), time("Quarter Time"));
    const corrected = follow(ahead, game("Quarter Time", [0, 1, 0, 2]));
    expect([answer("q1_win", ahead), answer("q1_win", corrected)]).toEqual([["home"], ["away"]]);
    const points = (s: FootballState) => humansOf(standings({ Ana: { q1_win: "home" } }, { state: s }))[0].points;
    expect([points(ahead), points(corrected)]).toEqual([10, 0]);
  });

  test("frozen inputs are left untouched", () => {
    const input = deepFreeze({ matchId: "m1", state, closed: { ...closed }, picks: { Ana: { ...RIGHT } } });
    expect(computeFootballStandings(input)).toEqual(computeFootballStandings(input));
  });
});
