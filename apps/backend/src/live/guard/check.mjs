// When the score of a match is read again after its end, and what the answer of the source says. Pure.
import { readSourceMessage } from "../../../../../packages/engine/src/index.ts";
import { DAY_MS, FOLLOWED_MS, HOUR_MS } from "../matches.mjs";
import { readGame } from "./schedule.mjs";

const MINUTE_MS = 60_000;
const AGAIN_MS = 10 * MINUTE_MS;
const GIVEN_UP_MS = 2 * MINUTE_MS; // after the last try: its guard is no longer there
export const FULL_CHECK = { firstMs: 10 * MINUTE_MS, lastMs: DAY_MS, maxLast: 5 };
export const MADE_UP_CHECK = { ...FULL_CHECK, firstMs: 2 * MINUTE_MS, lastMs: 4 * MINUTE_MS };

/**
 * What is due now: "abandon" for a match that has not ended, "first" or "last" after its end, "freeze" when the last
 * try was made for nothing, or undefined. `live`: the live item. `triedAt`: the last call, whatever came of it.
 */
export function checkOf(live, startAt, now, { firstMs, lastMs, maxLast }) {
  const { endedAt, triedAt = -Infinity, checkedAt, tries = 0, lastTries = 0, frozenAt } = live ?? {};
  if (frozenAt) return undefined;
  if (!endedAt) return now - startAt >= FOLLOWED_MS && now - triedAt >= AGAIN_MS ? "abandon" : undefined;
  if (now - endedAt >= lastMs) {
    if (lastTries >= maxLast) return now - triedAt >= GIVEN_UP_MS ? "freeze" : undefined;
    return lastTries === 0 || now - triedAt >= HOUR_MS ? "last" : undefined;
  }
  if (checkedAt || now - endedAt < firstMs) return undefined;
  if (tries === 0) return "first";
  return now - startAt <= FOLLOWED_MS && now - triedAt >= AGAIN_MS ? "first" : undefined;
}

/** What the source says of the match `id`: `{ kind }`, with the new time or the message for the engine. */
export function readAnswer(entry, { id, now, isBegun }) {
  if (entry?.id !== id || !Number.isFinite(entry.complete)) return { kind: "none" };
  if (entry.complete === 100) return { kind: "complete", message: readSourceMessage("game", entry) };
  const game = readGame(entry);
  if (!isBegun && entry.complete === 0 && game?.startAt > now) {
    return { kind: "postponed", startAt: game.startAt, localTime: game.localTime };
  }
  return { kind: "partial" };
}
