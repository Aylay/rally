// messages.ts — reads the messages of the server.
import type { NicknameCheck } from "@rally/engine";

export type NameRefusal = Extract<NicknameCheck, { ok: false }>["reason"];

export type ServerMessage =
  | { type: "roster"; players: string[] }
  | { type: "joined"; name: string }
  | { type: "name_taken" }
  | { type: "name_invalid"; reason: NameRefusal }
  | { type: "replaced" }
  | { type: "pick"; name: string; predictionId: string; choice: string; cycleIndex: number };

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";

/** The message, or null if it is unreadable, of an unknown type, or incomplete. */
export function parseServerMessage(data: unknown): ServerMessage | null {
  let message;
  try { message = JSON.parse(String(data)); } catch { return null; }
  switch (message?.type) {
    case "roster": return Array.isArray(message.players) && message.players.every(isText) ? message : null;
    case "joined": return isText(message.name) ? message : null;
    case "pick": return isText(message.name) && isText(message.predictionId) && isText(message.choice) ? message : null;
    case "name_taken": case "name_invalid": case "replaced": return message;
    default: return null;
  }
}
