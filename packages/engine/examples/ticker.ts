// ticker.ts — replays the match in the terminal, in a loop.
// A timer moves the match forward by one sequence and applies ONLY the new event.
// This is a demo of applyEvent: once synchronised, the application derives the current
// sequence from the shared clock instead.
import { SEED_EVENTS } from "../src/events";
import { applyEvent, blankState } from "../src/engine";
import type { GameEvent, MatchState } from "../src/events";

// The fixed script of the match, in order.
const script: GameEvent[] = [...SEED_EVENTS].sort((a, b) => a.sequence - b.sequence);
const lastSequence = script[script.length - 1].sequence;

// Where the loop stands.
interface LoopCursor {
  matchId: string;
  currentSequence: number;
  cycleId: number;
  status: "playing" | "paused";
}
const cursor: LoopCursor = {
  matchId: "fra_aus_2019",
  currentSequence: 0,
  cycleId: 1,
  status: "playing",
};

// The current state, updated INCREMENTALLY (one event at a time).
let serverState: MatchState = blankState(cursor.matchId);

// Demo timings, not those of the application.
const TICK_MS = 1000;
const PAUSE_MS = 3000;

// The two teams, IN DISPLAY ORDER (France first), whatever the order of the baskets.
// Both are always shown, with 0 for a team that has not scored yet.
const MATCH_TEAMS = [
  { id: "team_fra", label: "FRA" },
  { id: "team_aus", label: "AUS" },
];

const score = (s: MatchState) =>
  MATCH_TEAMS.map((t) => `${t.label} ${s.scoreByTeam[t.id] ?? 0}`).join(" - ");

function tick(): void {
  cursor.currentSequence += 1;
  const e = script.find((ev) => ev.sequence === cursor.currentSequence)!;

  // apply ONLY the new event, without folding the stream again
  applyEvent(serverState, e);

  console.log(
    `[loop ${cursor.cycleId}] seq ${String(e.sequence).padStart(2)}  ${e.type.padEnd(12)}  ` +
    `${score(serverState).padEnd(16)}  ${e.descriptionEn ?? ""}`,
  );

  // end of the match → pause, then a new loop
  if (cursor.currentSequence >= lastSequence) {
    console.log(`--- end of the match (loop ${cursor.cycleId}) — ${PAUSE_MS / 1000}s pause ---\n`);
    cursor.status = "paused";
    setTimeout(startNewCycle, PAUSE_MS);
    return;
  }
  setTimeout(tick, TICK_MS);
}

function startNewCycle(): void {
  cursor.currentSequence = 0;
  cursor.cycleId += 1;
  serverState = blankState(cursor.matchId);
  cursor.status = "playing";
  setTimeout(tick, TICK_MS);
}

console.log(`Rally — the match plays in a loop (Ctrl+C to stop)\n`);
setTimeout(tick, TICK_MS);