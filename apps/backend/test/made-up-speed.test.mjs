// The speed of a made-up match changes the time of the match, and no other delay.
import { expect, test } from "vitest";
import { readSourceMessage } from "../../../packages/engine/src/index.ts";
import { checkState, finalStateOf } from "../src/live/made-up.mjs";
import { createTracker } from "../src/live/listen/tracker.mjs";

const SECOND = 1_000;
const T = 1_000_000_000;
const ZERO = { hscore: 0, hgoals: 0, hbehinds: 0, ascore: 0, agoals: 0, abehinds: 0 };

/** A match whose last word was `timestr`, at T. */
function heard(timestr, options) {
  const tracker = createTracker({ live: {}, plays: [], startAt: T, takenAt: T, quarterCloseLeadMs: 0, ...options });
  tracker.receive(1, [{ message: readSourceMessage("game", { ...ZERO, complete: 1, is_final: 0, timestr }), receivedAt: T }]);
  return tracker;
}
const closed = (tracker) => Object.keys(JSON.parse(tracker.draft().fields.closed));
/** How long after T a question closes by the time alone, in seconds. */
function closesAfter(id, timestr, options) {
  const tracker = heard(timestr, options);
  for (let s = 0; s < 3_000; s++) {
    tracker.closeByTime(T + s * SECOND);
    if (closed(tracker).includes(id)) return s;
  }
  return undefined;
}

test("the clock without a message: the first five minutes of predictions close at 8:00", () => {
  expect(closesAfter("q1_w10", "Q1  3:00", {})).toBe(300);
  expect(closesAfter("q1_w10", "Q1  3:00", { speed: 1 })).toBe(300);
  expect(closesAfter("q1_w10", "Q1  3:00", { speed: 10 })).toBe(30);
  expect(closesAfter("q1_w10", "Q1  3:00", { speed: 20 })).toBe(15);
});

test("the expected length of a break, but not the time by which the predictions close early", () => {
  expect(closesAfter("q2_win", "Quarter Time", { quarterCloseLeadMs: 10 * SECOND })).toBe(350);
  expect(closesAfter("q2_win", "Quarter Time", { quarterCloseLeadMs: 10 * SECOND, speed: 10 })).toBe(26);
  expect(closesAfter("q3_win", "Half Time", { quarterCloseLeadMs: 10 * SECOND, speed: 10 })).toBe(110);
  expect(closesAfter("q2_win", "Quarter Time", { speed: 10 })).toBe(undefined);
});

test("neither the last word nor the end without a confirmation", () => {
  expect(heard("Full Time", { speed: 20 }).endsAt()).toBe(T + 600 * SECOND);
  const tracker = heard("Full Time", { speed: 20 });
  tracker.receive(1, [{ message: readSourceMessage("game", { ...ZERO, complete: 100, is_final: 0, timestr: "Full Time" }), receivedAt: T }]);
  expect(tracker.endsAt()).toBe(T + 120 * SECOND);
});

test("the verdict: a missing answer is not wrong, another answer or total is", () => {
  const script = { script: 1, speed: 1, corrections: 0 };
  const right = finalStateOf(script);
  expect(checkState(right, script)).toEqual({ isRight: true, totals: right.totals, same: 21, unanswered: 0, wrong: 0, unknownPlays: 0 });
  const vague = { ...right, plays: right.plays.map((play) => ({ ...play, from: { quarter: 1, clock: 0 }, to: { quarter: 4, clock: null } })) };
  expect(checkState(vague, script)).toMatchObject({ isRight: true, wrong: 0, unknownPlays: right.plays.length });
  expect(checkState(vague, script).unanswered).toBeGreaterThan(10);
  const swapped = { ...right, plays: right.plays.map((play) => ({ ...play, side: play.side === "home" ? "away" : "home" })) };
  expect(checkState(swapped, script)).toMatchObject({ isRight: false });
  expect(checkState(swapped, script).wrong).toBeGreaterThan(0);
  const more = { ...right, totals: { ...right.totals, home: { goal: 0, behind: 0 } } };
  expect(checkState(more, script).isRight).toBe(false);
});
