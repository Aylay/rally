import { describe, expect, test } from "vitest";
import {
  applyMessage, compareTimes, createFootballMatch, cutScript, makeRng, openGap, readSourceMessage, scriptMatch,
  type FootballState, type Play, type PlayKind, type ScriptMessage, type ScriptPlay, type Side,
} from "../src/index";

const CUT_MATCHES = 4000;
const CORRECTED_MATCHES = 3000;
const CUT_AND_CORRECTED_MATCHES = 3000;
const POORLY_LABELLED_MATCHES = 2000;

const totalOf = (m: ScriptMessage) => (m.event === "timestr" ? null : m.event === "game" ? m.data : m.data.score);

/** Whether the plays give exactly the totals. */
function addsUp({ plays, totals }: FootballState): boolean {
  let homeGoals = 0, homeBehinds = 0, awayGoals = 0, awayBehinds = 0;
  for (const { side, kind } of plays) {
    if (side === "home") { if (kind === "goal") homeGoals++; else homeBehinds++; }
    else if (kind === "goal") awayGoals++; else awayBehinds++;
  }
  return homeGoals === totals.home.goal && homeBehinds === totals.home.behind
    && awayGoals === totals.away.goal && awayBehinds === totals.away.behind;
}

/** Plays the messages, checking the plays after each one. */
function follow(messages: ({ at: number; event: string; data: unknown } | null)[]): FootballState {
  let state = createFootballMatch();
  for (const m of messages) {
    state = m ? applyMessage(state, readSourceMessage(m.event, m.data)!, m.at).state : openGap(state);
    if (!addsUp(state)) throw new Error(`The plays do not add up after ${JSON.stringify(m)}`);
  }
  return state;
}

const countOf = (plays: { side: Side; kind: PlayKind }[], side: Side, kind: PlayKind) =>
  plays.filter((p) => p.side === side && p.kind === kind).length;

function expectRightEnd(state: FootballState, truth: ScriptPlay[]) {
  expect([state.phase, state.isConfirmed]).toEqual(["full", true]);
  expect(state.totals).toEqual({
    home: { goal: countOf(truth, "home", "goal"), behind: countOf(truth, "home", "behind") },
    away: { goal: countOf(truth, "away", "goal"), behind: countOf(truth, "away", "behind") },
  });
}

const isExact = ({ from, to }: Play) => compareTimes(from, to) === 0;

/** The true points without an interval of their own. The one that ends first is used first. */
function misplaced(plays: Play[], truth: ScriptPlay[]): ScriptPlay[] {
  const left = [...plays];
  return [...truth].sort((a, b) => compareTimes(a.time, b.time)).filter(({ side, kind, time }) => {
    const fitting = left.filter((p) => p.side === side && p.kind === kind
      && compareTimes(p.from, time) <= 0 && compareTimes(time, p.to) <= 0);
    if (fitting.length === 0) return true;
    const best = fitting.reduce((a, b) => (compareTimes(b.to, a.to) < 0 ? b : a));
    left.splice(left.indexOf(best), 1);
    return false;
  });
}

/** Whether one of the messages lost lowers a count: the only thing a total may not reveal. */
function losesCorrection(messages: ScriptMessage[], first: number, count: number): boolean {
  let known = totalOf(messages[0])!;
  return messages.some((m, i) => {
    const total = totalOf(m);
    if (!total) return false;
    const isLowered = total.hgoals < known.hgoals || total.hbehinds < known.hbehinds
      || total.agoals < known.agoals || total.abehinds < known.abehinds;
    known = total;
    return isLowered && i >= first && i < first + count;
  });
}

/** A random cut of 1 to `longest` messages, which may reach the end of the match. */
function drawCut(seed: string, messages: ScriptMessage[], longest: number) {
  const rng = makeRng(`${seed}:cut`);
  const first = Math.floor(rng() * messages.length);
  return { first, count: Math.min(1 + Math.floor(rng() * longest), messages.length - first) };
}

