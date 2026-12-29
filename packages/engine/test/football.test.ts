import { describe, expect, test } from "vitest";
import {
  applyMessage, compareTimes, createFootballMatch, openGap, readSourceMessage,
  type FootballState, type FootballUpdate, type MatchTime,
} from "../src/index";

type Raw = [event: string, data: unknown];
type Counts = [hgoals: number, hbehinds: number, agoals: number, abehinds: number];

const totalsOf = ([hgoals, hbehinds, agoals, abehinds]: Counts) => ({
  hscore: 6 * hgoals + hbehinds, hgoals, hbehinds, ascore: 6 * agoals + abehinds, agoals, abehinds,
});
const game = (timestr: unknown, counts: Counts, more: object = {}): Raw =>
  ["game", { complete: 50, ...totalsOf(counts), timestr, ...more }];
const score = (timestr: unknown, counts: Counts, type = "goal"): Raw =>
  ["score", { gameid: 1, type, side: "hteam", timestr, score: totalsOf(counts) }];
const time = (timestr: unknown): Raw => ["timestr", { gameid: 1, timestr }];
const LOST = null;

const at = (quarter: number, clock: number | null): MatchTime => ({ quarter, clock });
const START = game(null, [0, 0, 0, 0], { complete: 0 });

/** Applies every message to an empty match, received at 1, 2, 3… `null` opens a gap. */
function run(...raws: (Raw | null)[]): FootballUpdate {
  let update: FootballUpdate = { state: createFootballMatch(), changes: [], notes: [] };
  raws.forEach((raw, i) => {
    update = raw
      ? applyMessage(update.state, readSourceMessage(...raw)!, i + 1)
      : { state: openGap(update.state), changes: [], notes: [] };
  });
  return update;
}
const clockOf = ({ state: { phase, quarter, clock } }: FootballUpdate) => [phase, quarter, clock];
const spansOf = ({ state }: FootballUpdate) => state.plays.map(({ from, to }) => [from, to]);

function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null) Object.values(Object.freeze(value)).forEach(deepFreeze);
  return value;
}

