// messages.ts — reads the messages of the server.
import type { NicknameCheck, Standing } from "@rally/engine";

export type NameRefusal = Extract<NicknameCheck, { ok: false }>["reason"];
export type PickRefusal =
  | "not_joined" | "wrong_cycle" | "unknown_prediction" | "unknown_choice" | "not_open" | "locked" | "rate_limited";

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
  };

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const isTextList = (value: unknown) => Array.isArray(value) && value.every(isText);
const isObject = (value: unknown): value is object => typeof value === "object" && value !== null && !Array.isArray(value);
const isChoices = (value: unknown) => isObject(value) && Object.values(value).every(isText);
const isRow = (row: Partial<Standing> | null) =>
  isText(row?.id) && isText(row.name) && typeof row.isBot === "boolean" && Number.isInteger(row.rank) && Number.isFinite(row.points);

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
    case "name_taken": case "name_invalid": case "replaced": return message;
    default: return null;
  }
}
