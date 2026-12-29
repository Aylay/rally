// match.ts — the match on screen, DERIVED from the messages that the page knows and from the sequence of the clock.
// The messages say what has happened, the clock says when: a message ahead of it shows nothing yet, and a missing one
// leaves its place empty.
import {
  BOTS, PREDICTIONS, SEED_EVENTS, applyEvent, blankState, botPick, deriveState, feedIdOf, lifecycle, mergeFeed, resultOf, sequenceStartOf, tallyAtLock,
  type Bot, type ClockTiming, type FeedMessage, type FeedResult, type GameEvent, type MatchPrediction, type MatchState, type Phase, type Standing,
} from "@rally/engine";
import { leadOf } from "./timeline";

// Points by event type — DISPLAY only (the +2/+3 of the scoring plays). The score itself
// comes from the engine.
const POINTS: Record<string, number> = { shot_2pts: 2, shot_3pts: 3, free_throw: 1 };

export type Play = { event: GameEvent; points: number };

export type Match = {
  /** The moment on screen: the last known event, never ahead of the clock. The tip-off before the first one. */
  sequence: number;
  state: MatchState;
  /** The known events up to the moment, in order. */
  events: GameEvent[];
  /** Every event up to the end of the match is known. */
  isComplete: boolean;
  /** The lead after each sequence up to the moment. It stays the same where an event is missing. */
  leads: { sequence: number; lead: number }[];
  /** The baskets, the latest first. */
  plays: Play[];
  /** The basket that has just come: the last message, if it is one in its first version. A correction moves nothing. */
  latest: GameEvent | null;
  /** By prediction, whatever the clock says: read them once it says "resolved", see `phaseOf`. null: not known yet. */
  results: ReadonlyMap<string, FeedResult | null>;
  /** By prediction, what the bots pick on. null: not known yet. */
  tallies: ReadonlyMap<string, Record<string, number> | null>;
};

/** The real match, as messages that come exactly on their sequence: what is shown when the feed is off. */
export const seedMessages = (timing: ClockTiming): FeedMessage[] =>
  SEED_EVENTS.map((event) => ({ kind: "event", rev: 1, at: sequenceStartOf(timing, event.sequence), event }));

const sequenceOf = (message: FeedMessage) => (message.kind === "event" ? message.event.sequence : message.through);

/** In the order of the planned times, then of the ids: never in the order of arrival. */
const isAfter = (a: FeedMessage, b: FeedMessage) => a.at > b.at || (a.at === b.at && feedIdOf(a) > feedIdOf(b));

function leadsOf(events: GameEvent[], upTo: number) {
  const state = blankState("");
  let next = 0;
  return Array.from({ length: upTo }, (_, i) => {
    for (; events[next]?.sequence <= i + 1; next++) applyEvent(state, events[next]);
    return { sequence: i + 1, lead: leadOf(state) };
  });
}

/** `seq`: the sequence of the clock. The order of `messages` has no effect, nor have the duplicates. */
export function matchOf(messages: FeedMessage[], seq: number, timing: ClockTiming): Match {
  const shown = messages.filter((message) => sequenceOf(message) <= seq);
  const events = mergeFeed(shown);
  const state = deriveState(events.length > 0 ? events : SEED_EVENTS.slice(0, 1));
  const last = shown.reduce<FeedMessage | null>((a, b) => (a && isAfter(a, b) ? a : b), null);
  return {
    sequence: state.lastSequence,
    state,
    events,
    isComplete: events.length === SEED_EVENTS.length,
    leads: leadsOf(events, state.lastSequence),
    plays: events.filter((event) => POINTS[event.type]).reverse().map((event) => ({ event, points: POINTS[event.type] })),
    latest: last?.kind === "event" && last.rev === 1 && POINTS[last.event.type]
      ? events.find((event) => event.sequence === last.event.sequence)! : null,
    results: new Map(PREDICTIONS.map((p) => [p.id, resultOf(p, messages)])),
    tallies: new Map(PREDICTIONS.map((p) => [p.id, tallyAtLock(p, messages, timing)])),
  };
}

/** The right answers, or null while they are not known. */
export const winnersOf = (match: Match, { id }: MatchPrediction) => match.results.get(id)?.winners ?? null;

/** The phase on screen. It follows the clock, but a prediction stays locked while its result is missing. */
export function phaseOf(prediction: MatchPrediction, seq: number, match: Match): Phase {
  const phase = lifecycle(prediction, seq);
  return phase === "resolved" && !winnersOf(match, prediction) ? "locked" : phase;
}

/** The pick of a bot, or null while what it picks on is not known. */
export function botChoiceOf(bot: Bot, { id, options }: MatchPrediction, cycle: number, match: Match): string | null {
  const tally = match.tallies.get(id);
  return tally ? botPick(cycle, id, bot, options, tally) : null;
}

export const botOf = (row: Standing) => (row.isBot ? BOTS.find((bot) => bot.id === row.id) : undefined);
