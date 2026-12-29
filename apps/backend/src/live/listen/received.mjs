// A message of the stream, read in the same way during a match and when its recording is replayed.
import { readSourceMessage } from "../../../../../packages/engine/src/index.ts";

export const LABEL_LENGTH = 40;
export const MAX_LABELS = 50;

function parse(data) {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/**
 * Undefined for what is not about the match `id`. `message`: for the engine, null when it has no use for it.
 * `label`: the words of the source, empty when they are a clock or missing.
 */
export function readReceived({ event, data: raw }, id) {
  const data = parse(raw);
  if (typeof data !== "object" || data === null) return undefined;
  const gameId = event === "game" ? data.id : data.gameid;
  if (gameId !== undefined && String(gameId) !== id) return undefined;
  const message = readSourceMessage(event, data);
  const label = typeof data.timestr === "string" && message?.label?.kind !== "clock" ? data.timestr.trim() : "";
  return { message, label };
}

/** Applies messages of one connection, `[{ message, receivedAt }]`, and gives the notes of the engine. */
export function applyReceived(tracker, { connection, messages }) {
  for (const { receivedAt } of messages) tracker.hear(receivedAt);
  return tracker.receive(connection, messages.filter(({ message }) => message));
}
