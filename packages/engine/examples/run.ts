// run.ts — runs the engine and prints the derived state.
import { SEED_EVENTS } from "../src/events";
import { deriveState } from "../src/engine";
import type { MatchState } from "../src/events";

const TEAM_NAMES: Record<string, string> = {
  team_fra: "France",
  team_aus: "Australia",
};

function showState(label: string, s: MatchState): void {
  console.log(`\n=== ${label} ===`);
  console.log(`status         : ${s.status}`);
  console.log(`quarter        : Q${s.period}  (clock ${s.gameClock})`);
  console.log(`sequence       : ${s.lastSequence}`);
  const score = Object.entries(s.scoreByTeam)
    .map(([id, pts]) => `${TEAM_NAMES[id] ?? id} ${pts}`)
    .join("  —  ");
  console.log(`score (derived): ${score || "0 — 0"}`);
  console.log(`points/player  : ${JSON.stringify(s.pointsByPlayer)}`);
}

// 1) Full state: fold the whole stream.
showState("Snapshot — the whole stream folded", deriveState(SEED_EVENTS));

// 2) The state at any point: what a visitor arriving at sequence 5 would see,
// before the Mills basket at sequence 7.
showState("Snapshot — a visitor arrives at sequence 5", deriveState(SEED_EVENTS, 5));
