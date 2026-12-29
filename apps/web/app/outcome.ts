// outcome.ts — how a pick went. One rule, for the sentences of the panel and for the marks.
import type { MatchPrediction, PredictionId } from "@rally/engine";
import { labelOf } from "./teams";
import { text, type TextId } from "./texts";

/** "unknown": the page does not know whether there is a pick, or what the result is. */
export type Outcome = "correct" | "missed" | "none" | "unknown";

/** `winners`: null while the result is missing. `isUnknown`: a pick that is missing here may exist. One that is already on screen is known. */
export const outcomeOf = (pick: string | null, winners: string[] | null, isUnknown: boolean): Outcome =>
  !winners ? "unknown" : !pick ? (isUnknown ? "unknown" : "none") : winners.includes(pick) ? "correct" : "missed";

/** The right answers, as they are written in a sentence. */
export const answerOf = (winners: string[]) => winners.map(labelOf).join(", ");

const SHORTS: Record<PredictionId, TextId> = {
  pred_q1_leader: "prediction.q1.short",
  pred_h1_topscorer: "prediction.h1.short",
  pred_bronze: "prediction.bronze.short",
};
export const shortOf = (prediction: MatchPrediction) => text(SHORTS[prediction.id]);
