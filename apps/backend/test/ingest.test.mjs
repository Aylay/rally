// The rules of rally-ingest, with its real store on the tables in memory.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SEED_EVENTS, feedIdOf, feedOf, loopStartOf, mergeFeed } from "../../../packages/engine/src/index.ts";
import { createBroadcast } from "../src/ingest/broadcast.mjs";
import { createIngest } from "../src/ingest/ingest.mjs";
import { createFeedStore } from "../src/ingest/store.mjs";
import { ANCHOR, LOOP_1, LOOP_MS, createTables } from "./world.mjs";

const ELAPSED = 60_000; // by default, the calls are received one minute after the start of loop 1
const NOW = LOOP_1 + ELAPSED;
const REASONS = ["feed_off", "wrong_loop", "malformed", "unknown_event", "unknown_player", "too_early", "conflict"];

// An override set to undefined removes the field, as JSON would.
const json = (value) => JSON.parse(JSON.stringify(value));
const basket = (event, message) => json({
  kind: "event", rev: 1, at: 3_100, ...message,
  event: {
    sequence: 3, type: "shot_2pts", period: 1, gameClock: "08:35", teamId: "team_aus", playerId: "player_kay",
    descriptionEn: "Kay — 2 pts", ...event,
  },
});
const pause = (event) => json({
  kind: "event", rev: 1, at: 22_600,
  event: { sequence: 16, type: "period_end", period: 1, gameClock: "00:00", descriptionEn: "End of Q1.", ...event },
});
const official = (message) => json({ kind: "official", through: 16, corrections: 0, at: 31_500, ...message });

/** The function on tables in memory, with a clock set by the test. */
function createFeed({ anchor = ANCHOR, isFeedOn = true } = {}) {
  const { tables, send } = createTables();
  if (anchor) tables.State.set("match#test", anchor);
  const feed = {
    now: NOW,
    requests: [],      // the operations, in order
    before: undefined, // called before each request with (operation, input)
    items: () => [...tables.Feed.values()],
    item: (id, loop = 1) => tables.Feed.get(`${loop} ${id}`),
    setAnchor: (item) => tables.State.set("match#test", item),
  };
  const handle = createIngest({
    store: createFeedStore({
      feedTable: "Feed", stateTable: "State", matchPk: "match#test",
      send: async (operation, input) => {
        feed.requests.push(operation);
        await feed.before?.(operation, input);
        return send(operation, input);
      },
    }),
    broadcast: createBroadcast({ send, connectionsTable: "Connections" }), // an empty room
    now: () => feed.now,
    isFeedOn,
  });
  feed.call = handle;
  feed.send = (messages, extra) => handle({ cycleIndex: 1, messages, ...extra });
  return feed;
}
// The room is empty: nobody receives what is kept.
const result = (accepted, duplicates, refused) =>
  ({ accepted, duplicates, refused, delivered: accepted + duplicates > 0 ? 0 : null });

let lines;
const logged = () => lines.map((line) => JSON.parse(line));
beforeEach(() => {
  lines = [];
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, method).mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
  }
});
// After every test: the three fields only, with known values. Nothing else has a place to appear.
afterEach(() => {
  vi.restoreAllMocks();
  for (const line of logged()) {
    expect(Object.keys(line)).toEqual(["route", "reason", "count"]);
    expect(line.route).toBe("ingest");
    expect(REASONS).toContain(line.reason);
    expect(Number.isInteger(line.count) && line.count > 0).toBe(true);
  }
});

