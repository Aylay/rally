// outcome.ts — how a pick went. One rule, for the sentence of the panel and for the marks.
import { SEED_EVENTS, deriveState, resolve, type MatchPrediction } from "@rally/engine";

export type Outcome = "correct" | "missed" | "none";

/** The right answers. To read only once the prediction is resolved. */
export const winnersOf = (prediction: MatchPrediction) =>
  resolve(prediction, deriveState(SEED_EVENTS, prediction.resolveAtSequence));

export const outcomeOf = (pick: string | null, winners: string[]): Outcome =>
  !pick ? "none" : winners.includes(pick) ? "correct" : "missed";
