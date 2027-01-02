// footballQuestions.ts — the questions of a football match, in words: which ones are open, where they are, when they
// close, and their answers in the order of the screen. When they open and close is decided by the engine.
import { FOOTBALL_QUESTIONS, isQuestionOpen, reachedTime, type ClosedQuestions, type FootballAnswer, type FootballQuestion, type QuestionKind } from "@rally/engine";
import { shortNameOf } from "./clubs";
import type { Played } from "./footballMessages";
import { text, timeOf, type TextId } from "./texts";

export type Clubs = { home: string; away: string };

/** When the picks on five minutes close, by the second when these minutes start, in seconds of the quarter. The engine has them, but does not give them. */
export const WINDOW_CLOSES: Readonly<Record<number, number>> = { 600: 480, 1_200: 1_080 };
const LAST_QUARTER = 4;
const ORDINALS = ["first", "second", "third", "fourth"];

/** In the order of the engine. */
export function questionsOpenIn({ state, closed }: Played): FootballQuestion[] {
  const time = reachedTime({ ...state, plays: [] });
  return FOOTBALL_QUESTIONS.filter((question) => isQuestionOpen(question, time, closed as ClosedQuestions));
}

const TITLES: Record<QuestionKind, TextId> = { win: "q.win", first: "q.first", goals: "q.goals", window: "q.window", match: "q.match" };
const TABS: Record<Exclude<QuestionKind, "window">, TextId> = { win: "tab.win", first: "tab.first", goals: "tab.goals", match: "tab.match" };

/** Where the question is, its title, when its picks close, and its tab. */
export function wordsOfQuestion({ kind, quarter, from, until }: FootballQuestion) {
  const period = quarter ?? LAST_QUARTER;
  const title = text(TITLES[kind], { ordinal: ORDINALS[period - 1] });
  if (kind === "window") {
    const start = timeOf(from!);
    return {
      where: text("q.where.window", { period, from: start, to: timeOf(until!) }), title,
      closes: text("close.clock", { time: timeOf(WINDOW_CLOSES[from!]) }), tab: text("tab.window", { from: start }),
    };
  }
  return {
    where: kind === "match" ? text("q.where.match") : text("q.where.quarter", { period }), title,
    closes: text("close.quarter", { period }), tab: text(TABS[kind], { period }),
  };
}

/** The first team on the left, the second one on the right, as everywhere on the page. */
const PLACES: FootballAnswer[] = ["home", "low", "level", "mid", "high", "away"];
export const optionsOf = ({ options }: FootballQuestion) => [...options].sort((a, b) => PLACES.indexOf(a) - PLACES.indexOf(b));

const WORDS: Record<Exclude<FootballAnswer, "home" | "away">, TextId> = { level: "a.level", low: "a.low", mid: "a.mid", high: "a.high" };
export const isTeam = (answer: string): answer is "home" | "away" => answer === "home" || answer === "away";
/** An answer, a team by its short name. */
export const answerTextOf = (answer: FootballAnswer, clubs: Clubs) => (isTeam(answer) ? shortNameOf(clubs[answer]) : text(WORDS[answer]));
