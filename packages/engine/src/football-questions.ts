// football-questions.ts — the 21 predictions of a football match: when each one opens and closes, its
// answer, the picks of the CPU players and the leaderboard. Nothing here is stored as a right answer:
// everything is worked out again from the match, so a corrected score changes the answers and the points.
import { BOTS, botPick, type Bot } from "./bots";
import { compareTimes, type FootballState, type FootballTotals, type MatchTime, type Play, type PlayKind, type Side } from "./football";
import { rankRows, type Standing } from "./leaderboard";

export type QuestionKind = "win" | "first" | "goals" | "window" | "match";
export type FootballAnswer = Side | "level" | "low" | "mid" | "high";

// `quarter`: `null` for the match. `from` (included) and `until` (excluded): seconds of the quarter,
// for the five-minute questions only.
export interface FootballQuestion {
  id: string; kind: QuestionKind; quarter: number | null;
  from: number | null; until: number | null; options: FootballAnswer[];
}

// Question id → total when it closed. A question found here never opens again.
export type ClosedQuestions = Record<string, FootballTotals>;

// `total`: questions with a result so far, the same on every row.
export interface FootballStanding extends Standing { correct: number; total: number }

const POINTS_PER_HIT = 10;
const LAST_QUARTER = 4;
const SHORTEST_QUARTER = 1200; // a quarter lasts at least 20 minutes
const FIRST_WINDOW_CLOSES = 480;
const SECOND_WINDOW_CLOSES = 1080;
const SECOND_WINDOW_FROM = 1200;

function listQuestions(): FootballQuestion[] {
  const ofQuarter = (quarter: number): FootballQuestion[] => {
    const whole = { quarter, from: null, until: null };
    return [
      { id: `q${quarter}_win`, kind: "win", ...whole, options: ["home", "away"] },
      { id: `q${quarter}_first`, kind: "first", ...whole, options: ["home", "away"] },
      { id: `q${quarter}_goals`, kind: "goals", ...whole, options: ["low", "mid", "high"] },
      { id: `q${quarter}_w10`, kind: "window", quarter, from: 600, until: 900, options: ["home", "away", "level"] },
      { id: `q${quarter}_w20`, kind: "window", quarter, from: SECOND_WINDOW_FROM, until: 1500, options: ["home", "away", "level"] },
    ];
  };
  return [
    ...[1, 2, 3, 4].flatMap(ofQuarter),
    { id: "match", kind: "match", quarter: null, from: null, until: null, options: ["home", "away"] },
  ];
}

// Marked pure: a bundle that does not use the questions leaves them out.
export const FOOTBALL_QUESTIONS: readonly FootballQuestion[] = /* @__PURE__ */ listQuestions();

// --- Where the match is ---

/** The moment the match has reached. Quarter 0 before it starts, a `null` clock when it is stopped. */
export function reachedTime({ phase, quarter, clock }: FootballState): MatchTime {
  if (phase === "before") return { quarter: 0, clock: null };
  return { quarter, clock: phase === "playing" ? clock : null };
}

/**
 * The moment probably reached `elapsedMs` after the last known clock. Only good for closing questions
 * when no message comes: it never gives an answer.
 */
export function estimateTime(state: FootballState, elapsedMs: number): MatchTime {
  const { quarter, clock } = reachedTime(state);
  return { quarter, clock: clock === null ? null : clock + Math.floor(elapsedMs / 1000) };
}

// --- Opening and closing ---

const hasReached = (time: MatchTime, quarter: number, clock: number) => compareTimes(time, { quarter, clock }) >= 0;

const isSecondWindow = ({ kind, from }: FootballQuestion) => kind === "window" && from === SECOND_WINDOW_FROM;

function isCloseDue(question: FootballQuestion, time: MatchTime): boolean {
  const { kind, quarter } = question;
  if (quarter === null) return hasReached(time, LAST_QUARTER, 0);
  if (kind !== "window") return hasReached(time, quarter, 0);
  return hasReached(time, quarter, isSecondWindow(question) ? SECOND_WINDOW_CLOSES : FIRST_WINDOW_CLOSES);
}