describe("the same message", () => {
  test("sent by ten calls at once is kept once and counted ten times", async () => {
    const feed = createFeed();
    const results = await Promise.all(Array.from({ length: 10 }, () => feed.send([basket()])));
    expect(results.filter((r) => r.accepted === 1)).toEqual([result(1, 0, 0)]);
    expect(results.filter((r) => r.accepted === 0)).toEqual(Array(9).fill(result(0, 1, 0)));
    expect(feed.items()).toHaveLength(1);
    expect(feed.item("event#003#1").count).toEqual({ N: "10" });
    expect(lines).toEqual([]);
  });

  test("copied ten times in one call is kept once and counted ten times", async () => {
    const feed = createFeed();
    expect(await feed.send(Array(10).fill(basket()))).toEqual(result(1, 9, 0));
    expect(feed.items()).toHaveLength(1);
    expect(feed.item("event#003#1").count).toEqual({ N: "10" });
  });

  test("keeps the times of its first reception", async () => {
    const feed = createFeed();
    feed.now = NOW + 1; // the expiry is in seconds, rounded up
    await feed.send([basket()]);
    const first = structuredClone(feed.item("event#003#1"));
    expect(first).toEqual({
      cycleIndex: { N: "1" }, id: { S: "event#003#1" }, body: { S: JSON.stringify(basket()) },
      receivedAt: { N: String(NOW + 1) }, expiresAt: { N: String(NOW / 1000 + 3_601) }, count: { N: "1" },
    });
    feed.now = NOW + 20_000;
    expect(await feed.send([basket()])).toEqual(result(0, 1, 0));
    expect(feed.item("event#003#1")).toEqual({ ...first, count: { N: "2" } });
  });

  test("is recognised with its fields in another order, and with unknown fields", async () => {
    const feed = createFeed();
    const reverse = (object) => Object.fromEntries(Object.entries(object).reverse());
    const { event, ...message } = basket();
    expect(await feed.send([
      basket(),
      reverse({ ...message, event: reverse(event) }),
      { ...message, note: "x", through: 16, event: { ...event, matchId: "x", descriptionFr: "x" } },
      official(),
      reverse(official()),
      { ...official(), rev: 2, event },
    ])).toEqual(result(2, 4, 0));
    expect(feed.items().map((item) => item.body.S)).toEqual([JSON.stringify(basket()), JSON.stringify(official())]);
  });
});

describe("a write", () => {
  test("is a single conditional update, without a read of the feed", async () => {
    const feed = createFeed();
    const inputs = [];
    feed.before = (operation, input) => { inputs.push([operation, input]); };
    await feed.send([basket()]);
    await feed.send([basket()], { isCatchUp: true });
    const update = {
      TableName: "Feed",
      Key: { cycleIndex: { N: "1" }, id: { S: "event#003#1" } },
      UpdateExpression:
        "SET body = :body, receivedAt = if_not_exists(receivedAt, :receivedAt), expiresAt = if_not_exists(expiresAt, :expiresAt) ADD #count :one",
      ConditionExpression: "attribute_not_exists(id) OR body = :body",
      ExpressionAttributeNames: { "#count": "count" },
      ExpressionAttributeValues: {
        ":body": { S: JSON.stringify(basket()) }, ":receivedAt": { N: String(NOW) },
        ":expiresAt": { N: String(NOW / 1000 + 3_600) }, ":one": { N: "1" },
      },
      ReturnValues: "ALL_OLD",
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    };
    const read = ["GetItem", { TableName: "State", Key: { pk: { S: "match#test" } } }];
    expect(inputs).toEqual([
      read, ["UpdateItem", update],
      read, ["UpdateItem", { ...update, ConditionExpression: "attribute_not_exists(id)" }],
    ]);
  });
});

