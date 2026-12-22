// client-demo.ts — shows that a client arriving MID-MATCH ends up in EXACTLY the same state
// as a client connected from the start.
//   - on connection: it receives the SNAPSHOT (deriveState), once;
//   - afterwards:    it applies each event as it comes (applyEvent).
// Server and clients are simulated in memory. The real application goes further: each client
// derives the state from the shared clock, and the server sends no match event.
import { SEED_EVENTS } from "../src/events";
import { blankState, deriveState, applyEvent } from "../src/engine";
import type { GameEvent, MatchState } from "../src/events";

const script: GameEvent[] = [...SEED_EVENTS].sort((a, b) => a.sequence - b.sequence);

const MATCH_TEAMS = [
  { id: "team_fra", label: "FRA" },
  { id: "team_aus", label: "AUS" },
];
const score = (s: MatchState) =>
  MATCH_TEAMS.map((t) => `${t.label} ${s.scoreByTeam[t.id] ?? 0}`).join(" - ");

// --- SIMULATED SERVER ---
const serverState = blankState("fra_aus_2019");

interface Client { name: string; state: MatchState; }
const clients: Client[] = [];

// On connection: compute the snapshot and hand it over, once.
function connect(name: string, currentSequence: number): Client {
  const snapshot = deriveState(script, currentSequence);
  const c: Client = { name, state: snapshot };
  clients.push(c); // from now on, it receives every event
  console.log(`  >> ${name} connects (seq ${currentSequence}) — snapshot received: ${score(snapshot)}`);
  return c;
}

// On each event: push it to every connected client.
function broadcast(e: GameEvent): void {
  for (const c of clients) applyEvent(c.state, e);
}

// --- SIMULATION ---
console.log("Alice is there from the tip-off:");
const alice = connect("Alice", 0); // empty snapshot: nothing has happened yet

let bob: Client | undefined;
let chloe: Client | undefined;
for (const e of script) {
  applyEvent(serverState, e);
  broadcast(e);

  console.log(`[seq ${String(e.sequence).padStart(2)}] ${e.type.padEnd(12)} server: ${score(serverState)}`);

  if (e.sequence === 5) {
    console.log("Bob arrives mid-match:");
    bob = connect("Bob", 5); // did not receive events 1-5, but the snapshot contains them
  }

  if (e.sequence === 8) {
    console.log("Chloé arrives mid-match:");
    chloe = connect("Chloé", 8); // snapshot up to 8, then each event from 9
  }
}

// --- PROOF ---
console.log("\n--- Final state ---");
console.log(`Server  : ${score(serverState)}`);
console.log(`Alice   : ${score(alice.state)}   (connected at seq 0, received every event)`);
console.log(`Bob     : ${score(bob!.state)}   (connected at seq 5, snapshot + events)`);
console.log(`Chloé   : ${score(chloe!.state)}   (connected at seq 8, snapshot + events)`);
const sameState =
  JSON.stringify(alice.state) === JSON.stringify(bob!.state) &&
  JSON.stringify(alice.state) === JSON.stringify(chloe!.state);
console.log(`\nDo Alice, Bob and Chloé have exactly the same state? -> ${sameState}`);