/**
 * Adds each question that `time` closes, with `totals`. One already closed keeps its own total.
 * Returns the same object when there is nothing to close.
 */
export function closeQuestions(closed: ClosedQuestions, time: MatchTime, totals: FootballTotals): ClosedQuestions {
  const due = FOOTBALL_QUESTIONS.filter((q) => !Object.hasOwn(closed, q.id) && isCloseDue(q, time));
  return due.length === 0 ? closed : { ...closed, ...Object.fromEntries(due.map((q) => [q.id, totals])) };
}

/** Whether a pick is accepted. A closed question stays closed, even when the clock goes back. */
export function isQuestionOpen(question: FootballQuestion, time: MatchTime, closed: ClosedQuestions): boolean {
  const { id, kind, quarter } = question;
  if (Object.hasOwn(closed, id) || isCloseDue(question, time)) return false;
  if (quarter === null) return true;
  if (kind !== "window") return time.quarter >= quarter - 1;
  // The second window opens when the first one closes, which the clock cannot undo by going back.
  if (isSecondWindow(question)) return Object.hasOwn(closed, `q${quarter}_w10`) || hasReached(time, quarter, FIRST_WINDOW_CLOSES);
  return hasReached(time, quarter, 0);
}

// --- The answer ---

/**
 * Last second of a quarter that the answers can count on, `Infinity` once it is over. A stop before
 * 20:00 cannot be the end: it is an unexpected label, or the start of the break was missed.
 */
function settledClock({ phase, quarter: current, clock, lengths }: FootballState, quarter: number): number {
  if (current < quarter) return 0;
  // Extra time starts with an unknown label, which may also come in the middle of the last quarter.
  const isMaybeExtra = phase === "extra" && quarter === LAST_QUARTER;
  if (!isMaybeExtra && (current > quarter || phase === "full")) return Infinity;
  const last = isMaybeExtra ? lengths[quarter - 1] ?? 0 : clock;
  return phase !== "playing" && last >= SHORTEST_QUARTER ? Infinity : last;
}

type Place = "inside" | "outside" | "maybe";

/** Where a play is, compared with the quarter or the five minutes of a question. */
function placeOf(play: Play, quarter: number, { from, until }: FootballQuestion, lengths: FootballState["lengths"]): Place {
  if (play.to.quarter < quarter || play.from.quarter > quarter) return "outside";
  const isWithin = play.from.quarter === quarter && play.to.quarter === quarter;
  if (from === null || until === null) return isWithin ? "inside" : "maybe";

  const earliest = play.from.quarter < quarter ? 0 : play.from.clock ?? lengths[quarter - 1] ?? 0;
  const latest = play.to.quarter > quarter ? Infinity : play.to.clock ?? Infinity;
  if (latest < from || earliest >= until) return "outside";
  return isWithin && earliest >= from && latest < until ? "inside" : "maybe";
}

const pointsOf = ({ goal, behind }: Record<PlayKind, number>) => 6 * goal + behind;

/** The side ahead whatever the uncertain plays are, `whenLevel` for a certain tie, or no result. */
function certainLeader(sure: Play[], unsure: Play[], whenLevel: FootballAnswer[]): FootballAnswer[] {
  const pointsFor = (plays: Play[], side: Side) =>
    plays.reduce((sum, play) => (play.side === side ? sum + (play.kind === "goal" ? 6 : 1) : sum), 0);
  const margin = pointsFor(sure, "home") - pointsFor(sure, "away");
  if (margin - pointsFor(unsure, "away") > 0) return ["home"];
  if (margin + pointsFor(unsure, "home") < 0) return ["away"];
  return margin === 0 && unsure.length === 0 ? whenLevel : [];
}

const bracketOf = (goals: number): FootballAnswer => (goals <= 5 ? "low" : goals <= 7 ? "mid" : "high");

const isExact = ({ from, to }: Play) => compareTimes(from, to) === 0;

/** Whether `a` is certainly before `b`. At the same exact second, the order of arrival decides. */
function isBefore(a: Play, b: Play): boolean {
  const order = compareTimes(a.to, b.from);
  return order < 0 || (order === 0 && isExact(a) && isExact(b) && a.n < b.n);
}

