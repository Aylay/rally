// The feed as the room receives it: rally-ws, rally-feed and rally-ingest on the same tables, with a simulated clock.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SEED_EVENTS, feedIdOf, feedOf, loopMsOf, loopStartOf, mergeFeed, sequenceStartOf } from "../../../packages/engine/src/index.ts";
import { HALF_TIME_ANCHOR, createFeedWorld } from "./feed-world.mjs";
import { LOOP_1, START, createWorld } from "./world.mjs";

const TIMING = { baseStartedAt: LOOP_1, lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 15_000 };
const LOOP_MS = loopMsOf(TIMING);
const REAL_MATCH = SEED_EVENTS.map(({ descriptionFr: _descriptionFr, ...event }) => event);
const HALF_TIME_SEQUENCE = SEED_EVENTS.find(({ type, period }) => type === "period_end" && period === 2).sequence;
const TOKEN = "3b241101-e2bb-4255-8caf-4136c566a962";
const startOf = (loop) => loopStartOf(TIMING, loop);
/** The times at which the script sends something, from loop `first` to loop `last`. */
const sendTimes = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => first + i)
  .flatMap((loop) => [...new Set(feedOf(loop, TIMING).map(({ sentAt }) => startOf(loop) + sentAt))]);
const testError = () => Object.assign(new Error("conn-a Ada"), { name: "TestError" });

const basket = (sequence = 3) => ({
  kind: "event", rev: 1, at: 3_100,
  event: {
    sequence, type: "shot_2pts", period: 1, gameClock: "08:35", teamId: "team_aus", playerId: "player_kay", descriptionEn: "Kay — 2 pts",
  },
});
const official = { kind: "official", through: 16, corrections: 0, at: 8_000 };

let lines;
let worlds;
const logged = (route) => lines.map((line) => JSON.parse(line)).filter((line) => line.route === route);
const newWorld = (options) => {
  const world = createFeedWorld(options);
  worlds.push(world);
  return world;
};
beforeEach(() => {
  lines = [];
  worlds = [];
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, method).mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
  }
});
// After every test: known fields and reasons only in the logs, and only the planned fields in the messages.
afterEach(() => {
  vi.restoreAllMocks();
  const fields = {
    "push-failed": "error", "send-failed": "error", malformed: "count", conflict: "count", feed_off: "count", wrong_loop: "count",
    empty: "count", "anchor-missing": "count", duration: "count",
  };
  for (const line of lines) {
    expect(line).not.toMatch(/conn-|ada/i);
    const { reason, error } = JSON.parse(line);
    expect(Object.keys(JSON.parse(line))).toEqual(["route", "reason", fields[reason]]);
    expect(["ingest", "feed"]).toContain(JSON.parse(line).route);
    expect([undefined, "TestError", "LimitExceededException", "FunctionError"]).toContain(error);
  }
  const received = ["receivedAt", "count"];
  const forms = [["kind", "rev", "at", "event", ...received], ["kind", "through", "corrections", "at", ...received]].map(String);
  const checked = new Set(); // the same content is sent to several pages
  for (const { message } of worlds.flatMap(({ sent }) => sent)) {
    if (message.type === "feed_status") expect(Object.keys(message)).toEqual(["type", "status"]);
    if (message.type !== "feed") continue;
    expect(Object.keys(message)).toEqual(["type", "cycleIndex", "isSnapshot", "messages"]);
    for (const m of message.messages) checked.add(String(Object.keys(m)));
  }
  for (const form of checked) expect(forms).toContain(form);
});

/** What a page knows of a loop: for each id, the message with the highest count. Another loop is ignored. */
function pageOf(world, loop, ...connections) {
  const known = new Map();
  for (const { to, message } of world.sent) {
    if (!connections.includes(to) || message.type !== "feed" || message.cycleIndex !== loop) continue;
    for (const m of message.messages) {
      const id = feedIdOf(m);
      if (!(known.get(id)?.count >= m.count)) known.set(id, m);
    }
  }
  return [...known].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, m]) => m);
}
/** The same, as the table has it. */
const keptIn = (world, loop) => world.items(loop).sort((a, b) => (a.id.S < b.id.S ? -1 : 1))
  .map(({ body, receivedAt, count }) => ({ ...JSON.parse(body.S), receivedAt: Number(receivedAt.N), count: Number(count.N) }));