describe("raw messages", () => {
  test("the examples of the source are read", () => {
    expect(readSourceMessage("game", {
      complete: 75, hscore: 64, hgoals: 10, hbehinds: 4, ascore: 76, agoals: 11, abehinds: 10, timestr: "3/4 Time",
    })).toEqual({
      event: "game", label: { kind: "break", quarter: 3 }, scored: null, isComplete: false, isNotFinal: false,
      totals: { home: { goal: 10, behind: 4 }, away: { goal: 11, behind: 10 } },
    });
    expect(readSourceMessage("timestr", { gameid: 8706, timestr: "Q4  4:16" })).toEqual({
      event: "timestr", label: { kind: "clock", quarter: 4, clock: 256 }, scored: null, totals: null,
      isComplete: false, isNotFinal: false,
    });
    expect(readSourceMessage("score", {
      gameid: 8706, type: "behind", side: "ateam", timestr: "Q4  4:36",
      score: { hscore: 64, hgoals: 10, hbehinds: 4, ascore: 77, agoals: 11, abehinds: 11 },
    })).toEqual({
      event: "score", label: { kind: "clock", quarter: 4, clock: 276 }, scored: "behind",
      totals: { home: { goal: 10, behind: 4 }, away: { goal: 11, behind: 11 } }, isComplete: false, isNotFinal: false,
    });
  });

  test("any other event is of no use", () => {
    for (const event of ["", "message", "Game", "removeGame"]) expect(readSourceMessage(event, START[1])).toBeNull();
  });

  test.each([
    ["", null], ["   ", null], [undefined, null], [null, null], [12, null],
    ["Q1 0:00", { kind: "clock", quarter: 1, clock: 0 }],
    [" Q2 31:07 ", { kind: "clock", quarter: 2, clock: 1867 }],
    ["Q3  4:16", { kind: "clock", quarter: 3, clock: 256 }],
    ["Quarter Time", { kind: "break", quarter: 1 }], ["1/4 time", { kind: "break", quarter: 1 }],
    ["HALF TIME", { kind: "break", quarter: 2 }], [" 3/4 Time ", { kind: "break", quarter: 3 }],
    ["full time", { kind: "full" }],
    ["Q5 1:00", { kind: "unknown" }], ["q1 1:00", { kind: "unknown" }], ["Q1 1:0", { kind: "unknown" }],
    ["Extra Time", { kind: "unknown" }],
  ])("label %j", (timestr, label) => {
    expect(readSourceMessage("timestr", { timestr })!.label).toEqual(label);
  });

  test("a total is refused as soon as one value is wrong", () => {
    const good = totalsOf([1, 2, 3, 4]);
    expect(readSourceMessage("game", good)!.totals).not.toBe("refused");
    for (const key of Object.keys(good)) {
      for (const value of [undefined, null, "6", -1, 1.5, NaN, Infinity, true, {}, 999]) {
        expect(readSourceMessage("game", { ...good, [key]: value })!.totals).toBe("refused");
        expect(readSourceMessage("score", { score: { ...good, [key]: value } })!.totals).toBe("refused");
      }
    }
  });

  test("200 goals or behinds are accepted, 201 are refused", () => {
    for (let i = 0; i < 4; i++) {
      const counts = (count: number) => [0, 0, 0, 0].map((zero, j) => (i === j ? count : zero)) as Counts;
      const accepted = run(game("Q1 1:00", counts(200)));
      expect(accepted.state.plays).toHaveLength(200);
      expect(accepted.notes).toEqual([]);
      const refused = run(game("Q1 1:00", counts(201)));
      expect(refused.state.plays).toEqual([]);
      expect(refused.notes).toEqual(["inconsistent-total"]);
    }
  });

  test("nothing received ever throws", () => {
    const wrong = [null, undefined, "text", 3, true, [], {}, { score: null }, { score: "6" }, { timestr: {} }];
    const values = [null, "6", -1, undefined, {}, []];
    const all = [...wrong, ...values.flatMap((v) => Object.keys(totalsOf([0, 0, 0, 0])).map((key) =>
      ({ ...totalsOf([0, 0, 0, 0]), [key]: v, complete: v, type: v, timestr: v === "6" ? 6 : v })))];
    for (const event of ["game", "score", "timestr"]) {
      for (const data of all) {
        const { state } = run(START, time("Q1 1:00"), [event, data]);
        expect([state.phase, state.quarter, state.clock, state.plays]).toEqual(["playing", 1, 60, []]);
      }
    }
  });
});

describe("moments", () => {
  test("are ordered, null after any second of its quarter", () => {
    const ordered = [at(1, 0), at(1, 9), at(1, null), at(2, 0), at(4, null), at(5, null)];
    ordered.forEach((a, i) => ordered.forEach((b, j) => expect(Math.sign(compareTimes(a, b))).toBe(Math.sign(i - j))));
  });
});

