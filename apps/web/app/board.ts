// board.ts — the rows of the leaderboard, and the pick shown on each of them. Derived, never stored.
import {
  BOTS, PREDICTIONS, SEED_EVENTS, botPick, computeStandings, deriveState, withPresent,
  type MatchPrediction, type Standing,
} from "@rally/engine";
import type { Scores } from "./scores";

export const WIN_POINTS = 10;
const VISITOR = "You"; // the key of my row, not its text. A reserved nickname: no player has it
const MAX_HUMAN_ROWS = 100; // the server cuts the table there

type Choices = Record<string, string>;
type Board = { cycle: number; seq: number; scores: Scores; roster: string[]; me: string | null; choices: Choices };

function computeLocally({ cycle, seq, roster, me, choices }: Board): Standing[] {
  // Without prototype: any nickname is a valid key, "constructor" included.
  const humanPicks: Record<string, Choices> = Object.create(null);
  for (const name of roster) humanPicks[name] = {}; // present: listed, even with 0 points
  humanPicks[me ?? VISITOR] = choices;
  return computeStandings({
    cycleIndex: cycle, seq, events: SEED_EVENTS, predictions: PREDICTIONS, humanPicks, pointsPerHit: WIN_POINTS,
  });
}

/** The rows of the server once a player has answered; until then, the same fold on this page. */
export function boardOf(board: Board): Standing[] {
  const { scores: { rows }, roster, me } = board;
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

export const PICKED = "picked"; // not a choice: they have answered, that is all we know

/**
 * The pick to show next to a row: a choice, PICKED, or null. Mine is always visible. For the
 * others, until picks close, only the fact that they have answered.
 */
export function chipOf(row: Standing, prediction: MatchPrediction, { cycle, seq, scores, me, choices }: Board): string | null {
  const { id, options, lockAtSequence, resolveOn } = prediction;
  const isRevealed = seq >= lockAtSequence;
  if (isMine(row, me)) return choices[id] ?? null;
  if (!row.isBot) {
    return (isRevealed ? scores.choices.get(row.name)?.[id] : null) ?? (scores.answered.get(id)?.has(row.name) ? PICKED : null);
  }
  const bot = BOTS.find((b) => b.id === row.id);
  if (!isRevealed || !bot) return null;
  const { pointsByPlayer, scoreByTeam } = deriveState(SEED_EVENTS, lockAtSequence);
  return botPick(cycle, id, bot, options, resolveOn === "player" ? pointsByPlayer : scoreByTeam);
}
