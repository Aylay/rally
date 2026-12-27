import { afterEach, describe, expect, test } from "vitest";
import { createStore } from "../src/ws/store.mjs";
import { watchLogs } from "./logs.mjs";
import { ANCHOR, createWorld } from "./world.mjs";

const TOKEN = "0b9f6a52-3c1d-4e8a-9f27-5d6c7b8a9e01";
const CAMPAIGN_ID = "cuppledown-halftime";
const Q1 = "pred_q1_leader", H1 = "pred_h1_topscorer";
const RIGHT = "player_ingles", WRONG = "player_mills";
const DAY = "2027-01-15"; // loop 1 starts at 07:59:45 UTC
// ms after the start of the loop
const OPEN = 24_000, RESOLVED = 45_000, PAUSE = 109_500;
const { logged } = watchLogs();

const worlds = [];
/** A room at the opening of the sponsor's prediction. `players`: connection → nickname, or null. */
async function room(players, options) {
  const world = createWorld(options);
  worlds.push(world);
  world.goTo(OPEN);
  for (const [id, name] of Object.entries(players)) {
    await world.connect(id);
    if (name) await world.legacyJoin(id, name);
  }
  world.clear();
  return world;
}

// After every test, whatever it did: the counters never hold anything else.
afterEach(() => {
  for (const world of worlds.splice(0)) {
    for (const item of world.tables.Stats.values()) {
      const others = Object.keys(item).filter((key) =>
        !["campaignId", "day", "views", "players", "entries", "correct", "lastLoop"].includes(key));
      expect(others).toEqual([]);
      expect(item.campaignId).toEqual({ S: CAMPAIGN_ID });
      expect(item.day.S).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      for (const key of ["views", "players", "entries", "correct", "lastLoop"]) if (item[key]) expect(item[key].N).toMatch(/^\d+$/);
    }
  }
});

/** The counters as `{ day: { views, ... } }`. */
const stats = (world) => Object.fromEntries([...world.tables.Stats.values()].map(({ campaignId, day, ...counters }) =>
  [day.S, Object.fromEntries(Object.entries(counters).map(([key, value]) => [key, Number(value.N)]))]));
const answer = (world, id, choice, cycleIndex = 1) => world.pick(id, { predictionId: H1, choice, cycleIndex });
/** Records the writes, as "operation table". */
function recordWrites(world) {
  const writes = [];
  world.before = (operation, { TableName }) => {
    if (!["GetItem", "Scan", "Query"].includes(operation)) writes.push(`${operation} ${TableName}`);
  };
  return writes;
}

describe("a complete loop", () => {
  test("counts the views, the players, the entries and the right answers", async () => {
    const world = await room({ c1: "Ada", c2: "Bob", c3: null, c4: null, c5: "Dan", c6: "Eve", c7: "Idle" });
    world.goTo(3_000);
    await world.pick("c6"); // another prediction: Eve does not count
    world.goTo(OPEN);
    for (const id of ["c1", "c2", "c2", "c3", "c4"]) await world.seen(id);
    expect(stats(world)).toEqual({ [DAY]: { views: 4 } });

    await world.legacyJoin("c4", "Cat"); // takes a nickname, then sends it again
    await world.seen("c4");
    expect(stats(world)).toEqual({ [DAY]: { views: 4 } });

    await answer(world, "c1", RIGHT);
    await answer(world, "c2", WRONG);
    await answer(world, "c5", RIGHT); // without `seen`
    world.goTo(RESOLVED);
    await world.sync("c3");
    // Ada, Bob, Cat and Dan. Ada, Bob and Dan answered. Ada and Dan are right.
    expect([...world.tables.Stats.values()]).toEqual([{
      campaignId: { S: "cuppledown-halftime" }, day: { S: "2027-01-15" },
      views: { N: "4" }, players: { N: "4" }, entries: { N: "3" }, correct: { N: "2" }, lastLoop: { N: "1" },
    }]);
    expect(logged()).toEqual([]);
  });

  test("the mark of a player changes neither their choices nor their writes", async () => {
    const world = await room({ c1: "Ada" });
    await answer(world, "c1", RIGHT);
    const [before] = [...world.tables.Picks.values()].map((item) => structuredClone(item));
    await world.seen("c1");
    expect([...world.tables.Picks.values()]).toEqual([{ ...before, seen: { N: "1" } }]);
    expect(before.writes).toEqual({ N: "1" });
  });

  test("the mark expires like the picks, and leaves the ten writes to the player", async () => {
    const world = await room({ c1: "Ada" });
    await world.seen("c1");
    const [{ playerId, ...mark }] = world.tables.Picks.values();
    // 08:00:09 UTC, one hour later.
    expect(mark).toEqual({ cycleIndex: { N: "1" }, seen: { N: "1" }, expiresAt: { N: "1800003609" } });
    for (let i = 1; i <= 10; i++) await answer(world, "c1", RIGHT);
    expect(world.received("c1").filter(({ type }) => type === "pick_ok")).toHaveLength(10);
    await answer(world, "c1", WRONG);
    expect(world.received("c1").at(-1)).toMatchObject({ type: "pick_rejected", reason: "rate_limited", kept: RIGHT });
  });
});

