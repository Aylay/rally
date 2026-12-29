import { describe, expect, test } from "vitest";
import {
  FOOTBALL_QUESTIONS, answersOf, applyMessage, closeQuestions, createFootballMatch, cutScript, isQuestionOpen, makeRng,
  openGap, reachedTime, readSourceMessage, scriptMatch,
  type ClosedQuestions, type FootballAnswer, type FootballQuestion, type FootballState, type ScriptMessage, type ScriptPlay,
} from "../src/index";

type Received = (ScriptMessage | null)[];
interface Match { received: Received; plays: ScriptPlay[] }

// --- The truth, from the exact points of the script and nothing of the code under test. ---

function truthOf({ kind, quarter, from, until }: FootballQuestion, plays: ScriptPlay[]): FootballAnswer[] {
  const counted = plays.filter(({ time }) => (quarter === null || time.quarter === quarter)
    && (from === null || time.clock! >= from) && (until === null || time.clock! < until));
  const goals = counted.filter((play) => play.kind === "goal");
  if (kind === "goals") return [goals.length < 6 ? "low" : goals.length < 8 ? "mid" : "high"];
  if (kind === "first") return goals.length === 0 ? [] : [goals.reduce((a, b) => (b.time.clock! < a.time.clock! ? b : a)).side];
  let home = 0, away = 0;
  for (const play of counted) {
    const worth = play.kind === "goal" ? 6 : 1;
    if (play.side === "home") home += worth;
    else away += worth;
  }
  if (home === away) return kind === "window" ? ["level"] : ["home", "away"];
  return [home > away ? "home" : "away"];
}

// --- The matches ---

/** One or two cuts at random places. The later one is made first, so that both see whole messages. */
function cutOnceOrTwice(seed: string, messages: ScriptMessage[]): Received {
  const rng = makeRng(`${seed}:cuts`);
  const cut = (sent: ScriptMessage[]) => {
    const first = Math.floor(rng() * sent.length);
    const count = Math.min(1 + Math.floor(rng() * 200), sent.length - first);
    return { first, received: cutScript(sent, first, count) };
  };
  const later = cut(messages);
  if (later.first === 0 || rng() < 0.5) return later.received;
  return [...cut(messages.slice(0, later.first)).received, ...later.received.slice(later.first)];
}

/** Every break has an unknown label, and 3% of all the labels are erased or unknown. */
function spoilLabels(seed: string, received: Received): Received {
  const rng = makeRng(`${seed}:labels`);
  return received.map((m) => {
    if (!m) return m;
    const isBreak = ["Quarter Time", "Half Time", "3/4 Time"].includes(m.data.timestr ?? "");
    const draw = rng();
    const timestr = draw < 0.015 ? "" : draw < 0.03 || isBreak ? "Delay" : m.data.timestr;
    return { ...m, data: { ...m.data, timestr } } as ScriptMessage;
  });
}

// `maxLost`: most of the answers that a doubt may cost. It only guards against a rule that gives up too often.
const GROUPS = {
  cut: { count: 6000, maxLost: 0.25, make(seed: string): Match {
    const { messages, plays } = scriptMatch(seed);
    return { received: cutOnceOrTwice(seed, messages), plays };
  } },
  corrected: { count: 2000, maxLost: 0, make(seed: string): Match {
    const { messages, plays } = scriptMatch(seed, { corrections: 0.1 });
    return { received: messages, plays };
  } },
  "cut and poorly labelled": { count: 2000, maxLost: 0.35, make(seed: string): Match {
    const { messages, plays } = scriptMatch(seed);
    return { received: spoilLabels(seed, cutOnceOrTwice(seed, messages)), plays };
  } },
  whole: { count: 200, maxLost: 0, make(seed: string): Match {
    const { messages, plays } = scriptMatch(seed);
    return { received: messages, plays };
  } },
};
type Group = keyof typeof GROUPS;
const NAMES = Object.keys(GROUPS) as Group[];

// A gap opens just before the first message received after it, as the server will do.
function step(state: FootballState, m: ScriptMessage | null): FootballState {
  return m ? applyMessage(state, readSourceMessage(m.event, m.data)!, m.at).state : openGap(state);
}

describe("made-up matches", () => {
  test.each(NAMES)("%s: no wrong answer, only questions without a result", (name) => {
    const { count, maxLost, make } = GROUPS[name];
    let lost = 0;
    const wrong: string[] = [];
    for (let i = 0; i < count; i++) {
      const seed = `${name}:${i}`;
      const { received, plays } = make(seed);
      const state = received.reduce(step, createFootballMatch());
      for (const question of FOOTBALL_QUESTIONS) {
        const answers = answersOf(question, state);
        const truth = truthOf(question, plays);
        if (answers?.join() === truth.join()) continue;
        if (answers?.length === 0) lost++;
        else wrong.push(`${seed} ${question.id}: ${answers} instead of ${truth}`);
      }
    }
    expect(wrong).toEqual([]);
    // Exactly none when nothing is lost.
    expect(lost / (count * FOOTBALL_QUESTIONS.length)).toBeLessThanOrEqual(maxLost);
  }, 30_000);

  test("after every message of 500 matches: closed before answered, never closed and open, and answers that hold", () => {
    for (let i = 0; i < 500; i++) {
      const name = NAMES[i % NAMES.length];
      const seed = `${name}:${i}`;
      let state = createFootballMatch();
      let closed: ClosedQuestions = {};
      const given = new Map<string, string>();
      for (const m of GROUPS[name].make(seed).received) {
        const { totals } = state;
        state = step(state, m);
        if (!m) continue;
        const time = reachedTime(state);
        closed = closeQuestions(closed, time, totals);
        for (const question of FOOTBALL_QUESTIONS) {
          const { id } = question;
          const isClosed = Object.hasOwn(closed, id);
          const answers = answersOf(question, state);
          if (answers && !isClosed) throw new Error(`${seed} ${id}: answered before it closed, at ${m.at}`);
          if (isClosed && isQuestionOpen(question, time, closed)) throw new Error(`${seed} ${id}: closed and open, at ${m.at}`);
          if (name !== "whole") continue;
          const before = given.get(id);
          if (before !== undefined && before !== answers?.join()) throw new Error(`${seed} ${id}: the answer changed, at ${m.at}`);
          if (answers) given.set(id, answers.join());
        }
      }
      expect(Object.keys(closed)).toHaveLength(FOOTBALL_QUESTIONS.length);
    }
  }, 30_000);
});
