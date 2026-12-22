// The three predictions of the match, copied from the web app until they move into the engine.
import type { Prediction, ScorablePrediction } from "../src/index";

export type MatchPrediction = Prediction & ScorablePrediction & { openAtSequence: number };

export const Q1_LEADER: MatchPrediction = {
  id: "pred_q1_leader",
  question: "Who leads at the end of Q1?",
  options: ["team_fra", "team_aus"],
  openAtSequence: 3,
  lockAtSequence: 11,
  resolveAtSequence: 16,
  resolveOn: "team",
};

export const H1_TOP_SCORER: MatchPrediction = {
  id: "pred_h1_topscorer",
  question: "Top scorer in the first half?",
  options: ["player_ingles", "player_fournier", "player_mills"],
  openAtSequence: 17,
  lockAtSequence: 24,
  resolveAtSequence: 31,
  resolveOn: "player",
};

export const BRONZE: MatchPrediction = {
  id: "pred_bronze",
  question: "Who wins the bronze medal?",
  options: ["team_fra", "team_aus"],
  openAtSequence: 32,
  lockAtSequence: 60,
  resolveAtSequence: 72,
  resolveOn: "team",
};

export const PREDICTIONS: MatchPrediction[] = [Q1_LEADER, H1_TOP_SCORER, BRONZE];

export const CORRECT_ANSWERS: Record<string, string> = {
  pred_q1_leader: "team_aus",
  pred_h1_topscorer: "player_ingles",
  pred_bronze: "team_fra",
};