describe("a call of rally-ingest", () => {
  /** A room without a sender: the test calls rally-ingest itself. */
  async function room(...ids) {
    const world = newWorld({ now: START });
    world.startFeed = undefined;
    for (const id of ids) await world.connect(id);
    world.scans = 0;
    world.feed.onIngestRequest = (operation) => { if (operation === "Scan") world.scans++; };
    world.call = (messages, extra) => world.feed.ingest({ cycleIndex: 1, messages, ...extra });
    return world;
  }
  const push = (...messages) => ({ type: "feed", cycleIndex: 1, isSnapshot: false, messages });

  test("writes every message before it sends any", async () => {
    const world = await room("conn-a", "conn-b");
    const checked = [];
    world.beforePost = (id, { messages }) => {
      for (const m of messages) checked.push([id, world.tables.Feed.get(`1 ${feedIdOf(m)}`)?.count.N]);
    };
    await world.call([basket(), official]);
    expect(checked).toEqual([["conn-a", "1"], ["conn-a", "1"], ["conn-b", "1"], ["conn-b", "1"]]);
  });

  test("sends a single message to each connection: what is new and the copies, in order, without the refusals", async () => {
    const world = await room("conn-a", "conn-b");
    await world.call([basket()]);
    world.clear();
    world.now += 5_000;
    const answer = await world.call([official, basket(), null, basket(4), basket(), { ...official, corrections: 1 }]);
    expect(answer).toEqual({ accepted: 2, duplicates: 2, refused: 2, delivered: 2 });
    const expected = push(
      { ...official, receivedAt: START + 5_000, count: 1 }, { ...basket(), receivedAt: START, count: 2 },
      { ...basket(4), receivedAt: START + 5_000, count: 1 }, { ...basket(), receivedAt: START, count: 3 },
    );
    expect(world.sent).toEqual([{ to: "conn-a", message: expected }, { to: "conn-b", message: expected }]);
    expect(pageOf(world, 1, "conn-a")).toEqual(keptIn(world, 1));
  });

  test("ten copies at the same time: the page ends with a count of 10", async () => {
    const world = await room("conn-a");
    await Promise.all(Array.from({ length: 10 }, () => world.call([basket()])));
    expect(world.sent).toHaveLength(10);
    expect(pageOf(world, 1, "conn-a")).toEqual([{ ...basket(), receivedAt: START, count: 10 }]);
  });

  test("a catch-up only sends what was missing", async () => {
    const world = await room("conn-a");
    await world.call([basket()]);
    world.clear();
    expect(await world.call([basket(), official], { isCatchUp: true })).toMatchObject({ accepted: 1, delivered: 1 });
    expect(world.received("conn-a")).toEqual([push({ ...official, receivedAt: START, count: 1 })]);
  });

  test("skips a dead connection and one that fails: the others receive, and no departure is handled here", async () => {
    const world = await room("conn-a", "conn-b", "conn-c", "conn-d");
    await world.join("conn-b", "Ada", TOKEN);
    world.clear();
    world.dead.add("conn-b");
    world.broken.add("conn-c");
    const before = structuredClone([world.tables.Connections, world.tables.Names]);
    expect(await world.call([basket()])).toEqual({ accepted: 1, duplicates: 0, refused: 0, delivered: 2 });
    expect(world.sent.map(({ to }) => to)).toEqual(["conn-a", "conn-d"]);
    expect([world.tables.Connections, world.tables.Names]).toEqual(before);
    expect(world.tables.Connections.get("conn-b").name).toEqual({ S: "Ada" });
    expect(logged("ingest")).toEqual([{ route: "ingest", reason: "send-failed", error: "LimitExceededException" }]);
  });

  test("gives 0 when the room is read and nobody receives: empty, or only dead connections", async () => {
    const world = await room();
    expect((await world.call([basket()])).delivered).toBe(0);
    await world.connect("conn-a");
    world.dead.add("conn-a");
    expect((await world.call([basket()])).delivered).toBe(0);
    expect(world.scans).toBe(2);
    expect(lines).toEqual([]);
  });

  test.each([
    { label: "everything is refused", messages: [null, {}] },
    { label: "a catch-up brings nothing new", messages: [basket()], extra: { isCatchUp: true } },
    { label: "the list is empty", messages: [] },
    { label: "the loop is another one", messages: [basket()], extra: { cycleIndex: 2 } },
    { label: "the switch is off", messages: [basket()], isOff: true },
  ])("does not read the room when $label", async ({ messages, extra, isOff }) => {
    const world = await room("conn-a");
    await world.call([basket()]);
    world.clear();
    world.scans = 0;
    world.feed.isIngestOn = !isOff;
    expect(await world.call(messages, extra)).toMatchObject({ accepted: 0, duplicates: 0, delivered: null });
    expect(world.scans).toBe(0);
    expect(world.sent).toEqual([]);
  });

  test("does not fail when the room cannot be read: the messages are kept", async () => {
    const world = await room("conn-a");
    world.feed.onIngestRequest = (operation) => { if (operation === "Scan") throw testError(); };
    expect(await world.call([basket(), official])).toEqual({ accepted: 2, duplicates: 0, refused: 0, delivered: null });
    expect(world.items(1)).toHaveLength(2);
    expect(world.sent).toEqual([]);
    expect(logged("ingest")).toEqual([{ route: "ingest", reason: "push-failed", error: "TestError" }]);
  });

  test("sends what is written when a write fails, then fails. The same call again has the right counts", async () => {
    const world = await room("conn-a");
    const failure = testError();
    world.feed.onIngestRequest = (_operation, { Key }) => { if (Key?.id?.S === "event#004#1") throw failure; };
    const messages = [basket(), basket(4), official];
    await expect(world.call(messages)).rejects.toBe(failure);
    const kept = (message, count) => ({ ...message, receivedAt: START, count });
    expect(world.received("conn-a")).toEqual([push(kept(basket(), 1), kept(official, 1))]);
    world.clear();
    world.feed.onIngestRequest = undefined;
    expect(await world.call(messages)).toEqual({ accepted: 1, duplicates: 2, refused: 0, delivered: 1 });
    expect(world.received("conn-a")).toEqual([push(kept(basket(), 2), kept(basket(4), 1), kept(official, 2))]);
  });

  // The two orders in which a copy can cross the answer.
  test.each(["before", "after"])("a copy received just %s the answer to `watch` reads the loop is there once, with its count", async (moment) => {
    const world = await room("conn-a");
    await world.call([basket(), official]);
    await world.connect("conn-b");
    world[moment] = async (_operation, { TableName }) => { if (TableName === "Feed") await world.call([basket()]); };
    await world.watch("conn-b");
    // The copy was sent while the page was waiting for its answer.
    expect(world.received("conn-b").map(({ type, isSnapshot }) => [type, isSnapshot]))
      .toEqual([["feed_status", undefined], ["feed", false], ["feed", true]]);
    expect(pageOf(world, 1, "conn-b")).toEqual([
      { ...basket(), receivedAt: START, count: 2 }, { ...official, receivedAt: START, count: 1 },
    ]);
    // The broadcast and the answer have the same fields, in the same order.
    const [, pushed, answered] = world.received("conn-b");
    expect(Object.keys(answered.messages[0])).toEqual(Object.keys(pushed.messages[0]));
  });
});