describe("clock", () => {
  test("an empty match has a gap open from the first second", () => {
    expect(createFootballMatch()).toEqual({
      phase: "before", quarter: 0, clock: 0, lengths: [null, null, null, null],
      totals: { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } },
      plays: [], nextN: 1, gapFrom: at(1, 0), correctedAt: null, isConfirmed: false,
      isTimeLost: true, hasExtraTime: true,
    });
  });

  test("before the match, an unknown label changes nothing", () => {
    const update = run(START, time("Soon"));
    expect(clockOf(update)).toEqual(["before", 0, 0]);
    expect(update.notes).toEqual(["unknown-label"]);
  });

  test("no label says nothing about the clock", () => {
    for (const label of ["", " ", undefined, 7]) {
      expect(clockOf(run(START, time("Q2 3:00"), time(label)))).toEqual(["playing", 2, 180]);
    }
  });

  test("a quarter starts with its number, even without a break or after skipped ones", () => {
    const next = run(START, time("Q1 28:00"), time("Q2 0:05"));
    expect(clockOf(next)).toEqual(["playing", 2, 5]);
    expect(next.state.lengths).toEqual([1680, null, null, null]);
    const skipped = run(START, time("Q1 28:00"), time("Q4 0:05"));
    expect(clockOf(skipped)).toEqual(["playing", 4, 5]);
    expect(skipped.state.lengths).toEqual([1680, null, null, null]);
  });

  test("each break follows its quarter, and the lengths are kept", () => {
    const labels = ["Q1 28:00", "Quarter Time", "Q2 29:00", "Half Time", "Q3 30:00", "3/4 Time", "Q4 31:00", "Full Time"];
    const phases = labels.map((_, i) => clockOf(run(START, ...labels.slice(0, i + 1).map(time))).slice(0, 2));
    expect(phases).toEqual([
      ["playing", 1], ["break", 1], ["playing", 2], ["break", 2], ["playing", 3], ["break", 3], ["playing", 4], ["full", 4],
    ]);
    expect(run(START, ...labels.map(time)).state.lengths).toEqual([1680, 1740, 1800, 1860]);
  });

  test("a break of a quarter never followed keeps no length", () => {
    const update = run(START, time("Q1 28:00"), time("Half Time"));
    expect(clockOf(update)).toEqual(["break", 2, 0]);
    expect(update.state.lengths).toEqual([1680, null, null, null]);
  });

  test("an unknown label is a break of the current quarter", () => {
    const update = run(START, time("Q2 5:00"), time("Delay"));
    expect(clockOf(update)).toEqual(["break", 2, 300]);
    expect(update.notes).toEqual(["unknown-label"]);
  });

  test("the clock does not go back within a quarter, nor to an earlier one", () => {
    const start = [START, time("Q2 5:00")];
    expect(clockOf(run(...start, time("Q2 4:59")))).toEqual(["playing", 2, 300]);
    expect(clockOf(run(...start, time("Q1 30:00")))).toEqual(["playing", 2, 300]);
    expect(clockOf(run(...start, time("Quarter Time")))).toEqual(["playing", 2, 300]);
    expect(clockOf(run(...start, score("Q2 4:59", [1, 0, 0, 0])))).toEqual(["playing", 2, 300]);
  });

  test("the clock goes back with a lower score, not with a behind turned into a goal", () => {
    const start = [START, score("Q2 4:40", [1, 1, 0, 0]), time("Q2 5:00")];
    expect(clockOf(run(...start, score("Q2 4:50", [1, 0, 0, 0])))).toEqual(["playing", 2, 290]);
    expect(clockOf(run(...start, score("Q2 4:50", [0, 2, 0, 0])))).toEqual(["playing", 2, 290]);
    expect(clockOf(run(...start, score("Q2 4:50", [2, 0, 0, 0])))).toEqual(["playing", 2, 300]);
    expect(clockOf(run(...start, score("Q1 4:50", [1, 0, 0, 0])))).toEqual(["playing", 2, 300]);
  });

  test("a break only reopens with a later clock of its quarter", () => {
    const start = [START, time("Q2 5:00"), time("Half Time")];
    expect(clockOf(run(...start, time("Q2 5:00")))).toEqual(["break", 2, 300]);
    const reopened = run(...start, time("Q2 5:01"));
    expect(clockOf(reopened)).toEqual(["playing", 2, 301]);
    expect(reopened.state.lengths).toEqual([null, null, null, null]);
    expect(run(...start, time("Q2 5:01"), time("Half Time")).state.lengths).toEqual([null, 301, null, null]);
  });

  test("an unknown label during or after the last quarter is extra time", () => {
    for (const labels of [["Q4 30:00"], ["Q4 30:00", "Full Time"]]) {
      const update = run(START, ...labels.map(time), time("Extra Time"));
      expect(clockOf(update)).toEqual(["extra", 5, 0]);
      expect(update.state.lengths).toEqual([null, null, null, 1800]);
      expect(update.notes).toEqual(["unknown-label"]);
    }
  });

  test("a finished match does not move any more", () => {
    const full = run(START, time("Q4 30:00"), time("Full Time"));
    expect(full.state.isConfirmed).toBe(false);
    for (const label of ["Q4 31:00", "Q1 1:00", "Half Time", "Full Time"]) {
      expect(clockOf(run(START, time("Q4 30:00"), time("Full Time"), time(label)))).toEqual(clockOf(full));
    }
  });

  test("only a complete game confirms, and then an unknown label changes nothing", () => {
    const complete = game("Full Time", [0, 0, 0, 0], { complete: 100 });
    const update = run(START, time("Q4 30:00"), complete, time("Extra Time"));
    expect(clockOf(update)).toEqual(["full", 4, 1800]);
    expect(update.state.isConfirmed).toBe(true);
    expect(clockOf(run(START, time("Q2 5:00"), game("Q2 5:10", [0, 0, 0, 0], { complete: 100 })))[0]).toBe("full");
    for (const value of ["100", 99, 101, true]) {
      expect(run(START, game("Q4 30:00", [0, 0, 0, 0], { complete: value })).state.isConfirmed).toBe(false);
    }
  });

  test("the total can still be corrected once confirmed", () => {
    const { state } = run(START, score("Q4 5:00", [1, 0, 0, 0]), game("Full Time", [1, 0, 0, 0], { complete: 100 }),
      game("Full Time", [0, 1, 0, 0], { complete: 100 }));
    expect(state.totals.home).toEqual({ goal: 0, behind: 1 });
    expect([state.phase, state.isConfirmed, state.correctedAt]).toEqual(["full", true, 4]);
  });
});