describe("seen: what is ignored", () => {
  test.each([
    { seq: 16, counted: false }, { seq: 17, counted: true }, { seq: 31, counted: true }, { seq: 32, counted: false },
  ])("at sequence $seq, counted: $counted", async ({ seq, counted }) => {
    const world = await room({ c1: "Ada" });
    for (const ms of [(seq - 1) * 1_500, seq * 1_500 - 1]) { // its first and its last millisecond
      world.goTo(ms);
      await world.seen("c1");
    }
    expect(stats(world)).toEqual(counted ? { [DAY]: { views: 1 } } : {});
    expect(world.tables.Picks.size).toBe(counted ? 1 : 0);
    expect(world.tables.Connections.get("c1").seenCycle).toEqual(counted ? { N: "1" } : undefined);
    expect(world.sent).toEqual([]);
    expect(logged()).toEqual(counted ? [] : Array(2).fill({ route: "seen", reason: "not_open" }));
  });

  test.each([
    { label: "of the previous loop", id: "c1", body: '{"action":"seen","cycleIndex":1}', reason: "wrong_cycle" },
    { label: "of the next loop", id: "c1", body: '{"action":"seen","cycleIndex":3}', reason: "wrong_cycle" },
    { label: "of an unknown connection", id: "nobody", body: '{"action":"seen","cycleIndex":2}', reason: "unknown-connection" },
    { label: "without a body", id: "c1", body: undefined, reason: "malformed" },
    { label: "unreadable", id: "c1", body: "{", reason: "malformed" },
    { label: "without a loop", id: "c1", body: '{"action":"seen"}', reason: "malformed" },
    { label: "with a loop that is a text", id: "c1", body: '{"action":"seen","cycleIndex":"2"}', reason: "malformed" },
    { label: "with a loop that is not whole", id: "c1", body: '{"action":"seen","cycleIndex":2.5}', reason: "malformed" },
    { label: "over 512 bytes", id: "c1", body: JSON.stringify({ action: "seen", cycleIndex: 2, pad: "x".repeat(512) }), reason: "malformed" },
  ])("a message $label", async ({ id, body, reason }) => {
    const world = await room({ c1: "Ada" });
    world.goTo(OPEN, 2);
    const writes = recordWrites(world);
    expect(await world.rawSeen(id, body)).toEqual({ statusCode: 200 });
    expect(writes).toEqual([]);
    expect(world.sent).toEqual([]);
    expect(logged()).toEqual([{ route: "seen", reason }]);
  });

  test("an expired connection", async () => {
    const world = await room({ c1: "Ada" });
    world.goTo(OPEN, 64); // more than 2 h 10 later
    const writes = recordWrites(world);
    await world.seen("c1", 64);
    expect(writes).toEqual([]);
    expect(logged()).toEqual([{ route: "seen", reason: "unknown-connection" }]);
  });

  test("a connection that closes meanwhile is not created again, and is not a view", async () => {
    const world = await room({ c1: null });
    world.before = (operation) => { if (operation === "UpdateItem") world.tables.Connections.delete("c1"); };
    await world.seen("c1");
    expect(world.tables.Connections.size).toBe(0);
    expect(stats(world)).toEqual({});
  });
});

