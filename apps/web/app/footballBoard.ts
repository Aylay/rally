// footballBoard.ts — the rows of the leaderboard of a football match: those received, and the players who have just joined.
import { rankRows } from "@rally/engine";
import type { MatchRow } from "./liveAnswers";

/** `rows`: as received, null when there are none yet. `names`: players seen joining. Null: nothing to show. */
export function boardOf(rows: MatchRow[] | null, names: readonly string[]): MatchRow[] | null {
  const ranked = new Set(rows?.filter((row) => !row.isBot).map((row) => row.name));
  const missing = names.filter((name) => !ranked.has(name));
  if (missing.length === 0) return rows;
  const total = rows?.[0]?.total ?? 0;
  // Players first, as in the engine: the sort keeps that order between identical names.
  return rankRows([
    ...missing.map((name) => ({ rank: 0, id: name, name, isBot: false, points: 0, correct: 0, total })),
    ...(rows ?? []).map((row) => ({ ...row, id: row.name })),
  ]);
}