describe("total", () => {
  const BASE = [START, score("Q1 2:00", [1, 0, 0, 0]), score("Q1 4:00", [2, 0, 0, 0]), score("Q1 6:00", [2, 1, 0, 0], "behind")];

  test("the same total changes no play", () => {
    const update = run(...BASE, score("Q1 6:10", [2, 1, 0, 0], "behind"));
    expect(update.state.plays).toEqual(run(...BASE).state.plays);
    expect([update.changes, update.notes]).toEqual([[], []]);
  });

  test("a single point is at the moment of its message", () => {
    const { state, changes, notes } = run(...BASE);
    const play = { n: 3, side: "home", kind: "behind", from: at(1, 360), to: at(1, 360), receivedAt: 4 };
    expect(state.plays[2]).toEqual(play);
    expect(changes).toEqual([{ change: "added", play }]);
    expect([notes, state.nextN, state.gapFrom, state.correctedAt]).toEqual([[], 4, null, null]);
  });

  test("a single point in extra time already started is in extra time", () => {
    const start = [START, time("Q4 30:00"), time("Extra Time")];
    expect(spansOf(run(...start, score("Extra Time", [1, 0, 0, 0])))).toEqual([[at(5, null), at(5, null)]]);
    expect(spansOf(run(...start, score(null, [1, 0, 0, 0])))).toEqual([[at(5, null), at(5, null)]]);
  });

  test("a point that starts extra time may be older", () => {
    expect(spansOf(run(START, time("Q4 30:00"), score("Extra Time", [1, 0, 0, 0])))).toEqual([[at(4, 1800), at(5, null)]]);
  });

  test("a change of kind keeps the last play of that kind", () => {
    const { state, changes, notes } = run(...BASE, score("Q1 6:10", [1, 2, 0, 0], "behind"));
    const play = { n: 2, side: "home", kind: "behind", from: at(1, 240), to: at(1, 240), receivedAt: 3 };
    expect(state.plays.map((p) => p.n)).toEqual([1, 2, 3]);
    expect(changes).toEqual([{ change: "corrected", play }]);
    expect(state.plays[1]).toEqual(play);
    expect([state.correctedAt, notes]).toEqual([5, ["type-mismatch"]]);
    expect(run(...BASE, score("Q1 6:10", [3, 0, 0, 0])).state.correctedAt).toBe(5);
  });

  test("a kind lowered removes its last play, whose number is never used again", () => {
    const { state, changes } = run(...BASE, score("Q1 6:10", [1, 1, 0, 0]));
    expect(state.plays.map((p) => p.n)).toEqual([1, 3]);
    expect(changes.map(({ change, play }) => [change, play.n, play.kind])).toEqual([["removed", 2, "goal"]]);
    expect(state.correctedAt).toBe(5);
    expect(run(...BASE, score("Q1 6:10", [1, 1, 0, 0]), score("Q1 7:00", [2, 1, 0, 0])).state.plays.at(-1)!.n).toBe(4);
  });

  test("the last play is the last one arrived, not the latest one of the match", () => {
    const { changes } = run(START, score("Q2 2:00", [1, 0, 0, 0]), score("Q1 9:00", [2, 0, 0, 0]), score("Q2 3:00", [1, 0, 0, 0]));
    expect(changes[0].play.from).toEqual(at(1, 540));
  });

  test("several points at once are between the last known moment and the message", () => {
    const update = run(...BASE, time("Q1 6:30"), score("Q1 7:00", [3, 1, 0, 1]));
    expect(spansOf(update).slice(3)).toEqual([[at(1, 390), at(1, 420)], [at(1, 390), at(1, 420)]]);
    expect(update.notes).toEqual(["type-mismatch"]);
  });

  test("a message may change a kind, remove and add at once: the moment is unknown", () => {
    const update = run(...BASE, score("Q1 7:00", [0, 2, 1, 0]));
    expect(update.state.plays.map(({ n, side, kind }) => [n, side, kind]))
      .toEqual([[2, "home", "behind"], [3, "home", "behind"], [4, "away", "goal"]]);
    expect(update.changes.map(({ change, play }) => [change, play.n])).toEqual([["corrected", 2], ["removed", 1], ["added", 4]]);
    expect(spansOf(update)[2]).toEqual([at(1, 360), at(1, 420)]);
  });

  test("the first message in the middle of a match: the moment is unknown, even for one point", () => {
    expect(spansOf(run(game("Q3 5:00", [0, 0, 1, 0])))).toEqual([[at(1, 0), at(3, 300)]]);
  });

  test("a match not started yet uses the widest known bounds", () => {
    expect(spansOf(run(START, game("", [1, 0, 0, 0], { is_final: 0 })))).toEqual([[at(1, 0), at(4, null)]]);
  });

  test("a point announced with a break", () => {
    expect(spansOf(run(START, time("Q1 28:00"), score("Quarter Time", [1, 0, 0, 0])))).toEqual([[at(1, 1680), at(1, null)]]);
    expect(spansOf(run(START, time("Q1 28:00"), score(null, [1, 0, 0, 0])))).toEqual([[at(1, 1680), at(5, null)]]);
  });

  test("a point announced by a message older than the clock", () => {
    expect(spansOf(run(START, time("Q2 5:00"), score("Q2 4:50", [1, 0, 0, 0])))).toEqual([[at(2, 290), at(2, 290)]]);
    // The bounds are swapped.
    expect(spansOf(run(START, time("Q2 5:00"), score("Q1 9:00", [1, 1, 0, 0]))))
      .toEqual([[at(1, 540), at(2, 300)], [at(1, 540), at(2, 300)]]);
  });

  test("a point announced after the end, with or without extra time", () => {
    const end = [START, time("Q4 30:00"), time("Full Time")];
    expect(spansOf(run(...end, score("Full Time", [1, 0, 0, 0])))).toEqual([[at(4, 1800), at(4, null)]]);
    expect(spansOf(run(...end, time("Extra Time"), time("Full Time"), score("Full Time", [1, 0, 0, 0]))))
      .toEqual([[at(5, null), at(5, null)]]);
  });

  test("type-mismatch only compares a score that changes the total, and never changes the result", () => {
    const wrong = run(START, score("Q1 2:00", [1, 0, 0, 0], "behind"));
    const right = run(START, score("Q1 2:00", [1, 0, 0, 0], "goal"));
    expect([wrong.notes, right.notes]).toEqual([["type-mismatch"], []]);
    expect(wrong.state).toEqual(right.state);
    expect(run(START, game("Q1 2:00", [2, 0, 0, 0])).notes).toEqual([]);
    expect(run(START, time("Q1 2:00"), score("Q1 2:01", [0, 0, 0, 0], "other")).notes).toEqual([]);
  });
});

