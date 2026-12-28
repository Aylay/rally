// The `watch` message: which visitors start the feed, and what each one costs.
import { afterEach, describe, expect, test } from "vitest";
import { createLease } from "../src/feed/lease.mjs";
import { watchLogs } from "./logs.mjs";
import { LEASE_PK, START, createTables, createWorld } from "./world.mjs";

const MINUTE = 60_000;
const { logged } = watchLogs();
const worlds = [];
// After every test: a `watch` is never answered, and never writes the anchor.
afterEach(() => {
  for (const world of worlds.splice(0)) {
    expect(world.sent).toEqual([]);
    expect(world.tables.State.get("match#test")).toEqual(world.anchor);
  }
});

/** A room with one spectator, whose lease has these fields. `world.requests` lists those of the lease. */
async function room(fields, options) {
  const world = createWorld({ isFeedOn: true, ...options });
  worlds.push(world);
  world.anchor = structuredClone(world.tables.State.get("match#test"));
  await world.connect("c1");
  if (fields) world.tables.State.set(LEASE_PK, toItem(fields));
  world.requests = [];
  world.before = (operation, { TableName, UpdateExpression }) => {
    if (TableName === "State") world.requests.push(UpdateExpression ?? operation);
  };
  return world;
}
const toItem = ({ runId, ...times }) => ({
  pk: { S: LEASE_PK }, ...(runId && { runId: { S: runId } }),
  ...Object.fromEntries(Object.entries(times).map(([key, value]) => [key, { N: String(value) }])),
});
const lease = (world) => world.tables.State.get(LEASE_PK);
const READ = "GetItem", NOTE = "SET #activeAt = :now", TAKE = "SET #runId = :runId, #until = :until", GIVE_BACK = "SET #until = :until";

describe("an active visitor", () => {
  test("starts the feed, and holds the lease for it", async () => {
    const world = await room();
    expect(await world.watch("c1")).toEqual({ statusCode: 200 });
    expect(world.started).toEqual(["taken-1"]);
    expect(lease(world)).toEqual(toItem({ runId: "taken-1", until: START + 20_000, activeAt: START }));
    expect(world.requests).toEqual([READ, NOTE, TAKE]);
    expect(logged()).toEqual([]);
  });

  test("starts it once, with twenty others at the same instant", async () => {
    const world = await room();
    for (let i = 2; i <= 20; i++) await world.connect(`c${i}`);
    const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => world.watch(`c${i + 1}`)));
    expect(answers).toEqual(Array(20).fill({ statusCode: 200 }));
    expect(world.requests.filter((request) => request === TAKE)).toHaveLength(20); // all of them tried
    expect(world.started).toHaveLength(1);
    expect(lease(world).runId.S).toBe(world.started[0]);
    expect(logged()).toEqual([]);
  });

  test("starts nothing while the lease runs, and costs a single read", async () => {
    const world = await room({ runId: "other", until: START, activeAt: START - 1_000 });
    await world.watch("c1");
    expect(world.requests).toEqual([READ]);
    world.now = START + 1; // the lease is over
    await world.watch("c1");
    expect(world.started).toEqual(["taken-1"]);
  });

  test.each([
    { age: 59_999, isNoted: false }, { age: 60_000, isNoted: true }, { age: 20 * MINUTE, isNoted: true },
  ])("is noted after one minute: $age ms", async ({ age, isNoted }) => {
    const activeAt = START - age;
    const world = await room({ runId: "other", until: START + 5_000, activeAt });
    await world.watch("c1");
    expect(world.requests).toEqual(isNoted ? [READ, NOTE] : [READ]);
    expect(lease(world)).toEqual(toItem({ runId: "other", until: START + 5_000, activeAt: isNoted ? START : activeAt }));
    expect(world.started).toEqual([]);
  });

  test("starts the feed again after a long silence", async () => {
    const world = await room({ runId: "other", until: 0, activeAt: START - 60 * MINUTE });
    await world.watch("c1");
    expect(world.started).toHaveLength(1);
  });
});

describe("an inactive visitor", () => {
  test.each([
    { label: "14 min 59 s ago", activeAt: START - 15 * MINUTE + 1_000, isStarted: true },
    { label: "15 minutes ago, less one millisecond", activeAt: START - 15 * MINUTE + 1, isStarted: true },
    { label: "15 minutes ago", activeAt: START - 15 * MINUTE, isStarted: false },
  ])("starts the feed for the others only: last activity $label", async ({ activeAt, isStarted }) => {
    const world = await room({ runId: "other", until: 0, activeAt });
    await world.watch("c1", false);
    expect(world.requests).toEqual(isStarted ? [READ, TAKE] : [READ]);
    expect(world.started).toHaveLength(isStarted ? 1 : 0);
    expect(lease(world).activeAt).toEqual({ N: String(activeAt) }); // never noted
  });

  test("starts nothing when no activity is known", async () => {
    for (const fields of [undefined, { until: 0 }]) {
      const world = await room(fields);
      await world.watch("c1", false);
      expect(world.requests).toEqual([READ]);
      expect(world.started).toEqual([]);
    }
  });
});

test("with the switch off, the lease is neither read nor written", async () => {
  const world = await room(undefined, { isFeedOn: false });
  expect(await world.watch("c1")).toEqual({ statusCode: 200 });
  expect(world.requests).toEqual([]);
  expect(world.started).toEqual([]);
  expect(lease(world)).toBeUndefined();
  expect(logged()).toEqual([]);
});