describe("the form of a message", () => {
  const text = (length) => "x".repeat(length);
  // Accepted: the limits of each field. None of them is refused for another reason.
  test.each([
    ["at: 0", basket({}, { at: 0 })],
    ["rev: 1", basket({}, { rev: 1 })],
    ["rev: 99", basket({}, { rev: 99 })],
    ["sequence: 1", pause({ sequence: 1 })],
    ["sequence: 73", pause({ sequence: 73 })],
    ["through: 1", official({ through: 1 })],
    ["through: 73", official({ through: 73 })],
    ["corrections: 0", official({ corrections: 0 })],
    ["corrections: 73", official({ corrections: 73 })],
    ["period: 1", basket({ period: 1 })],
    ["period: 4", basket({ period: 4 })],
    ["gameClock: 00:00", basket({ gameClock: "00:00" })],
    ["a description of 1 character", basket({ descriptionEn: text(1) })],
    ["a description of 200 characters", basket({ descriptionEn: text(200) })],
    ...["shot_2pts", "shot_3pts", "free_throw"].map((type) => [type, basket({ type })]),
    ...["game_start", "period_start", "period_end", "game_end"].map((type) => [type, pause({ type })]),
  ])("accepts %s", async (_label, message) => {
    const feed = createFeed();
    expect(await feed.send([message])).toEqual(result(1, 0, 0));
    expect(JSON.parse(feed.items()[0].body.S)).toEqual(message);
  });

  test.each([
    ...[null, undefined, 1, "event", true, [], {}].map((message) => [`the message ${JSON.stringify(message)}`, message]),
    ["no kind", basket({}, { kind: undefined })],
    ["another kind", basket({}, { kind: "Event" })],
    ["an inherited name as a kind", basket({}, { kind: "constructor" })],
    ["no at", basket({}, { at: undefined })],
    ["at: -1", basket({}, { at: -1 })],
    ["at: 0.5", basket({}, { at: 0.5 })],
    ["at: a text", basket({}, { at: "3100" })],
    ["at: -1, for an official message", official({ at: -1 })],
    ["no rev", basket({}, { rev: undefined })],
    ["rev: 0", basket({}, { rev: 0 })],
    ["rev: 100", basket({}, { rev: 100 })],
    ["rev: 1.5", basket({}, { rev: 1.5 })],
    ["rev: a text", basket({}, { rev: "1" })],
    ["no event", { kind: "event", rev: 1, at: 0 }],
    ["event: null", { kind: "event", rev: 1, at: 0, event: null }],
    ["event: a text", { kind: "event", rev: 1, at: 0, event: "x" }],
    ["no sequence", basket({ sequence: undefined })],
    ["sequence: 3.5", basket({ sequence: 3.5 })],
    ["sequence: a text", basket({ sequence: "3" })],
    ["no through", official({ through: undefined })],
    ["through: 16.5", official({ through: 16.5 })],
    ["through: a text", official({ through: "16" })],
    ["no corrections", official({ corrections: undefined })],
    ["corrections: -1", official({ corrections: -1 })],
    ["corrections: 74", official({ corrections: 74 })],
    ["corrections: 0.5", official({ corrections: 0.5 })],
    ["no type", basket({ type: undefined })],
    ["another type", basket({ type: "dunk" })],
    ["an inherited name as a type", basket({ type: "__proto__" })],
    ["no period", basket({ period: undefined })],
    ["period: 0", basket({ period: 0 })],
    ["period: 5", basket({ period: 5 })],
    ["period: 1.5", basket({ period: 1.5 })],
    ["no gameClock", basket({ gameClock: undefined })],
    ...["8:35", "008:35", "08:5", "08:355", "08-35", "08:35\n", " 08:35", "aa:bb", ""].map((gameClock) =>
      [`gameClock: ${JSON.stringify(gameClock)}`, basket({ gameClock })]),
    ["gameClock: a number", basket({ gameClock: 835 })],
    ["no description", basket({ descriptionEn: undefined })],
    ["an empty description", basket({ descriptionEn: "" })],
    ["a description of 201 characters", basket({ descriptionEn: text(201) })],
    ["a description that is a list", basket({ descriptionEn: ["x"] })],
    ...["shot_2pts", "shot_3pts", "free_throw"].flatMap((type) => [
      [`${type} without a team`, basket({ type, teamId: undefined })],
      [`${type} without a player`, basket({ type, playerId: undefined })],
      [`${type} with neither`, basket({ type, teamId: undefined, playerId: undefined })],
    ]),
    ["a player that is not a text", basket({ playerId: 1 })],
    ...["game_start", "period_start", "period_end", "game_end"].flatMap((type) => [
      [`${type} with a team`, pause({ type, teamId: "team_aus" })],
      [`${type} with a player`, pause({ type, playerId: "player_kay" })],
      [`${type} with both`, pause({ type, teamId: "team_aus", playerId: "player_kay" })],
    ]),
    ["period_end with an empty team", pause({ teamId: null })],
  ])("refuses %s", async (_label, message) => {
    const feed = createFeed();
    expect(await feed.send([message])).toEqual(result(0, 0, 1));
    expect(feed.items()).toEqual([]);
    expect(logged()).toEqual([{ route: "ingest", reason: "malformed", count: 1 }]);
  });
});

