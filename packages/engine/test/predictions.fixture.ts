// The predictions of the match, by name, and their correct answers written by hand.
import { PREDICTIONS } from "../src/index";

export { PREDICTIONS };
export type { MatchPrediction } from "../src/index";

export const [Q1_LEADER, H1_TOP_SCORER, BRONZE] = PREDICTIONS;

export const CORRECT_ANSWERS: Record<string, string> = {
  pred_q1_leader: "team_aus",
  pred_h1_topscorer: "player_ingles",
  pred_bronze: "team_fra",
};