describe("seen: once per connection and per loop", () => {
  test("even when it is sent twice at the same time", async () => {
    const world = await room({ c1: null });
    await Promise.all([world.seen("c1"), world.seen("c1")]);
    expect(stats(world)).toEqual({ [DAY]: { views: 1 } });
  });

  test("and again in the next loop", async () => {
    const world = await room({ c1: null });
    await world.seen("c1", 1);
    world.goTo(OPEN, 2);
    await world.seen("c1", 2);
    expect(stats(world)).toEqual({ [DAY]: { views: 2 } });
  });
});

describe("the standings", () => {
  test("forget a player who only saw the prediction and left, who still counts", async () => {
    const world = await room({ c1: "Ada", c2: null });
    await world.seen("c1");
    await world.disconnect("c1");
    world.goTo(RESOLVED);
    world.clear();
    await world.sync("c2");
    const [{ message }] = world.sent;
    expect(message.rows.map((row) => row.name).sort()).toEqual(["Chalk", "Flip", "Rebel"]);
    expect(message.picks).toEqual({});
    expect(stats(world)).toEqual({ [DAY]: { views: 1, players: 1, entries: 0, correct: 0, lastLoop: 1 } });
  });

  test("are the same with and without the marks", async () => {
    async function play(withSeen) {
      const world = await room({ c1: "Ada", c2: "Bob", c3: "Cat", c4: "Dan", c5: null });
      if (withSeen) for (const id of ["c1", "c2", "c3", "c4", "c5"]) await world.seen(id);
      await answer(world, "c1", RIGHT);
      await answer(world, "c2", WRONG);
      await world.disconnect("c2"); // answered, then left
      await world.disconnect("c3"); // left without an answer
      world.clear();
      for (const ms of [OPEN, 34_500, RESOLVED, PAUSE]) {
        world.goTo(ms);
        await world.sync("c5");
        await world.sync("c4");
      }
      return world;
    }
    const marked = await play(true), unmarked = await play(false);
    expect([marked, unmarked].map((world) => [...world.tables.Picks.values()].filter((item) => item.seen).length)).toEqual([4, 0]);
    expect(marked.sent).toHaveLength(8);
    expect(marked.sent).toEqual(unmarked.sent);
    const humans = marked.sent.at(-1).message.rows.filter((row) => !row.isBot).map((row) => `${row.name} ${row.points}`);
    expect(humans).toEqual(["Ada 10", "Bob 0", "Dan 0"]);
  });
});

