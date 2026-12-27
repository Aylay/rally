// predictions.ts — how a prediction resolves.
import type { MatchState } from "./events";

export interface Prediction {
  id: string;
  question: string;
  options: string[];               // possible answers (teamId OR playerId)
  resolveAtSequence: number;       // the sequence at which the answer is known
  resolveOn: "team" | "player";    // which tally decides
}

export interface UserPick {
  userId: string;
  predictionId: string;
  choice: string;
}

// The tally that decides a prediction: points by player or score by team.
export const tallyOf = (state: MatchState, on: Prediction["resolveOn"]): Record<string, number> =>
  on === "player" ? state.pointsByPlayer : state.scoreByTeam;

/**
 * Returns the winning options, DERIVED from the state at resolution time.
 * resolveOn selects the tally: score by team OR points by player.
 * Only the declared options are compared (0 by default), never the keys of the tally.
 */
export function resolve(prediction: Pick<Prediction, "options" | "resolveOn">, state: MatchState): string[] {
  const tally = prediction.resolveOn === "player" ? state.pointsByPlayer : state.scoreByTeam;
  const scored = prediction.options.map((o) => ({ option: o, value: tally[o] ?? 0 }));
  const max = Math.max(...scored.map((s) => s.value));
  // Tie: every option at `max` wins.
  return scored.filter((s) => s.value === max).map((s) => s.option);
}
// A pick wins if its choice is among the winning options.
export const isWinningChoice = (p: Pick<Prediction, "options" | "resolveOn">, s: MatchState, choice: string) =>
  resolve(p, s).includes(choice);