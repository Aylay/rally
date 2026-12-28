// Checks the messages of the feed. The provider is not trusted: a message is rebuilt from its
// known fields, always in the same order, so that the same content always gives the same text.
import { SEED_EVENTS } from "../../../../packages/engine/src/index.ts";

const MAX_LEAD_MS = 1_000; // how far ahead of the clock a message may be
const MAX_REV = 99;
const LAST_PERIOD = 4;
const MAX_DESCRIPTION = 200;
const GAME_CLOCK = /^\d\d:\d\d$/;

const SCORING_TYPES = ["shot_2pts", "shot_3pts", "free_throw"]; // these have a team and a player
const OTHER_TYPES = ["game_start", "period_start", "period_end", "game_end"]; // these have neither

const LAST_SEQUENCE = Math.max(...SEED_EVENTS.map((e) => e.sequence));
// A Map: unlike an object, it has no inherited name, such as `__proto__`.
const TEAM_OF = new Map(SEED_EVENTS.filter((e) => e.playerId).map((e) => [e.playerId, e.teamId]));

const isObject = (value) => value !== null && typeof value === "object";
const isWithin = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;

/** The event with its known fields only, or null if its form is not valid. */
function readEvent(raw) {
  if (!isObject(raw)) return null;
  const { sequence, type, period, gameClock, teamId, playerId, descriptionEn } = raw;
  const isValid = Number.isInteger(sequence)
    && isWithin(period, 1, LAST_PERIOD)
    && typeof gameClock === "string" && GAME_CLOCK.test(gameClock)
    && typeof descriptionEn === "string" && isWithin(descriptionEn.length, 1, MAX_DESCRIPTION);
  if (!isValid) return null;
  if (SCORING_TYPES.includes(type)) {
    if (typeof teamId !== "string" || typeof playerId !== "string") return null;
    return { sequence, type, period, gameClock, teamId, playerId, descriptionEn };
  }
  if (!OTHER_TYPES.includes(type) || teamId !== undefined || playerId !== undefined) return null;
  return { sequence, type, period, gameClock, descriptionEn };
}

/** The message with its known fields only, or null if its form is not valid. */
function readMessage(raw) {
  if (!isObject(raw)) return null;
  const { kind, rev, at, through, corrections } = raw;
  if (!isWithin(at, 0, Infinity)) return null;
  if (kind === "event") {
    const event = readEvent(raw.event);
    return event && isWithin(rev, 1, MAX_REV) ? { kind, rev, at, event } : null;
  }
  if (kind !== "official" || !Number.isInteger(through) || !isWithin(corrections, 0, LAST_SEQUENCE)) return null;
  return { kind, through, corrections, at };
}

/** `{ message }`, or `{ reason }` when it is refused. `elapsedMs`: time since the start of the loop. */
export function checkMessage(raw, elapsedMs) {
  const message = readMessage(raw);
  if (!message) return { reason: "malformed" };
  const { event, through } = message;
  if (!isWithin(event ? event.sequence : through, 1, LAST_SEQUENCE)) return { reason: "unknown_event" };
  if (event?.playerId !== undefined && TEAM_OF.get(event.playerId) !== event.teamId) return { reason: "unknown_player" };
  if (message.at - elapsedMs > MAX_LEAD_MS) return { reason: "too_early" };
  return { message };
}