/** One or two cuts at random places. The later one is made first, so that both see whole messages. */
function cutOnceOrTwice(seed: string, messages: ScriptMessage[]): (ScriptMessage | null)[] {
  const later = drawCut(`${seed}:later`, messages, 150);
  const cut = cutScript(messages, later.first, later.count);
  if (later.first === 0 || makeRng(`${seed}:cuts`)() < 0.5) return cut;
  const start = messages.slice(0, later.first);
  const earlier = drawCut(`${seed}:earlier`, start, 150);
  return [...cutScript(start, earlier.first, earlier.count), ...cut.slice(later.first)];
}

/** Every break has an unknown label, and 3% of all the labels are erased or unknown. */
function spoilLabels(seed: string, messages: (ScriptMessage | null)[]) {
  const rng = makeRng(`${seed}:labels`);
  return messages.map((m) => {
    if (!m) return m;
    const isBreak = ["Quarter Time", "Half Time", "3/4 Time"].includes(m.data.timestr ?? "");
    const draw = rng();
    const timestr = draw < 0.015 ? "" : draw < 0.03 || isBreak ? "Delay" : m.data.timestr;
    return { ...m, data: { ...m.data, timestr } };
  });
}

describe("script", () => {
  test("the same seed gives the same match, another one does not", () => {
    expect(scriptMatch("a", { corrections: 0.1 })).toEqual(scriptMatch("a", { corrections: 0.1 }));
    expect(scriptMatch("a")).toEqual(scriptMatch("a", { corrections: 0 }));
    expect(scriptMatch("a")).not.toEqual(scriptMatch("b"));
  });

  test("speaks like the source", () => {
    const { messages, plays } = scriptMatch("shape");
    const zero = { hscore: 0, hgoals: 0, hbehinds: 0, ascore: 0, agoals: 0, abehinds: 0 };
    expect(messages[0]).toEqual({ at: 0, event: "game", data: { ...zero, complete: 0, is_final: 0, timestr: null } });
    expect(messages.at(-1)).toMatchObject({ event: "game", data: { complete: 100, is_final: 0, timestr: "Full Time" } });
    expect(messages.filter((m) => m.event === "score")).toHaveLength(plays.length);
    const labels = messages.slice(1, -1).map((m) => m.data.timestr!);
    expect(labels.filter((label) => !/^Q[1-4] ( \d|\d\d):[0-5]\d$/.test(label)))
      .toEqual(["Quarter Time", "Half Time", "3/4 Time", "Full Time"]);
    expect(messages.map((m) => m.at)).toEqual(messages.map((m) => m.at).sort((a, b) => a - b));
  });

  test("has quarters, breaks, clocks and points of a plausible size", () => {
    let points = 0, goals = 0;
    for (let i = 0; i < 300; i++) {
      const { messages, plays } = scriptMatch(`size:${i}`);
      points += plays.length;
      goals += plays.filter((p) => p.kind === "goal").length;
      const times = messages.filter((m) => m.event === "timestr");
      let start = 0;
      ["Quarter Time", "Half Time", "3/4 Time", "Full Time"].forEach((label, q) => {
        const end = times.find((m) => m.data.timestr === label)!.at;
        expect(end - start).toBeGreaterThanOrEqual(26 * 60_000);
        expect(end - start).toBeLessThanOrEqual(34 * 60_000);
        const ticks = [start, ...times.map((m) => m.at).filter((at) => at > start && at < end)];
        for (let t = 1; t < ticks.length; t++) {
          expect(ticks[t] - ticks[t - 1]).toBeGreaterThanOrEqual(8_000);
          expect(ticks[t] - ticks[t - 1]).toBeLessThanOrEqual(15_000);
        }
        start = end + [390_000, 1_200_000, 390_000, 0][q];
      });
    }
    expect(points / 300).toBeGreaterThan(40);
    expect(points / 300).toBeLessThan(55);
    expect(goals / points).toBeGreaterThan(0.5);
    expect(goals / points).toBeLessThan(0.6);
  });

  test("a correction comes 3 to 15 seconds after its point, and removes it half of the time", () => {
    let removed = 0, changed = 0;
    for (let i = 0; i < 100; i++) {
      const { messages, plays } = scriptMatch(`all corrected:${i}`, { corrections: 1 });
      const scores = messages.filter((m) => m.event === "score");
      expect(scores.length % 2).toBe(0);
      for (let s = 0; s < scores.length; s += 2) {
        const delay = scores[s + 1].at - scores[s].at;
        expect(delay).toBeGreaterThanOrEqual(3_000);
        expect(delay).toBeLessThanOrEqual(15_000);
      }
      changed += plays.length;
      removed += scores.length / 2 - plays.length;
    }
    expect(removed / (removed + changed)).toBeGreaterThan(0.45);
    expect(removed / (removed + changed)).toBeLessThan(0.55);
  });
});