describe("gap", () => {
  const BASE = [START, score("Q1 2:00", [1, 0, 0, 0]), time("Q1 3:00")];

  test("starts at the last known moment, once", () => {
    const { state } = run(...BASE, LOST);
    expect(state.gapFrom).toEqual(at(1, 180));
    expect(openGap(run(...BASE, LOST, time("Q1 9:00")).state).gapFrom).toEqual(at(1, 180));
    expect(run(START, LOST).state.gapFrom).toEqual(at(1, 0));
    expect(run(START, time("Q4 30:00"), time("Extra Time"), LOST).state.gapFrom).toEqual(at(5, null));
  });

  test("a clock alone does not close it: a single point then starts from before the gap", () => {
    const update = run(...BASE, LOST, time("Q1 8:00"), score("Q1 9:00", [2, 0, 0, 0]));
    expect(spansOf(update)[1]).toEqual([at(1, 180), at(1, 540)]);
    expect(update.state.gapFrom).toBeNull();
  });

  test("the same total closes it", () => {
    const update = run(...BASE, LOST, game("Q1 8:00", [1, 0, 0, 0]), score("Q1 9:00", [2, 0, 0, 0]));
    expect(spansOf(update)[1]).toEqual([at(1, 540), at(1, 540)]);
  });

  test("a change of kind extends to the message only during a gap", () => {
    expect(spansOf(run(...BASE, LOST, game("Q1 8:00", [0, 1, 0, 0])))).toEqual([[at(1, 120), at(1, 480)]]);
    expect(spansOf(run(...BASE, game("Q1 8:00", [0, 1, 0, 0])))).toEqual([[at(1, 120), at(1, 120)]]);
    // Never shortened by an older message.
    expect(spansOf(run(...BASE, LOST, game("Q1 1:00", [0, 1, 0, 0])))).toEqual([[at(1, 120), at(1, 120)]]);
  });

  test("a refused total is ignored with its clock, and opens a gap", () => {
    const wrong: Raw = ["game", { ...totalsOf([2, 0, 0, 0]), hscore: 13, complete: 100, timestr: "Unknown" }];
    const refused = run(...BASE, wrong);
    expect(refused).toEqual({
      state: { ...run(...BASE).state, gapFrom: at(1, 180), isTimeLost: true }, changes: [], notes: ["inconsistent-total"],
    });
    expect(spansOf(run(...BASE, wrong, score("Q1 9:00", [2, 0, 0, 0])))[1]).toEqual([at(1, 180), at(1, 540)]);
  });
});

