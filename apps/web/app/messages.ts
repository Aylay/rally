// messages.ts — reads the messages of the server.
import { SEED_EVENTS, type FeedMessage, type NicknameCheck, type Standing } from "@rally/engine";
import { teamOf } from "./teams";

export type NameRefusal = Extract<NicknameCheck, { ok: false }>["reason"];
export type PickRefusal =
  | "not_joined" | "wrong_cycle" | "unknown_prediction" | "unknown_choice" | "not_open" | "locked" | "rate_limited";

/** "paused": nobody sends the feed for now, for lack of an active visitor. */
export type FeedStatus = "on" | "paused" | "off";
/** `receivedAt`: when the server first got it, on its clock. `count`: how many times. */
export type ReceivedMessage = FeedMessage & { receivedAt: number; count: number };

type Choices = Record<string, string>; // predictionId → choice

export type ServerMessage =
  | { type: "roster"; players: string[] }
  | { type: "joined"; name: string; cycleIndex: number; seq: number; picks: Choices }
  | { type: "name_taken" }
  | { type: "name_invalid"; reason: NameRefusal }
  | { type: "replaced" }
  | { type: "pick_ok"; predictionId: string; choice: string; cycleIndex: number }
  | { type: "pick_rejected"; predictionId: string; cycleIndex: number; reason: PickRefusal; kept: string | null }
  | { type: "picked"; name: string; predictionId: string; cycleIndex: number }
  | {
    type: "standings"; cycleIndex: number; seq: number; rows: Standing[];
    picks: Map<string, Choices>; // by nickname: a Map, because "constructor" is a valid one
    picked: { predictionId: string; names: string[] } | null;
  }
  | { type: "feed_status"; status: FeedStatus }
  | { type: "feed"; cycleIndex: number; isSnapshot: boolean; messages: ReceivedMessage[] };

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextList = (value: unknown) => Array.isArray(value) && value.every(isText);
const isObject = (value: unknown): value is object => typeof value === "object" && value !== null && !Array.isArray(value);
const isChoices = (value: unknown) => isObject(value) && Object.values(value).every(isText);
const isRow = (row: Partial<Standing> | null) =>
  isText(row?.id) && isText(row.name) && typeof row.isBot === "boolean" && Number.isInteger(row.rank) && Number.isFinite(row.points);

// ----- The feed -----

const LAST_SEQUENCE = SEED_EVENTS[SEED_EVENTS.length - 1].sequence, LAST_PERIOD = 4;
const SCORING_TYPES = ["shot_2pts", "shot_3pts", "free_throw"]; // these have a team and a player
const OTHER_TYPES = ["game_start", "period_start", "period_end", "game_end"];
const STATUSES = ["on", "paused", "off"];

const isWithin = (value: unknown, min: number, max: number) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;

function isFeedEvent(event: unknown): boolean {
  if (!isObject(event)) return false;
  const { sequence, type, period, gameClock, teamId, playerId, descriptionEn } = event as Record<string, unknown>;
  const isScoring = SCORING_TYPES.includes(String(type));
  return isWithin(sequence, 1, LAST_SEQUENCE) && isWithin(period, 1, LAST_PERIOD) && isText(gameClock) && isText(descriptionEn)
    && (isScoring ? isText(teamId) && isText(playerId) && teamOf(playerId) === teamId
      : OTHER_TYPES.includes(String(type)) && teamId === undefined && playerId === undefined);
}

function isFeedMessage(message: unknown): boolean {
  if (!isObject(message)) return false;
  const { kind, rev, at, event, through, corrections, receivedAt, count } = message as Record<string, unknown>;
  if (!isWithin(at, 0, Infinity) || !Number.isFinite(receivedAt) || !isWithin(count, 1, Infinity)) return false;
  if (kind === "event") return isWithin(rev, 1, Infinity) && isFeedEvent(event);
  return kind === "official" && isWithin(through, 1, LAST_SEQUENCE) && isWithin(corrections, 0, LAST_SEQUENCE);
}

/** The message, or null if it is unreadable, of an unknown type, or incomplete. */
export function parseServerMessage(data: unknown): ServerMessage | null {
  let message;
  try { message = JSON.parse(String(data)); } catch { return null; }
  const isOfRound = Number.isInteger(message?.cycleIndex);
  const isOnPrediction = isOfRound && isText(message.predictionId);
  switch (message?.type) {
    case "roster": return isTextList(message.players) ? message : null;
    case "joined": return isOfRound && isText(message.name) && isChoices(message.picks) ? message : null;
    case "pick_ok": return isOnPrediction && isText(message.choice) ? message : null;
    case "pick_rejected":
      return isOnPrediction && isText(message.reason) && (message.kept === null || isText(message.kept)) ? message : null;
    case "picked": return isOnPrediction && isText(message.name) ? message : null;
    case "standings": {
      const { seq, rows, picks, picked } = message;
      const isComplete = isOfRound && Number.isInteger(seq) && Array.isArray(rows) && rows.every(isRow)
        && isObject(picks) && Object.values(picks).every(isChoices)
        && (picked === null || (isText(picked?.predictionId) && isTextList(picked.names)));
      return isComplete ? { ...message, picks: new Map(Object.entries(picks)) } : null;
    }
    case "feed_status": return STATUSES.includes(message.status) ? message : null;
    // A single bad message, and none is read: the page completes the match on its own.
    case "feed": return isOfRound && typeof message.isSnapshot === "boolean" && Array.isArray(message.messages)
      && message.messages.every(isFeedMessage) ? message : null;
    case "name_taken": case "name_invalid": case "replaced": return message;
    default: return null;
  }
}
