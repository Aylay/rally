// outcome.ts — how a pick went. One rule, for the sentences of the panel and for the marks.
import { SEED_EVENTS, deriveState, resolve, type MatchPrediction, type PredictionId } from "@rally/engine";
import { labelOf } from "./teams";
import { text, type TextId } from "./texts";

/** "unknown": the server has not given my picks back yet. */
export type Outcome = "correct" | "missed" | "none" | "unknown";

/** The right answers. To read only once the prediction is resolved. */
export const winnersOf = (prediction: MatchPrediction) =>
  resolve(prediction, deriveState(SEED_EVENTS, prediction.resolveAtSequence));

/** `isWaiting`: my picks are on their way. One that is already on screen is known. */
export const outcomeOf = (pick: string | null, winners: string[], isWaiting: boolean): Outcome =>
  !pick ? (isWaiting ? "unknown" : "none") : winners.includes(pick) ? "correct" : "missed";

/** The right answers, as they are written in a sentence. */
export const answerOf = (winners: string[]) => winners.map(labelOf).join(", ");

const SHORTS: Record<PredictionId, TextId> = {
  pred_q1_leader: "prediction.q1.short",
  pred_h1_topscorer: "prediction.h1.short",
  pred_bronze: "prediction.bronze.short",
};
export const shortOf = (prediction: MatchPrediction) => text(SHORTS[prediction.id]);