describe("extra time that may have been missed", () => {
  // The true moment of the point is in extra time, unless the match is not a final.
  const CASES = [["0", { is_final: 0 }, 4], ["6", { is_final: 6 }, 5], ["absent", {}, 5]] as const;

  test.each(CASES)("first connection during extra time, is_final %s", (_name, more, quarter) => {
    const update = run(game("Extra Time", [1, 0, 0, 0], more));
    expect(update.state.phase).toBe("before");
    expect(spansOf(update)).toEqual([[at(1, 0), at(quarter, null)]]);
  });

  test.each(CASES)("the whole of extra time lost in a gap, is_final %s", (_name, more, quarter) => {
    const start = [START, time("Q4 29:00"), LOST];
    const spans = [[at(4, 1740), at(quarter, null)]];
    expect(spansOf(run(...start, game("Full Time", [1, 0, 0, 0], more)))).toEqual(spans);
    expect(spansOf(run(...start, time("Full Time"), game("Full Time", [1, 0, 0, 0], { ...more, complete: 100 })))).toEqual(spans);
  });

  test("only a game says that the match is not a final", () => {
    const [, data] = score("Full Time", [1, 0, 0, 0]);
    const update = run(START, time("Q4 29:00"), LOST, ["score", { ...(data as object), is_final: 0 }]);
    expect(spansOf(update)).toEqual([[at(4, 1740), at(5, null)]]);
  });
});

