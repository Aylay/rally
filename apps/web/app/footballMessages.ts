// footballMessages.ts — reads the messages of the room of a football match.
import type { FootballState, Play } from "@rally/engine";
import { addsUp, isCount, isObject, isPlay, isRow, isStartedOrNot, isText, isTime, type MatchRow } from "./liveAnswers";
import type { NameRefusal } from "./messages";
import type { FootballPickRefusal } from "./pickText";

/** Where a match is. `state` comes without its plays. */
export type Played = { state: Omit<FootballState, "plays">; closed: object };

export type FootballRoomMessage =
  | { type: "match"; rev: number; plays: Play[]; sourceAt: number | null; heardAt: number | null; players: number; serverNow: number } & Played
  | { type: "live"; from: number; rev: number; changed: { n: number; play: Play | null }[] } & Played
  | { type: "standings"; rev: number; rows: MatchRow[] }
  | { type: "joined"; name: string; picks: Record<string, string> }
  | { type: "player_joined"; name: string; players: number }
  | { type: "name_taken" }
  | { type: "name_invalid"; reason: NameRefusal }
  | { type: "match_full" }
  | { type: "pick_ok"; questionId: string; choice: string }
  | { type: "pick_rejected"; questionId: string; reason: FootballPickRefusal; kept: string | null };

const NAME_REFUSALS: readonly unknown[] = ["length", "charset", "reserved"] satisfies NameRefusal[];
const PICK_REFUSALS: readonly unknown[] = [
  "not_joined", "unknown_question", "unknown_choice", "not_open", "locked", "on_hold", "rate_limited",
] satisfies FootballPickRefusal[];

const isTimeOrNull = (value: unknown) => value === null || isTime(value);
const isChange = (value: unknown) => isObject(value) && isCount(value.n) && (value.play === null || isPlay(value.play));

function isReadable(message: Record<string, unknown>): boolean {
  const { type, rev, state, closed, plays, name, reason, kept } = message;
  switch (type) {
    case "match": return isCount(rev) && isStartedOrNot(state) && isObject(closed) && Array.isArray(plays) && plays.every(isPlay) && addsUp(state, plays)
      && isTimeOrNull(message.sourceAt) && isTimeOrNull(message.heardAt) && isCount(message.players) && isTime(message.serverNow);
    case "live": return isCount(message.from) && isCount(rev) && isStartedOrNot(state) && isObject(closed)
      && Array.isArray(message.changed) && message.changed.every(isChange);
    case "standings": return isCount(rev) && Array.isArray(message.rows) && message.rows.every(isRow);
    case "joined": return isText(name) && isObject(message.picks) && Object.values(message.picks).every(isText);
    case "player_joined": return isText(name) && isCount(message.players);
    case "name_taken": case "match_full": return true;
    case "name_invalid": return NAME_REFUSALS.includes(reason);
    case "pick_ok": return isText(message.questionId) && isText(message.choice);
    case "pick_rejected": return isText(message.questionId) && PICK_REFUSALS.includes(reason) && (kept === null || isText(kept));
    default: return false;
  }
}

/** The message, or null if it is unreadable, of an unknown type, or incomplete. */
export function parseRoomMessage(data: unknown): FootballRoomMessage | null {
  let message: unknown;
  try { message = JSON.parse(String(data)); } catch { return null; }
  return isObject(message) && isReadable(message) ? message as FootballRoomMessage : null;
}
