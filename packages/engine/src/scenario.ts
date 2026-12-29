// scenario.ts — the script of the simulated feed: what a made-up provider sends during a loop,
// and when. Everything is drawn from the loop number: same loop → same script, on every client
// and on the server. Every loop ends exactly on the real match.
import { SEED_EVENTS } from "./events";
import { END_OF_Q2, sequenceStartOf, type ClockTiming } from "./clock";
import { PREDICTIONS } from "./match";
import { makeRng } from "./bots";
import { feedIdOf, missingIn, type FeedEvent, type FeedMessage } from "./feed";

// `sentAt`: actual sending time, in ms since the start of the loop. It only differs from the
// planned time, `message.at`, when the message is sent again.
export type FeedSend = { sentAt: number; message: FeedMessage };

// Bounds in ms, both included. Only literals here: the lists drawn from the match are computed
// inside feedOf, so that a bundle that does not call it leaves the match out.
const USUAL_DELAY_MS = [50, 600] as const;
const LATE_DELAY_MS = [3_000, 6_000] as const;
const REPEAT_DELAY_MS = [200, 2_000] as const;
const OFFICIAL_DELAY_MS = 9_000;

const SAFE_RUN = 5; // sequences without incident up to a lock or a result, that one included

// Odd loops: two baskets of Ingles first given to Mills, corrected together after the end of Q2.
const SWAPPED_SEQUENCES = [29, 30];
const SWAP_CORRECTION_MS = 5_250;

// Even loops: a shot with the wrong value, corrected this many sequences later.
const VALUE_CORRECTION_SEQUENCES = 5;

type Rng = () => number;

const between = (rng: Rng, [min, max]: readonly [number, number]) =>
  min + Math.floor(rng() * (max - min + 1));

/** `count` different items of `items`, which is left untouched. */
function draw<T>(rng: Rng, items: T[], count: number): T[] {
  const left = [...items];
  return Array.from({ length: count }, () => left.splice(Math.floor(rng() * left.length), 1)[0]);
}

const isSafe = (sequence: number) =>
  PREDICTIONS.some((p) => [p.lockAtSequence, p.resolveAtSequence]
    .some((end) => sequence > end - SAFE_RUN && sequence <= end));

// Only the events that score have a player.
const canBeLate = (event: FeedEvent) => event.playerId !== undefined && !isSafe(event.sequence);

/** Whether the value of a shot can be wrong: changing one digit of its description is enough. */
function canHaveWrongValue(event: FeedEvent): boolean {
  if (!/ — [23] pts$/.test(event.descriptionEn ?? "")) return false;
  const last = event.sequence + VALUE_CORRECTION_SEQUENCES;
  return !SEED_EVENTS.some((e) =>
    e.sequence >= event.sequence && e.sequence <= last && (isSafe(e.sequence) || e.type === "period_end"));
}

const givenToMills = (event: FeedEvent): FeedEvent => ({
  ...event,
  playerId: "player_mills",
  descriptionEn: event.descriptionEn?.replace("Ingles", "Mills"),
});

const withWrongValue = (event: FeedEvent): FeedEvent => {
  const isTwo = event.type === "shot_2pts";
  return {
    ...event,
    type: isTwo ? "shot_3pts" : "shot_2pts",
    descriptionEn: event.descriptionEn?.replace(/[23] pts$/, isTwo ? "3 pts" : "2 pts"),
  };
};

/** Everything sent during the loop `cycleIndex`, in sending order, then by id. */
export function feedOf(cycleIndex: number, timing: ClockTiming): FeedSend[] {
  const rng = makeRng(`${cycleIndex}:feed`);
  const isOdd = cycleIndex % 2 !== 0;
  const events = SEED_EVENTS.map(({ matchId: _matchId, descriptionFr: _descriptionFr, ...event }): FeedEvent => event);

  const wrong = isOdd
    ? SWAPPED_SEQUENCES
    : draw(rng, events.filter(canHaveWrongValue), 1).map((e) => e.sequence);
  const late = draw(
    rng,
    events.filter((e) => canBeLate(e) && !wrong.includes(e.sequence)),
    between(rng, [1, 2]),
  ).map((e) => e.sequence);

  const messages: FeedMessage[] = [];
  const corrected: number[] = [];
  for (const event of events) {
    const { sequence } = event;
    const delay = between(rng, late.includes(sequence) ? LATE_DELAY_MS : USUAL_DELAY_MS);
    const at = sequenceStartOf(timing, sequence) + delay;
    if (!wrong.includes(sequence)) {
      messages.push({ kind: "event", rev: 1, at, event });
      continue;
    }
    const correctedAt = isOdd
      ? sequenceStartOf(timing, END_OF_Q2) + SWAP_CORRECTION_MS
      : sequenceStartOf(timing, sequence + VALUE_CORRECTION_SEQUENCES) + delay;
    messages.push(
      { kind: "event", rev: 1, at, event: isOdd ? givenToMills(event) : withWrongValue(event) },
      { kind: "event", rev: 2, at: correctedAt, event },
    );
    corrected.push(sequence);
  }
  for (const { resolveAtSequence: through } of PREDICTIONS) {
    messages.push({
      kind: "official",
      through,
      corrections: corrected.filter((sequence) => sequence <= through).length,
      at: sequenceStartOf(timing, through) + OFFICIAL_DELAY_MS,
    });
  }

  const repeats = draw(rng, messages, between(rng, [2, 4]))
    .map((message): FeedSend => ({ sentAt: message.at + between(rng, REPEAT_DELAY_MS), message }));
  return [...messages.map((message): FeedSend => ({ sentAt: message.at, message })), ...repeats]
    .sort((a, b) => a.sentAt - b.sentAt || (feedIdOf(a.message) < feedIdOf(b.message) ? -1 : 1));
}

/**
 * The messages received, then those of the script of this loop that are missing although their
 * planned time, `at`, is at least `graceMs` old: nobody waits for a silent feed. `elapsedMs`: time
 * since the start of the loop. A late basket has its delay in `at`, so it is not completed early.
 * Each completed message is there once. `received` is left untouched.
 */
export function completeFeed(received: FeedMessage[], { cycleIndex, timing, elapsedMs, graceMs }: {
  cycleIndex: number; timing: ClockTiming; elapsedMs: number; graceMs: number;
}): FeedMessage[] {
  const due = feedOf(cycleIndex, timing).map(({ message }) => message).filter(({ at }) => elapsedMs - at >= graceMs);
  return [...received, ...missingIn(received, due)];
}
