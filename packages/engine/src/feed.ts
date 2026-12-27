// feed.ts — the match received message by message. Messages may come late, twice or wrong and
// then corrected: the match is the MERGE of the known messages, whatever their order of arrival.
import { SEED_EVENTS, type GameEvent } from "./events";
import { sequenceStartOf, type ClockTiming } from "./clock";
import { deriveState } from "./engine";
import { resolve, tallyOf } from "./predictions";
import type { ScorablePrediction } from "./leaderboard";

export type FeedEvent = Omit<GameEvent, "matchId" | "descriptionFr">;

// `at`: planned sending time, in ms since the start of the loop. Never the time of arrival.
// `rev`: version of the event, from 1. A correction carries the whole event with a higher one.
// `official`: nothing moves any more up to `through`, once `corrections` corrections are in.
// Two messages with the same id always have the same content.
export type FeedMessage =
  | { kind: "event"; rev: number; at: number; event: FeedEvent }
  | { kind: "official"; through: number; corrections: number; at: number };

export interface FeedResult { winners: string[]; isOfficial: boolean; }

const pad = (sequence: number) => String(sequence).padStart(3, "0");

/** Identity of a message: `event#018#1` (sequence, then version) or `official#031`. */
export const feedIdOf = (message: FeedMessage): string =>
  message.kind === "event"
    ? `event#${pad(message.event.sequence)}#${message.rev}`
    : `official#${pad(message.through)}`;

/** The highest known version of each event, sorted by sequence. `messages` is left untouched. */
export function mergeFeed(messages: FeedMessage[]): GameEvent[] {
  const latest = new Map<number, { rev: number; event: FeedEvent }>();
  for (const m of messages) {
    if (m.kind !== "event") continue;
    const known = latest.get(m.event.sequence);
    if (!known || m.rev > known.rev) latest.set(m.event.sequence, m);
  }
  // Read here and not when the module loads: a bundle that does not merge leaves the match out.
  const { matchId } = SEED_EVENTS[0];
  return [...latest.values()]
    .map(({ event }) => ({ matchId, ...event }))
    .sort((a, b) => a.sequence - b.sequence);
}

/** The planned messages that are not known, in the order of `planned`, each one once. */
export function missingIn(messages: FeedMessage[], planned: FeedMessage[]): FeedMessage[] {
  const seen = new Set(messages.map(feedIdOf));
  return planned.filter((m) => {
    const id = feedIdOf(m);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

// `events` comes from mergeFeed: one event per sequence.
const isCompleteTo = (events: GameEvent[], sequence: number) =>
  events.filter((e) => e.sequence >= 1 && e.sequence <= sequence).length === sequence;

/**
 * Result of a prediction, or null while an event is missing up to its resolution.
 * It is official once the matching `official` message and all the corrections it announces
 * are known. Until then it is provisional: a correction may still change it.
 */
export function resultOf(
  prediction: Pick<ScorablePrediction, "options" | "resolveAtSequence" | "resolveOn">,
  messages: FeedMessage[],
): FeedResult | null {
  const { resolveAtSequence } = prediction;
  const events = mergeFeed(messages);
  if (!isCompleteTo(events, resolveAtSequence)) return null;

  const corrections = new Set<string>(); // by id: a correction received twice counts once
  let expected = Infinity;               // until the official message is known
  for (const m of messages) {
    if (m.kind === "official") {
      if (m.through === resolveAtSequence) expected = m.corrections;
    } else if (m.rev > 1 && m.event.sequence <= resolveAtSequence) {
      corrections.add(feedIdOf(m));
    }
  }
  return {
    winners: resolve(prediction, deriveState(events, resolveAtSequence)),
    isOfficial: corrections.size >= expected,
  };
}

/**
 * Points known when a prediction locks, by team or by player, or null while an event is missing.
 * Only the messages planned up to the end of the lock sequence count, so a later correction
 * never changes the pick of a bot.
 */
export function tallyAtLock(
  prediction: Pick<ScorablePrediction, "lockAtSequence" | "resolveOn">,
  messages: FeedMessage[],
  timing: ClockTiming,
): Record<string, number> | null {
  const { lockAtSequence, resolveOn } = prediction;
  const events = mergeFeed(messages.filter((m) => m.at <= sequenceStartOf(timing, lockAtSequence + 1)));
  if (!isCompleteTo(events, lockAtSequence)) return null;
  return tallyOf(deriveState(events, lockAtSequence), resolveOn);
}