/** Two pages follow a whole loop. One is cut for 10 s, then comes back with a new connection. */
async function playWithCut(loop, cutAt, latencyMs) {
  const world = newWorld({ now: startOf(loop), latencyMs });
  for (const id of ["conn-a", "conn-b"]) {
    await world.connect(id);
    await world.watch(id);
  }
  const cut = startOf(loop) + cutAt;
  world.at(cut, () => { world.dead.add("conn-b"); });
  world.at(cut + 5_000, () => world.disconnect("conn-b")); // noticed later
  world.at(cut + 10_000, async () => { await world.connect("conn-c"); await world.watch("conn-c"); });
  world.at(startOf(loop + 1) - 1, () => world.tables.State.delete("match#test")); // ends the run
  await world.until(world.runs[0]);
  expect(world.runs).toHaveLength(1);
  return world;
}

describe("a page that is cut for 10 seconds ends as the others", () => {
  const cuts = Array.from({ length: Math.ceil((LOOP_MS - 10_000) / 4_000) }, (_, i) => i * 4_000);

  test.each([
    { loop: 1, latencyMs: 0 }, { loop: 2, latencyMs: 0 }, { loop: 1, latencyMs: 700 }, { loop: 2, latencyMs: 700 },
  ])("loop $loop, cut every 4 seconds, calls of $latencyMs ms", async ({ loop, latencyMs }) => {
    let missed = 0;
    for (const cutAt of cuts) {
      const world = await playWithCut(loop, cutAt, latencyMs);
      const whole = pageOf(world, loop, "conn-a");
      expect(whole).toEqual(keptIn(world, loop));
      expect(whole.some(({ count }) => count > 1)).toBe(true);
      expect(pageOf(world, loop, "conn-b", "conn-c"), `cut at ${cutAt}`).toEqual(whole); // kept what it had
      expect(pageOf(world, loop, "conn-c"), `loaded again at ${cutAt}`).toEqual(whole);  // starts from nothing
      expect(JSON.stringify(mergeFeed(pageOf(world, loop, "conn-c")))).toBe(JSON.stringify(REAL_MATCH));
      expect(JSON.stringify(mergeFeed(whole))).toBe(JSON.stringify(REAL_MATCH));
      const pushes = (id) => world.received(id).filter(({ type, isSnapshot }) => type === "feed" && !isSnapshot).length;
      if (pushes("conn-b") + pushes("conn-c") < pushes("conn-a")) missed++;
    }
    expect(missed).toBeGreaterThan(cuts.length / 2); // the cuts did lose messages
  });
});

