// leaderboard-demo.ts — shows that the shared leaderboard is deterministic, ties included.
// Two "clients" with the same relayed picks → same leaderboard; ties share a rank;
// the bots' picks vary from one loop to the next.
import { computeStandings } from "../src/leaderboard";
import { SEED_EVENTS } from "../src/events";
import { PREDICTIONS } from "../src/match";

// What the WebSocket relays to EVERY client.
const humanPicks: Record<string, Record<string, string>> = {
  lucas: { pred_q1_leader: "team_aus", pred_h1_topscorer: "player_ingles", pred_bronze: "team_fra" }, // 3/3
  marie: { pred_q1_leader: "team_aus", pred_h1_topscorer: "player_mills",  pred_bronze: "team_fra" }, // 2/3, tied with a bot
};

const last = SEED_EVENTS[SEED_EVENTS.length - 1].sequence;
const run = (cycleIndex: number, seq: number) =>
  computeStandings({ cycleIndex, seq, events: SEED_EVENTS, predictions: PREDICTIONS, humanPicks });

const A = run(1, last);
const B = run(1, last); // another client, same inputs

console.log("=== Leaderboard — end of loop 1 ===");
A.forEach((s) => console.log(`  ${s.rank}. ${s.name.padEnd(8)} ${String(s.points).padStart(3)} pts${s.isBot ? "  🤖" : ""}`));
console.log(`\nDeterministic (A === B): ${JSON.stringify(A) === JSON.stringify(B) ? "✅ IDENTICAL" : "❌ DIFFERENT"}`);

const bots1 = run(1, last).filter((s) => s.isBot).map((s) => s.name + s.points).join();
const bots2 = run(2, last).filter((s) => s.isBot).map((s) => s.name + s.points).join();
console.log(`Variety between loops: ${bots1 !== bots2 ? "✅ the bots change" : "— identical"}`);