describe("the count of the loop", () => {
  /** Ada is right, Bob is wrong, c3 watches. */
  async function answered(options) {
    const world = await room({ c1: "Ada", c2: "Bob", c3: null }, options);
    await answer(world, "c1", RIGHT);
    await answer(world, "c2", WRONG);
    world.clear();
    return world;
  }
  const counted = { players: 2, entries: 2, correct: 1, lastLoop: 1 };

  test("waits for the result, then is made once by simultaneous requests", async () => {
    const world = await answered();
    world.goTo(RESOLVED - 1); // sequence 30
    await world.sync("c3");
    expect(stats(world)).toEqual({});
    world.goTo(RESOLVED); // sequence 31
    const writes = recordWrites(world);
    await Promise.all([world.sync("c1"), world.sync("c3")]);
    expect(writes).toEqual(["UpdateItem Stats", "UpdateItem Stats"]); // the condition decides
    expect(stats(world)).toEqual({ [DAY]: counted });
    expect(logged()).toEqual([]);
  });

  test("is not tried again by the same instance", async () => {
    const world = await answered();
    world.goTo(RESOLVED);
    await world.sync("c3");
    const writes = recordWrites(world);
    await world.sync("c3");
    world.goTo(PAUSE);
    await world.sync("c1");
    expect(writes).toEqual([]);
    expect(stats(world)).toEqual({ [DAY]: counted });
  });

  test("can be made during the break, and the next loop is added", async () => {
    const world = await answered();
    world.goTo(PAUSE);
    await world.sync("c3");
    expect(stats(world)).toEqual({ [DAY]: counted });
    world.goTo(OPEN, 2);
    await answer(world, "c1", RIGHT, 2);
    world.goTo(RESOLVED, 2);
    await world.sync("c3");
    expect(stats(world)).toEqual({ [DAY]: { players: 3, entries: 3, correct: 2, lastLoop: 2 } });
  });

  test("comes after the standings, without another read", async () => {
    const world = await answered();
    world.goTo(RESOLVED);
    const steps = [];
    world.before = (operation, { TableName }) => { steps.push(`${operation} ${TableName}, ${world.sent.length} sent`); };
    await world.sync("c3");
    expect(steps).toEqual([
      "GetItem Connections, 0 sent", "Query Picks, 0 sent", "Scan Connections, 0 sent", "UpdateItem Stats, 1 sent",
    ]);
  });

  test("writes nothing without any player", async () => {
    const world = await room({ c1: "Ada", c2: null });
    world.goTo(RESOLVED);
    const writes = recordWrites(world);
    await world.sync("c2");
    expect(writes).toEqual([]);
    expect(world.sent).toHaveLength(1);
  });

  test("a table that fails disturbs nothing, and the next request counts", async () => {
    const world = await answered();
    world.goTo(RESOLVED);
    world.before = (operation, { TableName }) => {
      if (TableName === "Stats") throw Object.assign(new Error("Ada, c3"), { name: "TestError" });
    };
    expect(await world.sync("c3")).toEqual({ statusCode: 200 });
    expect(world.sent.map(({ to, message }) => [to, message.type])).toEqual([["c3", "standings"]]);
    expect(logged()).toEqual([{ route: "sync", reason: "stats-failed", error: "TestError" }]);
    expect(stats(world)).toEqual({});
    world.before = undefined;
    await world.sync("c3");
    expect(stats(world)).toEqual({ [DAY]: counted });
  });

  test("a view that cannot be counted still marks the player", async () => {
    const world = await room({ c1: "Ada" });
    world.before = (operation, { TableName }) => {
      if (TableName === "Stats") throw Object.assign(new Error("Ada, c1"), { name: "TestError" });
    };
    expect(await world.seen("c1")).toEqual({ statusCode: 200 });
    expect(world.sent).toEqual([]);
    expect(logged()).toEqual([{ route: "seen", reason: "stats-failed", error: "TestError" }]);
    expect([...world.tables.Picks.values()].map((item) => item.seen)).toEqual([{ N: "1" }]);
  });
});

describe("the day", () => {
  test.each([
    // The prediction opens 24 s after the start of the loop, and its result comes 21 s later.
    { label: "opens at 23:59:50, with its result the next day", start: "2027-01-07T23:59:26Z", day: "2027-01-07" },
    { label: "opens at midnight, in a loop started the day before", start: "2027-01-07T23:59:36Z", day: "2027-01-08" },
  ])("is a single one when the prediction $label", async ({ start, day }) => {
    const startedAt = Date.parse(start);
    const world = createWorld({ anchor: { ...ANCHOR, baseStartedAt: { N: String(startedAt) } } });
    worlds.push(world);
    world.now = startedAt + OPEN;
    await world.connect("c1");
    await world.join("c1", "Ada", TOKEN);
    await world.connect("c2");
    await world.seen("c1");
    await answer(world, "c1", RIGHT);
    world.now = startedAt + RESOLVED;
    await world.seen("c2");
    await world.sync("c2");
    expect(stats(world)).toEqual({ [day]: { views: 2, players: 1, entries: 1, correct: 1, lastLoop: 1 } });
  });
});