function certainFirst(sure: Play[], unsure: Play[]): FootballAnswer[] {
  const candidates = [...sure, ...unsure].filter((goal) => !sure.some((other) => isBefore(other, goal)));
  const sides = new Set(candidates.map((goal) => goal.side));
  return sides.size === 1 ? [...sides] : [];
}

/**
 * The right answers of a question. `null`: not known yet. `[]`: no result, because nothing happened or
 * because the answer is not certain. Both sides are right when a quarter or the match ends level.
 */
export function answersOf(question: FootballQuestion, state: FootballState): FootballAnswer[] | null {
  const { kind, quarter, until } = question;
  if (quarter === null) {
    if (!state.isConfirmed) return null;
    const margin = pointsOf(state.totals.home) - pointsOf(state.totals.away);
    return margin > 0 ? ["home"] : margin < 0 ? ["away"] : ["home", "away"];
  }

  // Points of this period may still be missing. A `null` clock is the end of the quarter.
  if (state.gapFrom && compareTimes(state.gapFrom, { quarter, clock: until }) < 0) return null;
  const isOver = settledClock(state, quarter) >= (until ?? Infinity);
  if (!isOver && kind !== "first") return null;

  const placed = (place: Place) => state.plays.filter((play) => placeOf(play, quarter, question, state.lengths) === place);
  const sure = placed("inside");
  const unsure = placed("maybe");
  if (kind === "win") return certainLeader(sure, unsure, ["home", "away"]);
  if (kind === "window") return certainLeader(sure, unsure, ["level"]);

  const sureGoals = sure.filter((play) => play.kind === "goal");
  const unsureGoals = unsure.filter((play) => play.kind === "goal");
  if (kind === "first") {
    if (sureGoals.length === 0) return isOver ? [] : null;
    return certainFirst(sureGoals, unsureGoals);
  }
  const fewest = bracketOf(sureGoals.length);
  return fewest === bracketOf(sureGoals.length + unsureGoals.length) ? [fewest] : [];
}

// --- The CPU players and the leaderboard ---

/**
 * A CPU player's pick, derived like in basketball from the total when the question closed. It never
 * picks `level`, and draws the number of goals.
 */
export function footballBotPick(matchId: string, question: FootballQuestion, bot: Bot, totalsAtClose: FootballTotals): string {
  if (question.kind === "goals") return botPick(matchId, question.id, bot, question.options, {});
  const tally = { home: pointsOf(totalsAtClose.home), away: pointsOf(totalsAtClose.away) };
  return botPick(matchId, question.id, bot, ["home", "away"], tally);
}

/**
 * Leaderboard of a match, ranked like computeStandings. `picks`: nickname → question id → choice.
 * Only the questions with a result count. One missing from `closed` gives nothing to the CPU players.
 */
export function computeFootballStandings({ matchId, state, closed, picks }: {
  matchId: string;
  state: FootballState;
  closed: ClosedQuestions;
  picks: Record<string, Record<string, string>>;
}): FootballStanding[] {
  const results = FOOTBALL_QUESTIONS.flatMap((question) => {
    const answers: string[] = answersOf(question, state) ?? [];
    return answers.length > 0 ? [{ question, answers }] : [];
  });
  const rowOf = (id: string, name: string, isBot: boolean, pickOf: (question: FootballQuestion) => string | null): FootballStanding => {
    const correct = results.filter(({ question, answers }) => {
      const pick = pickOf(question);
      return pick !== null && answers.includes(pick);
    }).length;
    return { rank: 0, id, name, isBot, points: POINTS_PER_HIT * correct, correct, total: results.length };
  };

  // Own properties only: a nickname or an id such as `constructor` must not reach the prototype.
  return rankRows([
    ...Object.entries(picks).map(([name, choices]) =>
      rowOf(name, name, false, ({ id }) => (Object.hasOwn(choices, id) ? choices[id] : null))),
    ...BOTS.map((bot) => rowOf(bot.id, bot.name, true, (question) =>
      (Object.hasOwn(closed, question.id) ? footballBotPick(matchId, question, bot, closed[question.id]) : null))),
  ]);
}
