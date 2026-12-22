// predictions-demo.ts — the game: prediction on a key moment → resolution → leaderboard.
// The correct answer is NEVER stored: it is DERIVED from the state of the match at
// resolution time, just like the score.
import { SEED_EVENTS } from "../src/events";
import { blankState, applyEvent } from "../src/engine";
import { resolve, type Prediction, type UserPick } from "../src/predictions";
import type { GameEvent } from "../src/events";

const script: GameEvent[] = [...SEED_EVENTS].sort((a, b) => a.sequence - b.sequence);

// Reference data: the only place where names are attached to ids.
const TEAM: Record<string, string> = { team_fra: "France", team_aus: "Australia" };
const PLAYER: Record<string, string> = {
  player_batum: "Nicolas Batum",
  player_mills: "Patty Mills",
  player_fournier: "Evan Fournier",
  player_gobert: "Rudy Gobert",
  player_ingles: "Joe Ingles",
  player_baynes: "Aron Baynes",
};
const label = (id: string) => TEAM[id] ?? PLAYER[id] ?? id;
const POINTS_CORRECT = 10;

const predictions: Prediction[] = [
  {
    id: "pred_q1_leader",
    question: "Who leads at the end of the first quarter?",
    options: ["team_fra", "team_aus"],
    resolveAtSequence: 16,
    resolveOn: "team",
  },
  {
    id: "pred_q1_points_leader",
    question: "Which player has the most points at the end of the first quarter?",
    options: ["player_batum", "player_mills", "player_fournier", "player_gobert", "player_ingles"],
    resolveAtSequence: 16,
    resolveOn: "player",
  },
];

const userPicks: UserPick[] = [
  { userId: "Alice",  predictionId: "pred_q1_leader", choice: "team_fra" },
  { userId: "Bob",    predictionId: "pred_q1_leader", choice: "team_aus" },
  { userId: "Chloé",  predictionId: "pred_q1_leader", choice: "team_fra" },
  { userId: "CPU 🤖", predictionId: "pred_q1_leader", choice: "team_aus" },
  { userId: "Alice",  predictionId: "pred_q1_points_leader", choice: "player_batum" },
  { userId: "Bob",    predictionId: "pred_q1_points_leader", choice: "player_mills" },
  { userId: "Chloé",  predictionId: "pred_q1_points_leader", choice: "player_ingles" },
  { userId: "CPU 🤖", predictionId: "pred_q1_points_leader", choice: "player_gobert" },
];

const serverState = blankState("fra_aus_2019");
const leaderboard: Record<string, number> = {};
for (const p of userPicks) leaderboard[p.userId] ??= 0;

for (const e of script) {
  applyEvent(serverState, e);

  for (const pred of predictions.filter((p) => p.resolveAtSequence === e.sequence)) {
    const winners = resolve(pred, serverState);
    console.log(`\nResolution — "${pred.question}"`);
    const tally = pred.resolveOn === "player" ? serverState.pointsByPlayer : serverState.scoreByTeam;
    console.log("  tally: " + pred.options.map((o) => `${label(o)} ${tally[o] ?? 0}`).join(", "));
    console.log(`  correct answer (derived): ${winners.map(label).join(", ")}`);

    for (const userPick of userPicks.filter((p) => p.predictionId === pred.id)) {
      const correct = winners.includes(userPick.choice);
      if (correct) leaderboard[userPick.userId] += POINTS_CORRECT;
      console.log(`    ${userPick.userId.padEnd(8)} picked ${label(userPick.choice).padEnd(14)} ${correct ? `✅ +${POINTS_CORRECT}` : "❌ +0"}`);
    }
  }
}

console.log("\n--- Leaderboard ---");
Object.entries(leaderboard)
  .sort((a, b) => b[1] - a[1])
  .forEach(([user, pts], i) => console.log(`  ${i + 1}. ${user.padEnd(8)} ${pts} pts`));