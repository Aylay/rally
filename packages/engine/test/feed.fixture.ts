// A trial feed: the whole match, with sequences 29 and 30 first given to Mills, then corrected.
import { SEED_EVENTS, feedIdOf, type ClockTiming, type FeedEvent, type FeedMessage } from "../src/index";

export const TIMING: ClockTiming = { lastSequence: 73, tickMs: 1500, pauseMs: 15_000 };

const feedEvent = (sequence: number): FeedEvent => {
  const { matchId: _matchId, descriptionFr: _descriptionFr, ...event } = SEED_EVENTS.find((e) => e.sequence === sequence)!;
  return event;
};

const WRONG_SEQUENCES = [29, 30];

const FIRST_VERSIONS = SEED_EVENTS.map(({ sequence }): FeedMessage => ({
  kind: "event",
  rev: 1,
  at: (sequence - 1) * 1500 + 100,
  event: WRONG_SEQUENCES.includes(sequence)
    ? { ...feedEvent(sequence), playerId: "player_mills", descriptionEn: "Mills — 2 pts" }
    : feedEvent(sequence),
}));

const CORRECTIONS = WRONG_SEQUENCES.map((sequence): FeedMessage => ({
  kind: "event", rev: 2, at: 50_250, event: feedEvent(sequence),
}));

const OFFICIALS: FeedMessage[] = [
  { kind: "official", through: 16, corrections: 0, at: 31_500 },
  { kind: "official", through: 31, corrections: 2, at: 54_000 },
  { kind: "official", through: 72, corrections: 2, at: 115_500 },
];

// Every message of the loop, in sending order.
export const FEED: FeedMessage[] = [...FIRST_VERSIONS, ...CORRECTIONS, ...OFFICIALS].sort((a, b) => a.at - b.at);

/** The messages planned up to `at`, included. */
export const knownAt = (at: number) => FEED.filter((m) => m.at <= at);

/** The message of the trial feed with this id. */
export function messageOf(id: string): FeedMessage {
  const message = FEED.find((m) => feedIdOf(m) === id);
  if (!message) throw new Error(`Not in the feed: ${id}`);
  return message;
}

/** `messages` without those ids. An unknown id is a mistake in the test. */
export function without(messages: FeedMessage[], ...ids: string[]): FeedMessage[] {
  const known = new Set(messages.map(feedIdOf));
  for (const id of ids) if (!known.has(id)) throw new Error(`Not in the messages: ${id}`);
  return messages.filter((m) => !ids.includes(feedIdOf(m)));
}