test("a page that never sends `watch` receives the same messages as before, plus `feed`", async () => {
  const steps = [
    [1_000, (w) => w.join("conn-a", "Ada", TOKEN)],
    [2_000, (w) => w.join("conn-b", "Grace", "3b241101-e2bb-4255-8caf-4136c566a963")],
    [3_000, (w) => w.pick("conn-a")],
    [4_000, (w) => w.pick("conn-b", { choice: "team_fra" })],
    [30_000, (w) => w.sync("conn-a")],
    [70_000, (w) => w.pick("conn-a")], // refused
    [90_000, (w) => w.sync("conn-a")],
  ];
  const before = createWorld({ anchor: HALF_TIME_ANCHOR }); // the switch is off
  before.now = startOf(1);
  for (const id of ["conn-a", "conn-b"]) await before.connect(id);
  for (const [ms, step] of steps) {
    before.now = startOf(1) + ms;
    await step(before);
  }

  const world = newWorld({ now: startOf(1) });
  for (const id of ["conn-a", "conn-b"]) await world.connect(id);
  await world.watch("conn-b");
  for (const [ms, step] of steps) world.at(startOf(1) + ms, () => step(world));
  world.at(startOf(2) - 1, () => world.tables.State.delete("match#test"));
  await world.until(world.runs[0]);

  const received = world.received("conn-a");
  expect(received.filter(({ type }) => type !== "feed")).toEqual(before.received("conn-a"));
  expect(new Set(before.received("conn-a").map(({ type }) => type)))
    .toEqual(new Set(["joined", "roster", "pick_ok", "picked", "standings", "pick_rejected"]));
  expect(received.some(({ type }) => type === "feed")).toBe(true);
  lines = lines.filter((line) => JSON.parse(line).route !== "pick"); // the refusal, once in each room
});