describe("cut", () => {
  const { messages } = scriptMatch("cut");

  test("the messages lost become one null, then a game with the total and the clock of that moment", () => {
    const cut = cutScript(messages, 100, 200);
    expect(cut).toHaveLength(messages.length - 200 + 2);
    expect(cut.slice(0, 100)).toEqual(messages.slice(0, 100));
    expect(cut[100]).toBeNull();
    expect(cut.slice(102)).toEqual(messages.slice(300));
    const { hscore, ascore } = totalOf(messages.slice(0, 300).filter((m) => m.event !== "timestr").at(-1)!)!;
    expect(cut[101]).toMatchObject({
      at: messages[299].at, event: "game", data: { hscore, ascore, is_final: 0, timestr: messages[299].data.timestr },
    });
  });

  test("a cut up to the end still ends the match", () => {
    expect(cutScript(messages, 100, messages.length - 100).at(-1)).toEqual(messages.at(-1));
  });

  test("leaves the messages untouched", () => {
    const copy = structuredClone(messages);
    cutScript(messages, 10, 50);
    expect(messages).toEqual(copy);
  });
});

describe("made-up matches", () => {
  test(`${CUT_MATCHES} matches with a cut: every true point is inside its own interval`, () => {
    for (let i = 0; i < CUT_MATCHES; i++) {
      const seed = `cut:${i}`;
      const { messages, plays } = scriptMatch(seed);
      const { first, count } = drawCut(seed, messages, 300);
      const state = follow(cutScript(messages, first, count));
      expectRightEnd(state, plays);
      expect(misplaced(state.plays, plays), seed).toEqual([]);
    }
  }, 60_000);

  test(`${CORRECTED_MATCHES} matches with corrections: without a cut, every moment is exact`, () => {
    for (let i = 0; i < CORRECTED_MATCHES; i++) {
      const seed = `corrected:${i}`;
      const { messages, plays } = scriptMatch(seed, { corrections: 0.1 });
      const state = follow(messages);
      expectRightEnd(state, plays);
      expect(state.plays.every(isExact), seed).toBe(true);
      expect(misplaced(state.plays, plays), seed).toEqual([]);
    }
  }, 60_000);

  test(`${CUT_AND_CORRECTED_MATCHES} matches with both: only a correction lost may misplace a point`, () => {
    let exceptions = 0;
    for (let i = 0; i < CUT_AND_CORRECTED_MATCHES; i++) {
      const seed = `both:${i}`;
      const { messages, plays } = scriptMatch(seed, { corrections: 0.1 });
      const { first, count } = drawCut(seed, messages, 40);
      const state = follow(cutScript(messages, first, count));
      expectRightEnd(state, plays);
      if (losesCorrection(messages, first, count)) exceptions++;
      else expect(misplaced(state.plays, plays), seed).toEqual([]);
    }
    expect(exceptions).toBeGreaterThan(0);
    expect(exceptions).toBeLessThan(CUT_AND_CORRECTED_MATCHES / 4);
  }, 60_000);

  test(`${POORLY_LABELLED_MATCHES} matches with cuts and poor labels: every true point is inside its own interval`, () => {
    let cutTwice = 0;
    for (let i = 0; i < POORLY_LABELLED_MATCHES; i++) {
      const seed = `labels:${i}`;
      const { messages, plays } = scriptMatch(seed);
      const received = spoilLabels(seed, cutOnceOrTwice(seed, messages));
      if (received.filter((m) => m === null).length === 2) cutTwice++;
      const state = follow(received);
      expectRightEnd(state, plays);
      expect(misplaced(state.plays, plays), seed).toEqual([]);
    }
    expect(cutTwice).toBeGreaterThan(POORLY_LABELLED_MATCHES / 3);
    expect(cutTwice).toBeLessThan(POORLY_LABELLED_MATCHES * 2 / 3);
  }, 60_000);
});