describe("a message of a valid form is refused", () => {
  test.each([
    ["unknown_event", "sequence: 0", pause({ sequence: 0 })],
    ["unknown_event", "sequence: -1", pause({ sequence: -1 })],
    ["unknown_event", "sequence: 74", pause({ sequence: 74 })],
    ["unknown_event", "through: 0", official({ through: 0 })],
    ["unknown_event", "through: 74", official({ through: 74 })],
    ["unknown_player", "a player who is not in the match", basket({ playerId: "player_x" })],
    ["unknown_player", "a player of the other team", basket({ teamId: "team_fra" })],
    ["unknown_player", "an unknown team", basket({ teamId: "team_x" })],
    ...["__proto__", "constructor", "toString", ""].map((name) => ["unknown_player", `the player "${name}"`, basket({ playerId: name })]),
    ["unknown_player", "an inherited name for both", basket({ playerId: "__proto__", teamId: "__proto__" })],
    ["too_early", "more than one second ahead", basket({}, { at: ELAPSED + 1_001 })],
    ["too_early", "an official message more than one second ahead", official({ at: ELAPSED + 1_001 })],
  ])("%s: %s", async (reason, _label, message) => {
    const feed = createFeed();
    expect(await feed.send([message])).toEqual(result(0, 0, 1));
    expect(feed.items()).toEqual([]);
    expect(logged()).toEqual([{ route: "ingest", reason, count: 1 }]);
  });

  test("too_early only after 1,000 ms", async () => {
    expect(await createFeed().send([basket({}, { at: ELAPSED + 1_000 }), official({ at: ELAPSED + 1_000 })])).toEqual(result(2, 0, 0));
  });

  test("too_early from the start of the current loop, not of the first one", async () => {
    const feed = createFeed();
    feed.now = LOOP_1 + LOOP_MS + 2_100;
    expect(await feed.send([basket({}, { at: 3_100 }), basket({ sequence: 4 }, { at: 3_101 })], { cycleIndex: 2 })).toEqual(result(1, 0, 1));
  });

  test("for the first reason that applies", async () => {
    const early = { at: ELAPSED + 1_001 };
    const feed = createFeed();
    for (const [reason, message] of [
      ["malformed", basket({ period: 5, sequence: 74, playerId: "player_x" }, early)],
      ["unknown_event", basket({ sequence: 74, playerId: "player_x" }, early)],
      ["unknown_player", basket({ playerId: "player_x" }, early)],
      ["too_early", basket({}, early)],
    ]) {
      await feed.send([message]);
      expect(logged().at(-1).reason).toBe(reason);
    }
  });

  test("conflict: the first content and its count stay", async () => {
    const feed = createFeed();
    await feed.send([basket(), basket()]);
    const first = structuredClone(feed.item("event#003#1"));
    expect(await feed.send([basket({ descriptionEn: "Kay — dunk" })])).toEqual(result(0, 0, 1));
    expect(await feed.send([basket({}, { at: 3_101 })])).toEqual(result(0, 0, 1));
    expect(feed.items()).toEqual([first]);
    expect(logged()).toEqual(Array(2).fill({ route: "ingest", reason: "conflict", count: 1 }));
  });

  test("conflict inside a call: the first of the list is kept", async () => {
    const feed = createFeed();
    expect(await feed.send([basket({ descriptionEn: "first" }), basket({ descriptionEn: "second" })])).toEqual(result(1, 0, 1));
    expect(JSON.parse(feed.item("event#003#1").body.S).event.descriptionEn).toBe("first");
  });

  test("without stopping the others, and with one log per reason", async () => {
    const feed = createFeed();
    expect(await feed.send([
      basket(), basket({ sequence: 74 }), null, basket({ sequence: 4 }), basket({ playerId: "player_x" }), {}, official(),
    ])).toEqual(result(3, 0, 4));
    expect(feed.items().map((item) => item.id.S)).toEqual(["event#003#1", "event#004#1", "official#016"]);
    expect(logged()).toEqual([
      { route: "ingest", reason: "unknown_event", count: 1 },
      { route: "ingest", reason: "malformed", count: 2 },
      { route: "ingest", reason: "unknown_player", count: 1 },
    ]);
  });

  test("a version is another message", async () => {
    const feed = createFeed();
    expect(await feed.send([basket(), basket({ descriptionEn: "Kay — dunk" }, { rev: 2 })])).toEqual(result(2, 0, 0));
  });
});

