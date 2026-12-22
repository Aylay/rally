// match.ts — the predictions of the match and their windows.
import type { ScorablePrediction } from "./leaderboard";

export type PredictionId = "pred_q1_leader" | "pred_h1_topscorer" | "pred_bronze";

export interface MatchPrediction extends ScorablePrediction {
  id: PredictionId;
  openAtSequence: number;
}

// In match order. The windows do not overlap: one prediction at a time.
export const PREDICTIONS: MatchPrediction[] = [
  { id: "pred_q1_leader", options: ["team_fra", "team_aus"],
    openAtSequence: 3, lockAtSequence: 11, resolveAtSequence: 16, resolveOn: "team" },
  { id: "pred_h1_topscorer", options: ["player_ingles", "player_fournier", "player_mills"],
    openAtSequence: 17, lockAtSequence: 24, resolveAtSequence: 31, resolveOn: "player" },
  { id: "pred_bronze", options: ["team_fra", "team_aus"],
    openAtSequence: 32, lockAtSequence: 60, resolveAtSequence: 72, resolveOn: "team" },
];

export type Phase = "hidden" | "open" | "locked" | "resolved";

/** Phase of a prediction at `seq`. Each phase starts exactly on its sequence. */
export const lifecycle = (p: MatchPrediction, seq: number): Phase =>
  seq < p.openAtSequence ? "hidden" : seq < p.lockAtSequence ? "open" : seq < p.resolveAtSequence ? "locked" : "resolved";
