// When the guard starts a listener, and when it does not.
import { describe, expect, test } from "vitest";
import { causeOf, listWatched } from "../src/live/guard/launch.mjs";
import { DAY, HOUR, MINUTE, createCalendar, entry, utc, watchLiveLogs } from "./live-world.mjs";

const { logged } = watchLiveLogs();
const T = utc("2027-03-20T05:00:00");
const SECOND = 1_000;
const launchesOf = (world) => world.launches.map(({ matchId }) => matchId);

/** A calendar read the day before, whose next reading is far away. `live`: what is known of the match 1. */
async function createWatched({ now, live, games = [entry(1, T)] }) {
  const world = createCalendar({ games, now: T - DAY });
  await world.guard();
  Object.assign(world.items.get("2027 agenda"), { dueAt: { N: String(T + 10 * DAY) }, readAt: { N: String(now) } });
  world.now = now;
  if (live) {
    world.items.set("2027 live#1", {
      season: { N: "2027" }, sk: { S: "live#1" },
      ...Object.fromEntries(Object.entries(live).map(([key, value]) => [key, typeof value === "number" ? { N: String(value) } : { S: value }])),
    });
  }
  return world;
}

describe("the matches that are watched", () => {
  const match = (id, startAt, follow = "followed") => ({ id, startAt, follow, home: "x" });
  test("followed, started less than 5 hours ago or to come, the first 10, by time", () => {
    const matches = [match(9, T + DAY), match(1, T - 5 * HOUR), match(2, T - 5 * HOUR + 1), match(3, T, "skipped"), match(4, T, "withdrawn"), match(5, T + 1)];
    expect(listWatched(matches, T)).toEqual([{ id: 2, startAt: T - 5 * HOUR + 1 }, { id: 5, startAt: T + 1 }, { id: 9, startAt: T + DAY }]);
    const many = Array.from({ length: 12 }, (_, i) => match(i + 1, T + (12 - i) * DAY));
    expect(listWatched(many, T).map(({ id }) => id)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  });

  test("the list stays when a reading fails", async () => {
    const world = createCalendar({ games: [entry(1, T)], now: T - DAY });
    await world.guard();
    const { watch } = world.agenda();
    world.answer = () => new Response("", { status: 500 });
    await world.readAgain();
    expect(world.agenda()).toMatchObject({ failures: 1, watch });
  });

  test("an agenda written before this list existed starts nothing", async () => {
    const world = await createWatched({ now: T });
    delete world.items.get("2027 agenda").watch;
    await world.guard();
    expect(world.launches).toEqual([]);
  });
});

describe("the time of a match", () => {
  test.each([
    [-10 * MINUTE - 1, 0], [-10 * MINUTE, 1], [0, 1], [5 * HOUR - 1, 1], [5 * HOUR, 0],
  ])("%i ms after its start: %i launch", async (ms, count) => {
    const world = await createWatched({ now: T + ms });
    await world.guard();
    expect(world.launches.length).toBe(count);
  });
});

test("a launch is booked, sent, then logged", async () => {
  const world = await createWatched({ now: T });
  const before = world.requests.length;
  await world.guard();
  expect(world.launches).toEqual([{ matchId: "2027-1", launchId: "launch-1", startAt: T }]);
  expect(world.item("live#1")).toEqual({ season: 2027, sk: "live#1", launchId: "launch-1", launchedAt: T });
  expect(world.requests.slice(before).map(({ operation, sk }) => [operation, sk])).toEqual([["GetItem", "agenda"], ["GetItem", "live#1"], ["UpdateItem", "live#1"]]);
  expect(logged().at(-1)).toEqual({ route: "live-guard", reason: "launch", matchId: "2027-1", cause: "start" });
});

describe("what is known of the match", () => {
  const running = { runId: "r", runSince: T - 11 * MINUTE, runUntil: T + 30 * SECOND, launchId: "r", launchedAt: T - 12 * MINUTE };
  test.each([
    ["nothing", undefined, "start"],
    ["a listener that never took the lease", { launchId: "a", launchedAt: T - 90 * SECOND }, "start"],
    ["a launch less than 90 seconds ago", { launchId: "a", launchedAt: T - 90 * SECOND + 1 }, undefined],
    ["a listener for less than 12 minutes", { ...running, runSince: T - 12 * MINUTE + 1 }, undefined],
    ["a listener for 12 minutes", { ...running, runSince: T - 12 * MINUTE }, "relay"],
    ["12 minutes, but a recent launch", { ...running, runSince: T - 12 * MINUTE, launchedAt: T - MINUTE }, undefined],
    ["a lease that has run out", { ...running, runUntil: T }, "lost"],
    ["a lease that runs for one more ms", { ...running, runUntil: T + 1 }, undefined],
    ["a lease given back", { ...running, runUntil: 0 }, "lost"],
    ["a refusal of the source, still running", { ...running, runUntil: 0, blockedUntil: T + 1 }, undefined],
    ["a refusal of the source, over", { ...running, runUntil: 0, blockedUntil: T }, "lost"],
    ["119 openings", { ...running, runUntil: 0, opens: 119 }, "lost"],
    ["120 openings", { ...running, runUntil: 0, opens: 120 }, undefined],
    ["the end", { ...running, runUntil: 0, endedAt: T - HOUR, checkedAt: T }, undefined],
  ])("%s", async (label, live, cause) => {
    expect(causeOf(live, T)).toBe(cause);
    const world = await createWatched({ now: T, live });
    await world.guard();
    expect(world.launches.length).toBe(cause ? 1 : 0);
    expect(logged().slice(1)).toEqual(cause ? [{ route: "live-guard", reason: "launch", matchId: "2027-1", cause }] : []);
  });
});

describe("two at once", () => {
  test.each([["the first launch", undefined], ["a relay", { runId: "r", runSince: T - HOUR, runUntil: T + MINUTE, launchId: "r", launchedAt: T - HOUR }]])(
    "two guards at the same moment make one launch: %s", async (label, live) => {
      const world = await createWatched({ now: T, live });
      await Promise.all([world.guard(), world.guardWith()()]);
      expect(world.launches.length).toBe(1);
      expect(world.item("live#1").launchId).toBe(world.launches[0].launchId);
    },
  );

  test("a match that ends while the guard looks at it is not launched", async () => {
    const world = await createWatched({ now: T, live: { runId: "r", runSince: T - HOUR, runUntil: 0, launchedAt: T - HOUR } });
    world.before = (operation, input) => {
      if (operation === "UpdateItem" && input.Key.sk.S === "live#1") world.items.get("2027 live#1").endedAt = { N: String(T) };
    };
    await world.guard();
    expect(world.launches).toEqual([]);
  });

  test("two matches that overlap are both listened to", async () => {
    const world = await createWatched({ now: T + 175 * MINUTE, games: [entry(1, T), entry(2, T + 3 * HOUR)] });
    await world.guard();
    expect(launchesOf(world)).toEqual(["2027-1", "2027-2"]);
  });
});

describe("a failure", () => {
  const denied = () => { throw Object.assign(new Error("guard@example.test"), { name: "AccessDeniedException" }); };
  test("for one match stops neither the other one nor the calendar", async () => {
    const world = await createWatched({ now: T + 175 * MINUTE, games: [entry(1, T), entry(2, T + 3 * HOUR)] });
    world.items.get("2027 agenda").dueAt = { N: String(world.now) };
    world.before = (operation, input) => { if (input.Key?.sk.S === "live#1") denied(); };
    const calls = world.calls.length;
    await world.guard();
    expect(launchesOf(world)).toEqual(["2027-2"]);
    expect(world.calls.length).toBe(calls + 1);
    expect(logged().slice(1).map(({ reason, matchId, error }) => [reason, matchId, error])).toEqual([
      ["launch-failed", "2027-1", "AccessDeniedException"], ["launch", "2027-2", undefined], ["calendar", undefined, undefined],
    ]);
  });

  test("of the call itself is tried again after 90 seconds", async () => {
    const world = await createWatched({ now: T });
    await world.guardWith({ startListener: async () => denied() })();
    expect(logged().at(-1)).toMatchObject({ reason: "launch-failed", error: "AccessDeniedException" });
    world.now = T + MINUTE;
    await world.guard();
    expect(world.launches.length).toBe(0);
    world.now = T + 2 * MINUTE;
    await world.guard();
    expect(world.launches.length).toBe(1);
  });
});

test("when it is off, nothing is launched", async () => {
  const world = await createWatched({ now: T });
  const before = world.requests.length;
  await world.guardWith({ isLiveEnabled: false })();
  expect([world.launches, world.requests.length]).toEqual([[], before]);
});