describe("without a campaign", () => {
  const campaign = { id: CAMPAIGN_ID, predictionId: H1, isActive: true };
  test.each([
    { label: "off", campaign: { ...campaign, isActive: false } },
    { label: "over", campaign: { ...campaign, endsAt: "2027-01-15T07:59:45Z" } }, // the start of the loop
    { label: "missing", campaign: null },
  ])("nothing is written when it is $label", async ({ campaign }) => {
    const world = await room({ c1: "Ada", c2: null }, { campaign });
    await answer(world, "c1", RIGHT);
    world.clear();
    const writes = recordWrites(world);
    await world.seen("c1");
    await world.seen("c2");
    expect(world.sent).toEqual([]);
    world.goTo(RESOLVED);
    await world.sync("c2");
    expect(writes).toEqual([]);
    expect(world.sent.map(({ message }) => message.type)).toEqual(["standings"]);
    expect(logged()).toEqual([]);
  });

  test("the prediction is the one of the campaign", async () => {
    const world = await room({ c1: "Ada" }, { campaign: { ...campaign, predictionId: Q1 } });
    world.goTo(3_000);
    await world.seen("c1");
    await world.pick("c1");
    world.goTo(22_500);
    await world.sync("c1");
    expect(stats(world)).toEqual({ [DAY]: { views: 1, players: 1, entries: 1, correct: 1, lastLoop: 1 } });
  });
});

test("the requests of the counters", async () => {
  const requests = [];
  const store = createStore({
    connectionsTable: "C", picksTable: "P", statsTable: "T", send: async (...request) => { requests.push(request); return {}; },
  });
  await store.markConnectionSeen("c1", 7);
  await store.markPlayerSeen(7, "p1", 2001);
  await store.addView("x", "2027-01-07");
  await store.addLoop("x", "2027-01-07", 7, { players: 3, entries: 2, correct: 1 });
  expect(requests).toEqual([
    ["UpdateItem", {
      TableName: "C",
      Key: { connectionId: { S: "c1" } },
      UpdateExpression: "SET seenCycle = :cycleIndex",
      ConditionExpression: "attribute_exists(connectionId) AND attribute_not_exists(seenCycle) OR seenCycle < :cycleIndex",
      ExpressionAttributeValues: { ":cycleIndex": { N: "7" } },
    }],
    ["UpdateItem", {
      TableName: "P",
      Key: { cycleIndex: { N: "7" }, playerId: { S: "p1" } },
      UpdateExpression: "SET seen = :seen, expiresAt = :expiresAt",
      ExpressionAttributeValues: { ":seen": { N: "1" }, ":expiresAt": { N: "3" } },
    }],
    ["UpdateItem", {
      TableName: "T",
      Key: { campaignId: { S: "x" }, day: { S: "2027-01-07" } },
      UpdateExpression: "ADD #views :one",
      ExpressionAttributeNames: { "#views": "views" }, // VIEWS is reserved by DynamoDB
      ExpressionAttributeValues: { ":one": { N: "1" } },
    }],
    ["UpdateItem", {
      TableName: "T",
      Key: { campaignId: { S: "x" }, day: { S: "2027-01-07" } },
      UpdateExpression: "SET lastLoop = :cycleIndex ADD players :players, entries :entries, correct :correct",
      ConditionExpression: "attribute_not_exists(lastLoop) OR lastLoop < :cycleIndex",
      ExpressionAttributeValues: {
        ":cycleIndex": { N: "7" }, ":players": { N: "3" }, ":entries": { N: "2" }, ":correct": { N: "1" },
      },
    }],
  ]);
});