describe("current quarter unknown", () => {
  // The match goes on to the third quarter unseen: the true moments are there.
  const CASES = [["0", { is_final: 0 }, 4], ["absent", {}, 5]] as const;

  for (const [name, more, quarter] of CASES) {
    const lost = [game(null, [0, 0, 0, 0], more), time("Q1 10:00"), LOST];

    test.each(["", "Delay"])(`a game labelled %j after a gap may be of any quarter, is_final ${name}`, (label) => {
      const [span] = spansOf(run(...lost, game(label, [1, 0, 0, 0], more)));
      expect(span).toEqual([at(1, 600), at(quarter, null)]);
      expect(compareTimes(span[0], at(3, 300))).toBeLessThan(0);
      expect(compareTimes(span[1], at(3, 300))).toBeGreaterThan(0);
    });

    test.each(["", "Delay"])(`it stays unknown after a total labelled %j, until a clock, is_final ${name}`, (label) => {
      const update = run(...lost, game(label, [1, 0, 0, 0], more), score(label, [2, 0, 0, 0]), score("Q3 12:00", [3, 0, 0, 0]));
      expect(spansOf(update)).toEqual([
        [at(1, 600), at(quarter, null)], [at(1, 600), at(quarter, null)], [at(3, 720), at(3, 720)],
      ]);
    });
  }

  test("a clock or a known break makes it known, not Full Time nor an unknown label", () => {
    const lost = [START, time("Q1 10:00"), LOST];
    expect(run(START).state.isTimeLost).toBe(true);
    expect(run(...lost).state.isTimeLost).toBe(true);
    for (const label of ["Q1 10:05", "Quarter Time", "Half Time", "3/4 Time"]) {
      expect(run(...lost, time(label)).state.isTimeLost).toBe(false);
    }
    for (const label of ["", "Delay", "Full Time"]) expect(run(...lost, time(label)).state.isTimeLost).toBe(true);
  });

  test("a connection lost again makes it unknown again, even in a gap already open", () => {
    const { state } = run(START, time("Q1 10:00"), LOST, time("Q2 1:00"), LOST);
    expect([state.gapFrom, state.isTimeLost]).toEqual([at(1, 600), true]);
  });

  test("a clock of the last quarter after the gap, then Full Time: the point is in the last quarter", () => {
    expect(spansOf(run(START, time("Q1 10:00"), LOST, time("Q4 28:00"), score("Full Time", [1, 0, 0, 0]))))
      .toEqual([[at(1, 600), at(4, null)]]);
  });

  test("a refused total, then a score without a clock", () => {
    const refused: Raw = ["score", { timestr: "Q2 1:00", score: null }];
    for (const label of ["", "Delay"]) {
      expect(spansOf(run(START, time("Q1 10:00"), refused, score(label, [1, 0, 0, 0])))).toEqual([[at(1, 600), at(5, null)]]);
    }
  });

  test("without any label, even a followed match may have moved on", () => {
    const ordinary = game(null, [0, 0, 0, 0], { is_final: 0 });
    expect(spansOf(run(ordinary, time("Q1 10:00"), score("", [1, 0, 0, 0])))).toEqual([[at(1, 600), at(4, null)]]);
  });
});

describe("match that is not a final", () => {
  const ORDINARY = game(null, [0, 0, 0, 0], { is_final: 0 });

  test("is known from its game, for good", () => {
    expect(run(START).state.hasExtraTime).toBe(true);
    expect(run(ORDINARY, game("Q1 1:00", [0, 0, 0, 0], { is_final: 6 })).state.hasExtraTime).toBe(false);
    // The game itself is read with it.
    expect(clockOf(run(START, time("Q4 5:00"), game("Delay", [0, 0, 0, 0], { is_final: 0 })))).toEqual(["break", 4, 300]);
  });

  test("an unknown label in the last quarter is only a break", () => {
    const messages = [ORDINARY, time("Q4 5:00"), time("Delay"), score("Delay", [1, 0, 0, 0]), time("Q4 5:10"), score("Q4 6:00", [2, 0, 0, 0])];
    const updates = messages.map((_, i) => run(...messages.slice(0, i + 1)));
    expect(updates.map((update) => update.state.phase)).toEqual(["before", "playing", "break", "break", "playing", "playing"]);
    expect(spansOf(updates.at(-1)!)).toEqual([[at(4, 300), at(4, null)], [at(4, 360), at(4, 360)]]);
  });

  test("an unknown label after Full Time changes nothing", () => {
    const update = run(ORDINARY, time("Q4 30:00"), time("Full Time"), time("Delay"));
    expect(clockOf(update)).toEqual(["full", 4, 1800]);
    expect(update.notes).toEqual(["unknown-label"]);
  });
});