describe("a catch-up", () => {
  test("ignores what is kept, keeps what is missing and refuses another content", async () => {
    const feed = createFeed();
    await feed.send([basket(), basket(), official()]);
    const before = structuredClone(feed.items());
    feed.now += 5_000;
    expect(await feed.send([basket(), official(), basket({ sequence: 4 })], { isCatchUp: true })).toEqual(result(1, 0, 0));
    expect(lines).toEqual([]);
    expect(await feed.send([basket({ descriptionEn: "other" })], { isCatchUp: true })).toEqual(result(0, 0, 1));
    expect(logged()).toEqual([{ route: "ingest", reason: "conflict", count: 1 }]);
    expect(feed.items().slice(0, 2)).toEqual(before);
    expect(feed.item("event#004#1")).toMatchObject({ count: { N: "1" }, receivedAt: { N: String(feed.now) } });
    expect(feed.items()).toHaveLength(3);
  });

  test.each([undefined, false, null, 1, "true", {}])("is not asked by isCatchUp: %j", async (isCatchUp) => {
    const feed = createFeed();
    await feed.send([basket()]);
    expect(await feed.send([basket()], { isCatchUp })).toEqual(result(0, 1, 0));
    expect(feed.item("event#003#1").count).toEqual({ N: "2" });
  });
});