test("a start that fails gives the lease back, and the next visitor starts the feed", async () => {
  const world = await room();
  world.startFeed = () => { throw Object.assign(new Error("taken-1"), { name: "TestError" }); };
  expect(await world.watch("c1")).toEqual({ statusCode: 200 });
  expect(world.requests).toEqual([READ, NOTE, TAKE, GIVE_BACK]);
  expect(lease(world).until).toEqual({ N: "0" });
  expect(logged()).toEqual([{ route: "watch", reason: "feed-start-failed", error: "TestError" }]);
  world.startFeed = undefined;
  await world.watch("c1");
  expect(world.started).toEqual(["taken-1", "taken-2"]);
  expect(lease(world)).toMatchObject({ runId: { S: "taken-2" }, until: { N: String(START + 20_000) } });
});

describe("a refused message", () => {
  test.each([
    ["no body", undefined],
    ["a body that is not JSON", "watch"],
    ["no loop", '{"action":"watch","isActive":true}'],
    ["a loop that is a text", '{"action":"watch","cycleIndex":"1","isActive":true}'],
    ["a loop that is not whole", '{"action":"watch","cycleIndex":1.5,"isActive":true}'],
    ["no activity", '{"action":"watch","cycleIndex":1}'],
    ["an activity that is a text", '{"action":"watch","cycleIndex":1,"isActive":"true"}'],
    ["an activity that is a number", '{"action":"watch","cycleIndex":1,"isActive":1}'],
    ["an activity that is null", '{"action":"watch","cycleIndex":1,"isActive":null}'],
    ["more than 512 bytes", JSON.stringify({ action: "watch", cycleIndex: 1, isActive: true, pad: "x".repeat(512) })],
  ])("malformed: %s", async (_label, body) => {
    const world = await room();
    expect(await world.rawWatch("c1", body)).toEqual({ statusCode: 200 });
    expect(world.requests).toEqual([]);
    expect(logged()).toEqual([{ route: "watch", reason: "malformed" }]);
  });

  test("unknown-connection: never connected, or expired", async () => {
    const world = await room();
    await world.watch("nobody");
    world.now = START + 130 * MINUTE;
    await world.watch("c1");
    expect(world.requests).toEqual([]);
    expect(logged()).toEqual(Array(2).fill({ route: "watch", reason: "unknown-connection" }));
  });
});

test("any loop number is accepted: it is only checked for its form", async () => {
  const world = await room();
  await world.rawWatch("c1", '{"action":"watch","cycleIndex":999,"isActive":true}');
  expect(world.started).toHaveLength(1);
});

describe("the requests of the lease", () => {
  const recorded = async (call) => {
    const requests = [];
    await call(createLease({ stateTable: "S", leasePk: "feed#x", send: async (...request) => { requests.push(request); return {}; } }));
    return requests;
  };
  const update = (UpdateExpression, ConditionExpression, names, ExpressionAttributeValues) => [["UpdateItem", {
    TableName: "S", Key: { pk: { S: "feed#x" } }, UpdateExpression, ...(ConditionExpression && { ConditionExpression }),
    ExpressionAttributeNames: Object.fromEntries(names.map((name) => [`#${name}`, name])),
    ExpressionAttributeValues, ReturnValues: "ALL_OLD",
  }]];
  const UNTIL = { N: "21000" };

  // Every name and every value is used: DynamoDB refuses the others.
  test("are single updates, with their conditions", async () => {
    expect(await recorded((l) => l.get())).toEqual([["GetItem", { TableName: "S", Key: { pk: { S: "feed#x" } }, ConsistentRead: true }]]);
    expect(await recorded((l) => l.noteActivity(1_000))).toEqual(update(NOTE, null, ["activeAt"], { ":now": { N: "1000" } }));
    expect(await recorded((l) => l.take("a", 1_000))).toEqual(update(
      TAKE, "attribute_not_exists(#until) OR #until < :now", ["runId", "until"], { ":runId": { S: "a" }, ":until": UNTIL, ":now": { N: "1000" } },
    ));
    expect(await recorded((l) => l.start("a", "b", 1_000))).toEqual(update(
      TAKE, "#runId = :given", ["runId", "until"], { ":given": { S: "a" }, ":runId": { S: "b" }, ":until": UNTIL },
    ));
    expect(await recorded((l) => l.renew("b", 1_000))).toEqual(update(
      GIVE_BACK, "#runId = :runId", ["runId", "until"], { ":runId": { S: "b" }, ":until": UNTIL },
    ));
    expect(await recorded((l) => l.release("b"))).toEqual(update(
      GIVE_BACK, "#runId = :runId", ["runId", "until"], { ":runId": { S: "b" }, ":until": { N: "0" } },
    ));
  });

  test("starting changes the id, so the same call works once", async () => {
    const { tables, send } = createTables();
    const own = createLease({ send, stateTable: "State", leasePk: LEASE_PK });
    await own.take("a", 1_000);
    expect((await own.start("a", "b", 2_000)).ok).toBe(true);
    expect((await own.start("a", "c", 2_000)).ok).toBe(false);
    expect((await own.renew("a", 3_000)).ok).toBe(false);
    expect((await own.release("a")).ok).toBe(false);
    expect(tables.State.get(LEASE_PK)).toEqual(toItem({ runId: "b", until: 22_000 }));
  });
});