describe("last quarter reopened", () => {
  const STOPPED = [START, time("Q4 5:00"), time("Delay")];

  test("a later clock of the last quarter reopens it, an older one does not", () => {
    const reopened = run(...STOPPED, time("Q4 5:10"));
    expect(clockOf(reopened)).toEqual(["playing", 4, 310]);
    expect(reopened.state.lengths).toEqual([null, null, null, null]);
    for (const label of ["Q4 5:00", "Q3 30:00", "3/4 Time"]) {
      expect(clockOf(run(...STOPPED, time(label)))).toEqual(["extra", 5, 0]);
    }
  });

  test("a point lost after it is inside its interval", () => {
    const LATER = score("Q4 10:00", [1, 0, 0, 0]);
    for (const [messages, from] of [
      [[...STOPPED, time("Q4 5:10"), LOST, LATER], 310],
      [[...STOPPED, LOST, LATER], 300],
      [[...STOPPED, LOST, time("Q4 9:00"), LATER], 300],
    ] as const) {
      const [span] = spansOf(run(...messages));
      expect(span).toEqual([at(4, from), at(4, 600)]);
      expect(compareTimes(span[0], at(4, 400))).toBeLessThan(0);
      expect(compareTimes(span[1], at(4, 400))).toBeGreaterThan(0);
    }
  });

  test("the plays placed in extra time are repaired, without a correction of the score", () => {
    const start = [START, time("Q4 5:00"), score("Delay", [1, 0, 0, 0]), score("Delay", [2, 0, 0, 0])];
    expect(spansOf(run(...start))).toEqual([[at(4, 300), at(5, null)], [at(5, null), at(5, null)]]);
    const update = run(...start, time("Q4 5:10"));
    expect(spansOf(update)).toEqual([[at(4, 300), at(4, 310)], [at(4, 300), at(4, 310)]]);
    expect(update.changes).toEqual(update.state.plays.map((play) => ({ change: "corrected", play })));
    expect(update.state.correctedAt).toBeNull();
  });

  test("the repair comes before the total of the same message", () => {
    const start = [START, time("Q4 5:00"), score("Delay", [1, 0, 0, 0])];
    const added = run(...start, score("Q4 5:10", [2, 0, 0, 0]));
    expect(spansOf(added)).toEqual([[at(4, 300), at(4, 310)], [at(4, 310), at(4, 310)]]);
    expect(added.changes.map(({ change, play }) => [change, play.n])).toEqual([["corrected", 1], ["added", 2]]);
    const both = run(...start, score("Q4 5:10", [0, 1, 0, 0]));
    expect(both.changes).toEqual([{ change: "corrected", play: both.state.plays[0] }]);
    expect(both.state.plays[0]).toMatchObject({ kind: "behind", from: at(4, 300), to: at(4, 310) });
    const removed = run(...start, score("Q4 5:10", [0, 0, 0, 0]));
    expect(removed.changes.map(({ change, play }) => [change, play.n])).toEqual([["removed", 1]]);
  });

  test("a refused total repairs nothing", () => {
    const update = run(...STOPPED, ["score", { timestr: "Q4 5:10", score: null }]);
    expect(clockOf(update)).toEqual(["extra", 5, 0]);
    expect(update.state.gapFrom).toEqual(at(5, null));
  });
});

test("the same frozen inputs always give the same result, and are left untouched", () => {
  const raws: (Raw | null)[] = [
    START, score("Q1 2:00", [1, 0, 0, 0]), LOST, game("Q2 2:00", [1, 3, 2, 0]), score("Q2 3:00", [0, 4, 1, 0]),
    score("Q2 4:00", [99, -1, 0, 0]), time("Half Time"), time("Q4 5:00"), score("Delay", [2, 4, 1, 0]),
    time("Q4 5:10"), score("Q4 6:00", [2, 3, 1, 1]), game("Full Time", [2, 3, 1, 1], { complete: 100 }),
  ];
  let state: FootballState = deepFreeze(createFootballMatch());
  raws.forEach((raw, i) => {
    if (!raw) {
      expect(openGap(state)).toEqual(openGap(state));
      state = deepFreeze(openGap(state));
      return;
    }
    deepFreeze(raw);
    const message = deepFreeze(readSourceMessage(...raw)!);
    expect(readSourceMessage(...raw)).toEqual(message);
    const update = applyMessage(state, message, i);
    expect(applyMessage(state, message, i)).toEqual(update);
    state = deepFreeze(update.state);
  });
  expect(state.isConfirmed).toBe(true);
});