describe("a whole call", () => {
  test.each([
    ["no input", undefined],
    ["null", null],
    ["no messages", { cycleIndex: 1 }],
    ["messages that are not a list", { cycleIndex: 1, messages: { length: 1, 0: basket() } }],
    ["more than 100 messages", { cycleIndex: 1, messages: Array(101).fill(basket()) }],
  ])("fails with %s, without a request", async (_label, input) => {
    for (const isFeedOn of [true, false]) {
      const feed = createFeed({ isFeedOn });
      await expect(feed.call(input)).rejects.toThrow(/^malformed$/);
      expect(feed.requests).toEqual([]);
    }
  });

  test("can have 100 messages, or none", async () => {
    expect(await createFeed().send(Array(100).fill(basket()))).toEqual(result(1, 99, 0));
    expect(await createFeed().send([])).toEqual(result(0, 0, 0));
    expect(await createFeed({ isFeedOn: false }).send([])).toEqual(result(0, 0, 0));
    expect(lines).toEqual([]);
  });

  test("is refused when the feed is off, without a request", async () => {
    const feed = createFeed({ isFeedOn: false, anchor: null });
    expect(await feed.send([basket(), null, official()])).toEqual(result(0, 0, 3));
    expect(feed.requests).toEqual([]);
    expect(logged()).toEqual([{ route: "ingest", reason: "feed_off", count: 3 }]);
  });

  test("fails without an anchor, and writes nothing", async () => {
    const feed = createFeed({ anchor: null });
    await expect(feed.send([basket()])).rejects.toThrow(/^anchor-missing$/);
    expect(feed.requests).toEqual(["GetItem"]);
  });

  test.each([0, 2, 1.5, "1", null, undefined])("is refused for the loop %j", async (cycleIndex) => {
    const feed = createFeed();
    expect(await feed.send([basket(), null], { cycleIndex })).toEqual(result(0, 0, 2));
    expect(feed.requests).toEqual(["GetItem"]);
    expect(logged()).toEqual([{ route: "ingest", reason: "wrong_loop", count: 2 }]);
  });

  test("belongs to its loop until the last millisecond", async () => {
    const feed = createFeed();
    feed.now = LOOP_1 + LOOP_MS - 1;
    expect(await feed.send([basket()])).toEqual(result(1, 0, 0));
    feed.now += 1;
    expect(await feed.send([basket()])).toEqual(result(0, 0, 1));
  });

  test("reads the anchor again every time", async () => {
    const feed = createFeed();
    await feed.send([basket()]);
    feed.setAnchor({ ...ANCHOR, baseStartedAt: { N: String(LOOP_1 - LOOP_MS) } });
    expect(await feed.send([basket()])).toEqual(result(0, 0, 1));
    expect(await feed.send([basket()], { cycleIndex: 2 })).toEqual(result(1, 0, 0));
  });

  test("takes its time before the first read", async () => {
    const feed = createFeed();
    feed.before = () => { feed.now += 5_000; }; // slow tables
    expect(await feed.send([basket({}, { at: ELAPSED + 1_001 }), basket()])).toEqual(result(1, 0, 1));
    expect(feed.item("event#003#1").receivedAt).toEqual({ N: String(NOW) });
  });

  test("writes the other messages when one write fails, then fails with its error", async () => {
    const feed = createFeed();
    const failure = Object.assign(new Error("x"), { name: "ThrottlingException" });
    feed.before = (_operation, input) => { if (input.Key.id?.S === "event#004#1") throw failure; };
    await expect(feed.send([basket(), basket({ sequence: 4 }), null, official()])).rejects.toBe(failure);
    expect(feed.items().map((item) => item.id.S)).toEqual(["event#003#1", "official#016"]);
    expect(logged()).toEqual([{ route: "ingest", reason: "malformed", count: 1 }]);
  });
});

describe("the scripted feed, with the half-time", () => {
  const TIMING = { lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 15_000 };
  const REAL_MATCH = SEED_EVENTS.map(({ descriptionFr: _descriptionFr, ...event }) => event);

  test.each([1, 2])("loop %i is received without a refusal, and gives the real match", async (cycleIndex) => {
    const feed = createFeed({ anchor: { ...ANCHOR, halfTimeMs: { N: "15000" } } });
    const startedAt = loopStartOf({ baseStartedAt: LOOP_1, ...TIMING }, cycleIndex);
    const sends = feedOf(cycleIndex, TIMING);
    const planned = new Set(sends.map(({ message }) => feedIdOf(message))).size;
    const repeats = sends.length - planned;
    expect(repeats).toBeGreaterThanOrEqual(2);

    const total = result(0, 0, 0);
    for (const { sentAt, message } of sends) {
      feed.now = startedAt + sentAt;
      const counts = await feed.send([json(message)], { cycleIndex });
      for (const key of Object.keys(total)) total[key] += counts[key];
    }
    expect(total).toEqual(result(planned, repeats, 0));
    expect(feed.items()).toHaveLength(planned);
    expect(JSON.stringify(mergeFeed(feed.items().map((item) => JSON.parse(item.body.S))))).toBe(JSON.stringify(REAL_MATCH));

    const before = structuredClone(feed.items());
    feed.now += 1_000;
    expect(await feed.send(sends.map(({ message }) => json(message)), { cycleIndex, isCatchUp: true })).toEqual(result(0, 0, 0));
    expect(feed.items()).toEqual(before);
    expect(lines).toEqual([]);
  });
});
