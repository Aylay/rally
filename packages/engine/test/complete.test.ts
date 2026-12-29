import { describe, expect, test } from "vitest";
import {
  SEED_EVENTS, completeFeed, feedIdOf, feedOf, loopMsOf, makeRng, mergeFeed, resultOf, type ClockTiming, type FeedMessage,
} from "../src/index";
import { CORRECT_ANSWERS, H1_TOP_SCORER, PREDICTIONS } from "./predictions.fixture";

const TIMING: ClockTiming = { lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 15_000 };
const GRACE_MS = 3_000;
const LOOP_MS = loopMsOf(TIMING);

/** Every message of a loop, each one once, by id. */
const scriptOf = (cycleIndex: number) => new Map(feedOf(cycleIndex, TIMING).map(({ message }) => [feedIdOf(message), message]));
const without = (cycleIndex: number, ...ids: string[]) => {
  const script = scriptOf(cycleIndex);
  for (const id of ids) if (!script.delete(id)) throw new Error(`Not in the script: ${id}`);
  return [...script.values()];
};
/** The ids that are added to `received`, in order. */
function addedTo(received: FeedMessage[], cycleIndex: number, elapsedMs: number, graceMs = GRACE_MS) {
  const known = completeFeed(received, { cycleIndex, timing: TIMING, elapsedMs, graceMs });
  expect(known.slice(0, received.length)).toEqual(received);
  return known.slice(received.length).map(feedIdOf);
}

describe("completing the feed", () => {
  test("1,000 loops with lost messages: nothing invented, nothing twice, nothing expected that is missing", () => {
    const rng = makeRng("complete");
    let completed = 0;
    for (let cycleIndex = 1; cycleIndex <= 1_000; cycleIndex++) {
      const elapsedMs = Math.floor(rng() * LOOP_MS);
      const lossRate = rng();
      const received = feedOf(cycleIndex, TIMING)
        .filter(({ sentAt }) => sentAt <= elapsedMs && rng() >= lossRate).map(({ message }) => message);
      const ids = new Set(received.map(feedIdOf));

      const known = completeFeed(received, { cycleIndex, timing: TIMING, elapsedMs, graceMs: GRACE_MS });
      expect(known.slice(0, received.length)).toEqual(received);
      const added = known.slice(received.length);
      const expected = [...scriptOf(cycleIndex)].filter(([id, { at }]) => !ids.has(id) && at + GRACE_MS <= elapsedMs);
      expect(new Map(added.map((m) => [feedIdOf(m), m])), `loop ${cycleIndex}`).toEqual(new Map(expected));
      expect(added, `loop ${cycleIndex}`).toHaveLength(expected.length);
      completed += added.length;
    }
    expect(completed).toBeGreaterThan(10_000);
  });

  // In loop 1, event#040#1 is late: planned at 77,106 ms, more than 3 seconds after its sequence starts.
  // event#003#1 is sent at `at`, then again at 4,330 ms: the copy does not count.
  test.each(["event#040#1", "event#003#1", "official#031"])("%s is added when its planned time is exactly the grace old", (id) => {
    const received = without(1, id);
    const { at } = scriptOf(1).get(id)!;
    expect(addedTo(received, 1, at + GRACE_MS - 1)).toEqual([]);
    expect(addedTo(received, 1, at + GRACE_MS)).toEqual([id]);
    expect(addedTo(received, 1, at - 1, 0)).toEqual([]);
    expect(addedTo(received, 1, at, 0)).toEqual([id]);
  });

  test("a correction received without the first version, and the reverse", () => {
    const end = LOOP_MS - 1;
    expect(addedTo(without(1, "event#029#1"), 1, end)).toEqual(["event#029#1"]);
    expect(addedTo(without(1, "event#029#2"), 1, end)).toEqual(["event#029#2"]);
    // The correction still wins, although the first version is added after it.
    for (const id of ["event#029#1", "event#029#2"]) {
      const known = completeFeed(without(1, id), { cycleIndex: 1, timing: TIMING, elapsedMs: end, graceMs: GRACE_MS });
      expect(mergeFeed(known).find(({ sequence }) => sequence === 29)?.playerId).toBe("player_ingles");
      expect(resultOf(H1_TOP_SCORER, known)).toEqual({ winners: ["player_ingles"], isOfficial: true });
    }
  });

  test("leaves the messages received untouched, copies included", () => {
    const received = feedOf(2, TIMING).slice(0, 20).map(({ message }) => message);
    received.push(received[0]);
    const before = JSON.stringify(received);
    for (const message of received) Object.freeze(message);
    Object.freeze(received);
    const known = completeFeed(received, { cycleIndex: 2, timing: TIMING, elapsedMs: LOOP_MS, graceMs: GRACE_MS });
    expect(known).not.toBe(received);
    expect(JSON.stringify(received)).toBe(before);
    expect(JSON.stringify(known.slice(0, received.length))).toBe(before);
  });

  test.each([1, 2])("loop %i, entirely lost, ends official, on the real match", (cycleIndex) => {
    const known = completeFeed([], { cycleIndex, timing: TIMING, elapsedMs: LOOP_MS - 1, graceMs: GRACE_MS });
    expect(mergeFeed(known)).toEqual(SEED_EVENTS.map(({ descriptionFr: _descriptionFr, ...event }) => event));
    for (const p of PREDICTIONS) expect(resultOf(p, known)).toEqual({ winners: [CORRECT_ANSWERS[p.id]], isOfficial: true });
  });
});
