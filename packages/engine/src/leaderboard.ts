// leaderboard.ts — the shared leaderboard, DERIVED. Inputs: the loop, the human picks
// (relayed by the WebSocket) and the fixed event stream. The bots' picks and the correct
// answers are derived. Same inputs → same leaderboard on EVERY client.
import type { GameEvent, MatchState } from "./events";
import { deriveState } from "./engine";
import { resolve } from "./predictions";
import { BOTS, botPick } from "./bots";

// The minimum the leaderboard needs (match.ts adds the opening sequence).
export interface ScorablePrediction {
  id: string;
  options: string[];
  lockAtSequence: number;
  resolveAtSequence: number;
  resolveOn: "team" | "player";
}

export interface Standing { rank: number; id: string; name: string; isBot: boolean; points: number; }

const tallyOf = (s: MatchState, on: "team" | "player") =>
  on === "player" ? s.pointsByPlayer : s.scoreByTeam;

// Sorts and ranks the rows in place. The rows must belong to the caller.
function rankRows(rows: Standing[]): Standing[] {
  // Sort by points, descending, then by nickname in code units (locale-independent).
  rows.sort((a, b) => b.points - a.points || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  // Standard competition ranking (1224): ties share a rank, the next ranks are skipped.
  rows.forEach((row, i) => {
    row.rank = i > 0 && row.points === rows[i - 1].points ? rows[i - 1].rank : i + 1;
  });

  return rows;
}

/**
 * Leaderboard of loop `cycleIndex` at sequence `seq`.
 * - Only resolved predictions count (seq >= resolveAtSequence).
 * - Humans: pick read from `humanPicks`. Bots: pick DERIVED (botPick).
 * - Correct answer: `resolve` on the snapshot at resolution time (never stored).
 * - Ties: same rank (standard competition ranking, 1224). Tied rows are ordered by nickname,
 *   compared by CODE UNITS (not localeCompare) → deterministic, identical everywhere.
 */
export function computeStandings(opts: {
  cycleIndex: number;
  seq: number;
  events: GameEvent[];
  predictions: ScorablePrediction[];
  humanPicks: Record<string, Record<string, string>>; // nickname → { predictionId → choice }
  pointsPerHit?: number;
}): Standing[] {
  const { cycleIndex, seq, events, predictions, humanPicks, pointsPerHit = 10 } = opts;

  const humans = Object.keys(humanPicks);
  const points: Record<string, number> = {};
  for (const h of humans) points[h] = 0;
  for (const b of BOTS) points[b.id] = 0;

  for (const p of predictions) {
    if (seq < p.resolveAtSequence) continue; // not resolved yet → no points
    // resolve() returns an array: every tied option wins.
    const winners = resolve(p, deriveState(events, p.resolveAtSequence));
    const tallyAtLock = tallyOf(deriveState(events, p.lockAtSequence), p.resolveOn);

    for (const h of humans) {
      const pick = humanPicks[h]?.[p.id];
      if (pick != null && winners.includes(pick)) points[h] += pointsPerHit;
    }
    for (const b of BOTS) {
      if (winners.includes(botPick(cycleIndex, p.id, b, p.options, tallyAtLock))) points[b.id] += pointsPerHit;
    }
  }

  return rankRows([
    ...humans.map((h) => ({ rank: 0, id: h, name: h, isBot: false, points: points[h] })),
    ...BOTS.map((b) => ({ rank: 0, id: b.id, name: b.name, isBot: true, points: points[b.id] })),
  ]);
}

/**
 * Adds the players of `roster` who have no row yet, with 0 points, and ranks everyone again.
 * Only human rows count as present: a bot never stands for a player. `rows` is left untouched.
 */
export function withPresent(rows: Standing[], roster: string[]): Standing[] {
  const ranked = new Set(rows.filter((r) => !r.isBot).map((r) => r.name));
  const missing = [...new Set(roster)].filter((name) => !ranked.has(name));
  // Humans first, as in computeStandings: the sort keeps that order between identical names.
  return rankRows([
    ...missing.map((name) => ({ rank: 0, id: name, name, isBot: false, points: 0 })),
    ...rows.map((r) => ({ ...r })),
  ]);
}