describe("an empty room", () => {
  /** The feed runs from the start of loop 1 for a single visitor, who leaves at `leftAt`. */
  async function visited(leftAt, options) {
    const world = newWorld({ now: startOf(1), ...options });
    await world.connect("conn-a");
    await world.watch("conn-a");
    world.at(leftAt, () => world.disconnect("conn-a"));
    return world;
  }
  const lastCall = (world) => world.feed.calls.at(-1).at;
  /** The first sending that finds nobody, then the first one 30 s later or more. */
  const plannedStop = (leftAt) => {
    const times = sendTimes(1, 3);
    const emptyAt = times.find((time) => time > leftAt);
    return { emptyAt, stopAt: times.find((time) => time >= emptyAt + 30_000) };
  };

  test("stops the feed at the first sending 30 s or more after the first empty one, whenever the visitor leaves", async () => {
    const stops = [];
    for (let ms = 1; ms < LOOP_MS; ms += 3_000) {
      const leftAt = startOf(1) + ms;
      const { emptyAt, stopAt } = plannedStop(leftAt);
      const world = await visited(leftAt);
      lines = [];
      await world.until(world.runs[0]);
      expect(lastCall(world), `left at ${ms}`).toBe(stopAt);
      expect(world.now).toBe(stopAt);
      expect(world.lease().until).toEqual({ N: "0" });
      const count = world.feed.calls.reduce((total, { messages }) => total + messages.length, 0);
      expect(logged("feed")).toEqual([{ route: "feed", reason: "empty", count }]);
      stops.push({ emptyAt, stopAt });
    }
    // Some of these absences contain the whole half-time, and others the end of the final break.
    const halfTime = [sequenceStartOf(TIMING, HALF_TIME_SEQUENCE), sequenceStartOf(TIMING, HALF_TIME_SEQUENCE + 1)].map((ms) => startOf(1) + ms);
    expect(stops.some(({ emptyAt, stopAt }) => emptyAt < halfTime[0] && stopAt > halfTime[1])).toBe(true);
    expect(stops.some(({ emptyAt, stopAt }) => emptyAt < startOf(2) && stopAt > startOf(2))).toBe(true);
  });

  test("a visitor who comes back after 25 s keeps the feed, and the next absence starts from zero", async () => {
    const leftAt = startOf(1) + 10_000;
    const { emptyAt } = plannedStop(leftAt);
    const world = await visited(leftAt);
    world.at(emptyAt + 25_000, () => world.connect("conn-b"));
    const leftAgain = emptyAt + 45_000;
    world.at(leftAgain, () => world.disconnect("conn-b"));
    await world.until(world.runs[0]);
    expect(lastCall(world)).toBe(plannedStop(leftAgain).stopAt);
    expect(logged("feed").map(({ reason }) => reason)).toEqual(["empty"]);
  });

  describe("an unknown answer changes nothing", () => {
    const failScans = (world, from, to) => {
      world.feed.onIngestRequest = (operation) => {
        if (operation === "Scan" && world.now >= from && world.now < to) throw testError();
      };
    };
    const failCalls = (world, from, to) => {
      world.feed.onCall = () => (world.now >= from && world.now < to ? "unreached" : undefined);
    };

    test.each([["a room that cannot be read", failScans], ["a call that fails", failCalls]])("%s is not an empty room", async (_label, fail) => {
      const world = await visited(startOf(1) + 10_000);
      fail(world, startOf(1) + 10_000, Infinity);
      world.at(startOf(2) - 1, () => world.tables.State.delete("match#test"));
      await world.until(world.runs[0]);
      expect(world.now).toBe(startOf(2)); // the whole loop
      expect(logged("feed").at(-1).reason).toBe("anchor-missing");
    });

    test.each([["a room that cannot be read", failScans], ["a call that fails", failCalls]])("%s is not a visitor either", async (_label, fail) => {
      const leftAt = startOf(1) + 10_000;
      const { emptyAt, stopAt } = plannedStop(leftAt);
      const world = await visited(leftAt);
      fail(world, emptyAt + 1, stopAt);
      await world.until(world.runs[0]);
      expect(lastCall(world)).toBe(stopAt);
      expect(logged("feed").at(-1).reason).toBe("empty");
    });
  });

  test("an active `watch` starts the feed again", async () => {
    const world = await visited(startOf(1) + 10_000);
    await world.until(world.runs[0]);
    await world.connect("conn-b");
    await world.watch("conn-b");
    expect(world.runs).toHaveLength(2);
    expect(world.received("conn-b")[0]).toEqual({ type: "feed_status", status: "on" });
    world.at(startOf(2) - 1, () => world.tables.State.delete("match#test"));
    await world.until(world.runs[1]);
    expect(pageOf(world, 1, "conn-b")).toEqual(keptIn(world, 1));
    expect(JSON.stringify(mergeFeed(pageOf(world, 1, "conn-b")))).toBe(JSON.stringify(REAL_MATCH));
  });
});
