// engine.ts — folds the event stream into a match state.
import type { GameEvent, EventType, MatchState } from "./events";

// Any type missing from this table is worth 0 points.
const POINTS: Partial<Record<EventType, number>> = {
  shot_2pts: 2,
  shot_3pts: 3,
  free_throw: 1,
};

// Blank state, the starting point of every fold.
export function blankState(matchId: string): MatchState {
  return {
    matchId,
    scoreByTeam: {},
    pointsByPlayer: {},
    period: 0,
    gameClock: "00:00",
    status: "scheduled",
    lastSequence: 0,
  };
}

/**
 * Applies ONE event to a state, in place.
 * deriveState calls it in a loop; a caller that already holds a state can apply
 * each new event to it instead.
 */
export function applyEvent(state: MatchState, e: GameEvent): void {
  state.period = e.period;
  state.gameClock = e.gameClock;
  state.lastSequence = e.sequence;

  if (e.type === "game_start") state.status = "playing";
  if (e.type === "game_end") state.status = "finished";

  const pts = POINTS[e.type] ?? 0;
  if (pts > 0 && e.teamId) {
    state.scoreByTeam[e.teamId] = (state.scoreByTeam[e.teamId] ?? 0) + pts;
    if (e.playerId) {
      state.pointsByPlayer[e.playerId] = (state.pointsByPlayer[e.playerId] ?? 0) + pts;
    }
  }
}

/**
 * Snapshot: folds the stream from a blank state, up to and including uptoSequence.
 * The events may be given in any order.
 */
export function deriveState(
  events: GameEvent[],
  uptoSequence: number = Infinity,
): MatchState {
  const ordered = [...events].sort((a, b) => a.sequence - b.sequence);
  const state = blankState(ordered[0]?.matchId ?? "");
  for (const e of ordered) {
    if (e.sequence > uptoSequence) break;
    applyEvent(state, e);
  }
  return state;
}