// board.ts — the rows of the leaderboard, and the marks and the pick shown on each of them. Derived, never stored.
import {
  BOTS, PREDICTIONS, SEED_EVENTS, botPick, computeStandings, deriveState, withPresent,
  type Bot, type MatchPrediction, type Standing,
} from "@rally/engine";
import { outcomeOf, winnersOf, type Outcome } from "./outcome";
import type { Scores } from "./scores";
import type { TextId } from "./texts";

export const WIN_POINTS = 10;
const VISITOR = "You"; // the key of my row, not its text. A reserved nickname: no player has it
const MAX_HUMAN_ROWS = 100; // the server cuts the table there

type Choices = Record<string, string>;
type Board = {
  cycle: number;
  seq: number;
  scores: Scores;
  roster: string[];
  me: string | null;
  choices: Choices;            // mine
  isSpotUnknown: boolean;      // after a reload, the server has not given my spot back yet
  arePicksUnknown: boolean;    // nor my picks: `choices` may lack some
};

function computeLocally({ cycle, seq, roster, me, choices, isSpotUnknown }: Board): Standing[] {
  // Without prototype: any nickname is a valid key, "constructor" included.
  const humanPicks: Record<string, Choices> = Object.create(null);
  for (const name of roster) humanPicks[name] = {}; // present: listed, even with 0 points
  if (!isSpotUnknown) humanPicks[me ?? VISITOR] = choices;
  return computeStandings({
    cycleIndex: cycle, seq, events: SEED_EVENTS, predictions: PREDICTIONS, humanPicks, pointsPerHit: WIN_POINTS,
  });
}

/** The rows of the server once a player has answered; until then, the same fold on this page. */
export function boardOf(room: Board): Standing[] {
  const { scores: { rows }, me, isSpotUnknown } = room;
  // Until the server tells, my row only comes from it: one added here, with 0 points, could be wrong.
  const roster = isSpotUnknown ? room.roster.filter((name) => name !== me) : room.roster;
  const board = { ...room, roster };
  if (!rows) return computeLocally(board);
  if (rows.filter((row) => !row.isBot).length >= MAX_HUMAN_ROWS) return rows; // cut: a row added here would get a wrong rank
  // The server does not know the picks of a visitor.
  const mine = me === null ? computeLocally(board).filter((row) => !row.isBot && row.name === VISITOR) : [];
  return withPresent([...rows, ...mine], roster);
}

export const isMine = (row: Standing, me: string | null) => !row.isBot && row.name === (me ?? VISITOR);

/**
 * My rank, or null until the standings on screen count the result of `prediction`. `isShared`: someone else,
 * a player or a CPU, has the same one. `isWaiting`: the server has not given my spot back yet.
 */
export function myRankSince(prediction: MatchPrediction, rows: Standing[], { seq, scores, me }: Board, isWaiting: boolean) {
  const mine = rows.find((row) => isMine(row, me));
  if (!mine || isWaiting || Math.min(seq, scores.countsTo) < prediction.resolveAtSequence) return null;
  return { rank: mine.rank, isShared: rows.some((row) => row !== mine && row.rank === mine.rank) };
}

function botChoiceOf(bot: Bot, { id, options, lockAtSequence, resolveOn }: MatchPrediction, cycle: number) {
  const { pointsByPlayer, scoreByTeam } = deriveState(SEED_EVENTS, lockAtSequence);
  return botPick(cycle, id, bot, options, resolveOn === "player" ? pointsByPlayer : scoreByTeam);
}
const botOf = (row: Standing) => (row.isBot ? BOTS.find((bot) => bot.id === row.id) : undefined);

/** The pick that the points of a row count, null if there is none. undefined: not counted yet, or not known. */
function countedPickOf(row: Standing, isReceived: boolean, prediction: MatchPrediction, board: Board): string | null | undefined {
  const { cycle, seq, scores, me, choices, arePicksUnknown } = board;
  const { id, resolveAtSequence } = prediction;
  const bot = botOf(row);
  if (isReceived) {
    if (scores.countsTo < resolveAtSequence) return undefined;
    return bot ? botChoiceOf(bot, prediction, cycle) : scores.choices.get(row.name)?.[id] ?? null;
  }
  // The rows of this page.
  if (seq < resolveAtSequence) return undefined;
  if (bot) return botChoiceOf(bot, prediction, cycle);
  if (isMine(row, me)) {
    const pick = choices[id];
    if (!pick) return arePicksUnknown ? undefined : null;
    return me !== null && scores.rows ? undefined : pick; // added to the rows of the server, with 0 points for now
  }
  const hasAnswered = scores.answered.get(id)?.has(row.name);
  return scores.countsTo < resolveAtSequence || hasAnswered ? undefined : null;
}

const WINNERS = new Map(PREDICTIONS.map((prediction) => [prediction.id, winnersOf(prediction)]));
const LABELS = { correct: "a11y.row.correct", missed: "a11y.row.missed", none: "a11y.row.none" } as const satisfies Record<string, TextId>;

/** `label`: null when there is nothing to say yet. */
export type RowMark = { prediction: MatchPrediction; outcome: Outcome; label: TextId | null };

/**
 * How the picks of a row went, in the order of the match. A result shows together with the points that
 * it gives: a row always has 10 points for each correct mark.
 */
export function marksOf(row: Standing, board: Board): RowMark[] {
  const isReceived = board.scores.rows?.some((r) => r.id === row.id && r.isBot === row.isBot) ?? false;
  return PREDICTIONS.map((prediction) => {
    const pick = countedPickOf(row, isReceived, prediction, board);
    if (pick === undefined) {
      return { prediction, outcome: "unknown", label: board.seq < prediction.resolveAtSequence ? "a11y.row.toCome" : null };
    }
    const outcome = outcomeOf(pick, WINNERS.get(prediction.id) ?? [], false);
    return { prediction, outcome, label: outcome === "unknown" ? null : LABELS[outcome] };
  });
}

export const PICKED = "picked"; // not a choice: they have answered, that is all we know

/**
 * The pick to show next to a row: a choice, PICKED, or null. Mine is always visible. For the
 * others, until picks close, only the fact that they have answered.
 */
export function chipOf(row: Standing, prediction: MatchPrediction, { cycle, seq, scores, me, choices }: Board): string | null {
  const { id, lockAtSequence } = prediction;
  const isRevealed = seq >= lockAtSequence;
  if (isMine(row, me)) return choices[id] ?? null;
  if (!row.isBot) {
    return (isRevealed ? scores.choices.get(row.name)?.[id] : null) ?? (scores.answered.get(id)?.has(row.name) ? PICKED : null);
  }
  const bot = botOf(row);
  return isRevealed && bot ? botChoiceOf(bot, prediction, cycle) : null;
}
