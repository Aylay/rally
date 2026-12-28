// rally-feed on the tables in memory, with the real rally-ws before it and the real rally-ingest after it.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { SEED_EVENTS, feedIdOf, feedOf, loopStartOf, mergeFeed } from "../../../packages/engine/src/index.ts";
import { switchHalfTime } from "../scripts/half-time.mjs";
import { HALF_TIME_ANCHOR, createFeedWorld } from "./feed-world.mjs";
import { ANCHOR, LOOP_1, allMessages } from "./world.mjs";

const MINUTE = 60_000;
const TIMING = { baseStartedAt: LOOP_1, lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 15_000 };
const REAL_MATCH = SEED_EVENTS.map(({ descriptionFr: _descriptionFr, ...event }) => event);
const STOPS = ["lease-lost", "idle", "duration", "refused", "anchor-missing"];

const startOf = (loop, timing = TIMING) => loopStartOf(timing, loop);
const lastSentAt = (loop) => startOf(loop) + feedOf(loop, TIMING).at(-1).sentAt;
const n = (value) => ({ N: String(value) });
/** Every reception of the calls, one per copy. */
const receptions = (calls) => calls.flatMap(({ at, cycleIndex, isCatchUp, messages }) =>
  messages.map((message) => ({ at, cycleIndex, isCatchUp, id: feedIdOf(message) })));
/** What the script sends in a loop, at its real time, from `from` on. */
const planned = (loop, from = 0) => feedOf(loop, TIMING)
  .map(({ sentAt, message }) => ({ at: startOf(loop) + sentAt, cycleIndex: loop, isCatchUp: false, id: feedIdOf(message) }))
  .filter(({ at }) => at > from);
const matchOf = (items) => mergeFeed(items.map((item) => JSON.parse(item.body.S)));
const countsOf = (items) => Object.fromEntries(items.map((item) => [item.id.S, Number(item.count.N)]));

let lines;
const logged = (route = "feed") => lines.map((line) => JSON.parse(line)).filter((line) => line.route === route);
const stopped = (reason, count = expect.any(Number)) => ({ route: "feed", reason, count });
beforeEach(() => {
  lines = [];
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, method).mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
  }
});
// After every test: known fields with known values only, and nothing that names a run.
afterEach(() => {
  vi.restoreAllMocks();
  for (const line of lines) expect(line).not.toMatch(/run-|taken-|runId|visitor/);
  for (const line of logged()) {
    if (STOPS.includes(line.reason)) {
      expect(Object.keys(line)).toEqual(["route", "reason", "count"]);
      expect(Number.isInteger(line.count) && line.count >= 0).toBe(true);
    } else {
      expect(Object.keys(line)).toEqual(["route", "reason", "error"]);
      expect(["renew-failed", "send-failed"]).toContain(line.reason);
      expect(["TestError", "FunctionError"]).toContain(line.error);
    }
  }
  // A visitor who only watches is told about the feed, and nothing else.
  for (const message of allMessages.splice(0)) expect(["feed", "feed_status"]).toContain(JSON.parse(message).type);
});

/** Ends the run where a loop starts: it finds no anchor there. */
const endAt = (world, loopStart) => world.at(loopStart - 1, () => world.tables.State.delete("match#test"));

/** Plays from now to the end of the loop. */
async function playLoop(world, loop) {
  const { run } = await world.start();
  endAt(world, startOf(loop + 1));
  await world.until(run);
}

describe("a loop", () => {
  test.each([1, 2])("%i, from its start: every message arrives at its time, and gives the real match", async (loop) => {
    const world = createFeedWorld({ now: startOf(loop) });
    await playLoop(world, loop);
    expect(receptions(world.feed.calls)).toEqual(planned(loop));
    const items = world.items(loop);
    expect(items.reduce((total, item) => total + Number(item.count.N), 0)).toBe(feedOf(loop, TIMING).length);
    expect(JSON.stringify(matchOf(items))).toBe(JSON.stringify(REAL_MATCH));
    expect(logged("ingest")).toEqual([]);
  });

  test("without the half-time gives the real match too", async () => {
    const world = createFeedWorld({ now: startOf(1), anchor: ANCHOR });
    const { run } = await world.start();
    endAt(world, startOf(1) + 124_500);
    await world.until(run);
    expect(JSON.stringify(matchOf(world.items(1)))).toBe(JSON.stringify(REAL_MATCH));
  });

  test("from its middle: one call for the past, then the rest at its time", async () => {
    const now = startOf(1) + 60_000;
    const world = createFeedWorld({ now });
    await playLoop(world, 1);
    const [first, ...others] = world.feed.calls;
    const past = feedOf(1, TIMING).filter(({ sentAt }) => sentAt <= 60_000);
    expect(first).toMatchObject({ at: now, isCatchUp: true });
    expect(first.messages.map(feedIdOf)).toEqual(past.map(({ message }) => feedIdOf(message)));
    expect(receptions(others)).toEqual(planned(1, now));
    expect(JSON.stringify(matchOf(world.items(1)))).toBe(JSON.stringify(REAL_MATCH));
  });

  test("a new run does not count again what was kept", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    const { run: first } = await world.start();
    world.at(startOf(1) + 50_000, () => { world.feed.isIngestOn = false; });
    await world.until(first);
    const kept = countsOf(world.items());
    const keptAt = structuredClone(world.items());
    expect(Object.keys(kept).length).toBeGreaterThan(20);

    world.feed.isIngestOn = true;
    world.now = startOf(1) + 80_000;
    const calls = world.feed.calls.length;
    const { run: second } = await world.start();
    await new Promise(setImmediate);
    const catchUp = world.feed.calls[calls];
    expect(catchUp).toMatchObject({ at: world.now, isCatchUp: true, answer: { duplicates: 0, refused: 0 } });
    expect(catchUp.messages.length).toBeGreaterThan(Object.keys(kept).length);
    expect(world.items().slice(0, keptAt.length)).toEqual(keptAt);

    endAt(world, startOf(2));
    await world.until(second);
    // Only the copies that the script sends after the new start are added.
    const later = planned(1, startOf(1) + 80_000).map(({ id }) => id);
    const after = countsOf(world.items(1));
    for (const [id, count] of Object.entries(kept)) expect(after[id], id).toBe(count + later.filter((other) => other === id).length);
    expect(JSON.stringify(matchOf(world.items(1)))).toBe(JSON.stringify(REAL_MATCH));
  });

  test("never has more messages than rally-ingest accepts in a call", () => {
    for (let loop = 1; loop <= 2_000; loop++) expect(feedOf(loop, TIMING).length).toBeLessThanOrEqual(100);
  });

  test("loses nothing when every call takes 700 ms", async () => {
    const world = createFeedWorld({ now: startOf(1), latencyMs: 700 });
    await playLoop(world, 1);
    const { calls } = world.feed;
    const received = receptions(calls);
    expect(received.map(({ id }) => id)).toEqual(planned(1).map(({ id }) => id));
    expect(received.every(({ isCatchUp }) => !isCatchUp)).toBe(true);
    // At most one call of delay before a message leaves, and half a call until it arrives.
    planned(1).forEach(({ at }, i) => {
      expect(received[i].at - at).toBeGreaterThanOrEqual(350);
      expect(received[i].at - at).toBeLessThanOrEqual(1_050);
    });
    expect(calls.some(({ messages }) => messages.length > 1)).toBe(true);
    expect(JSON.stringify(matchOf(world.items(1)))).toBe(JSON.stringify(REAL_MATCH));
  });
});

describe("the duration", () => {
  test("ends the run after the last message of a loop, with every loop before it complete", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    await world.until((await world.start()).run);
    expect(world.now).toBe(lastSentAt(5)); // 9 min 18 s at the start of loop 5
    for (const loop of [1, 2, 3, 4, 5]) {
      expect(receptions(world.feed.calls).filter(({ cycleIndex }) => cycleIndex === loop)).toEqual(planned(loop));
      expect(JSON.stringify(matchOf(world.items(loop)))).toBe(JSON.stringify(REAL_MATCH));
    }
    expect(world.items()).toHaveLength([1, 2, 3, 4, 5].reduce((total, loop) => total + world.items(loop).length, 0));
    const sent = [1, 2, 3, 4, 5].reduce((total, loop) => total + feedOf(loop, TIMING).length, 0);
    expect(logged()).toEqual([stopped("duration", sent)]);
    expect(world.lease().until).toEqual(n(0));
  });

  test("is checked at 10 minutes, not one millisecond earlier, and never exceeds 12 min 25 s", async () => {
    const longest = [];
    for (let loop = 6; loop <= 25; loop++) {
      const exact = createFeedWorld({ now: lastSentAt(loop) - 10 * MINUTE });
      await exact.until((await exact.start()).run);
      expect(exact.now).toBe(lastSentAt(loop));

      const startedAt = lastSentAt(loop) - 10 * MINUTE + 1;
      const short = createFeedWorld({ now: startedAt });
      await short.until((await short.start()).run);
      expect(short.now).toBe(lastSentAt(loop + 1));
      longest.push(short.now - startedAt);
    }
    expect(Math.max(...longest)).toBeLessThan(12 * MINUTE + 25_000);
    expect(Math.max(...longest)).toBeGreaterThan(12 * MINUTE);
    expect(logged().every(({ reason }) => reason === "duration")).toBe(true);
  });

  test("a run started after the last message sends the past, then the next loop", async () => {
    const now = lastSentAt(1) + 1_000;
    const world = createFeedWorld({ now });
    const { run } = await world.start();
    endAt(world, startOf(3));
    await world.until(run);
    expect(world.feed.calls[0]).toMatchObject({ at: now, cycleIndex: 1, isCatchUp: true });
    expect(world.feed.calls[0].messages).toHaveLength(feedOf(1, TIMING).length);
    expect(receptions(world.feed.calls.slice(1))).toEqual(planned(2));
  });
});

describe("the lease", () => {
  test("lets one run send when the same call is delivered twice", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    world.startFeed = (runId) => { world.runs.push(world.run(runId), world.run(runId)); };
    await world.start();
    endAt(world, startOf(2));
    await world.until(Promise.all(world.runs));
    expect(receptions(world.feed.calls)).toEqual(planned(1));
    expect(logged()).toEqual([stopped("lease-lost", 0), stopped("anchor-missing", feedOf(1, TIMING).length)]);
  });

  test("refuses a run whose id is no longer in it, without a message or another write", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    world.setLease({ runId: { S: "other" }, until: n(startOf(1)), activeAt: n(startOf(1)) });
    const before = structuredClone(world.lease());
    await world.until(world.run("taken-1"));
    expect(world.feed.calls).toEqual([]);
    expect(world.lease()).toEqual(before);
    expect(logged()).toEqual([stopped("lease-lost", 0)]);
  });

  test("is renewed every 10 seconds, waits included", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    const { run } = await world.start();
    const ends = [];
    for (let s = 5; s < 135; s += 10) world.at(startOf(1) + s * 1_000, () => { ends.push(Number(world.lease().until.N) - startOf(1)); });
    endAt(world, startOf(2));
    await world.until(run);
    expect(ends).toEqual(Array.from({ length: 13 }, (_, i) => 20_000 + i * 10_000));
  });

  test("is renewed on time during slow calls", async () => {
    const world = createFeedWorld({ now: startOf(1), latencyMs: 9_000 });
    const { run } = await world.start();
    world.at(startOf(1) + 60_500, () => world.setLease({ runId: { S: "other" } }));
    await world.until(run);
    const renewals = world.feed.leaseWrites.filter(({ expression }) => expression === "SET #until = :until").map(({ at }) => at - startOf(1));
    expect(renewals).toEqual([10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 70_000]);
  });

  test("taken by another: the run stops at its next renewal, and does not give it back", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    const { run } = await world.start();
    const taken = { runId: { S: "other" }, until: n(startOf(1) + 45_000) };
    world.at(startOf(1) + 33_000, () => world.setLease(taken));
    await world.until(run);
    expect(world.now).toBe(startOf(1) + 40_000);
    expect(world.lease()).toMatchObject(taken);
    const sent = feedOf(1, TIMING).filter(({ sentAt }) => sentAt <= 40_000).length;
    expect(receptions(world.feed.calls)).toEqual(planned(1).slice(0, sent));
    expect(logged()).toEqual([stopped("lease-lost", sent)]);
  });

  test("a renewal that fails once does not stop the run", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    const { run } = await world.start();
    const renewedAt = [];
    world.feed.onRequest = (operation, input) => {
      if (operation !== "UpdateItem" || input.ExpressionAttributeValues[":until"].N === "0") return;
      renewedAt.push(world.now - startOf(1));
      if (renewedAt.length === 2) throw Object.assign(new Error("run-1"), { name: "TestError" });
    };
    endAt(world, startOf(2));
    await world.until(run);
    expect(renewedAt.slice(0, 3)).toEqual([10_000, 20_000, 30_000]);
    expect(receptions(world.feed.calls)).toEqual(planned(1));
    expect(logged()).toEqual([
      { route: "feed", reason: "renew-failed", error: "TestError" }, stopped("anchor-missing", feedOf(1, TIMING).length),
    ]);
  });

  test("is given back when a table fails for good, and the error is thrown", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    const failure = Object.assign(new Error("x"), { name: "TestError" });
    world.feed.onRequest = (operation) => { if (operation === "GetItem") throw failure; };
    await expect(world.until((await world.start()).run)).rejects.toBe(failure);
    expect(world.lease().until).toEqual(n(0));
    expect(logged()).toEqual([]);
  });
});

test("idle: the run stops at the renewal, 15 minutes after the last activity", async () => {
  const now = startOf(1);
  const world = createFeedWorld({ now });
  world.setLease({ until: n(0), activeAt: n(now - 10 * MINUTE - 5_000) }); // idle at 4 min 55 s
  await world.until((await world.start(false)).run);
  expect(world.now).toBe(now + 5 * MINUTE);
  expect(logged()).toEqual([stopped("idle")]);
  expect(logged()[0].count).toBe(receptions(world.feed.calls).length);
  expect(world.lease().until).toEqual(n(0));

  expect((await world.start(false)).run).toBeUndefined();
  const { run } = await world.start(true);
  expect(run).toBeDefined();
  world.feed.isIngestOn = false;
  await world.until(run);
});

describe("a call that fails", () => {
  test("after it was received is sent again as it is, and counted as a copy", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    world.feed.onCall = (call) => (call === 3 ? "lost" : undefined);
    await playLoop(world, 1);
    const [third, again] = world.feed.calls.slice(2, 4);
    expect({ ...again, answer: null }).toEqual({ ...third, answer: null });
    expect(again.answer).toEqual({ accepted: 0, duplicates: third.messages.length, refused: 0, delivered: 1 });
    // The copies sent again are not in the count of the run.
    expect(logged()).toEqual([
      { route: "feed", reason: "send-failed", error: "FunctionError" }, stopped("anchor-missing", feedOf(1, TIMING).length),
    ]);
  });

  test("twice: the message is missing, and the others follow at their time", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    world.feed.onCall = (call) => (call === 3 || call === 4 ? "unreached" : undefined);
    await playLoop(world, 1);
    expect(receptions(world.feed.calls)).toEqual(planned(1).filter((_, i) => i !== 2));
    expect(logged()).toEqual([
      ...Array(2).fill({ route: "feed", reason: "send-failed", error: "TestError" }),
      stopped("anchor-missing", feedOf(1, TIMING).length),
    ]);
  });
});

describe("a refusal stops the run", () => {
  test("when the half-time is switched off during a loop. The next run follows the new anchor", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    const { run } = await world.start();
    const switchedAt = startOf(1) + 40_000;
    const changed = { ...TIMING, ...switchHalfTime(TIMING, 0, switchedAt) };
    world.at(switchedAt, () => world.setAnchor({ ...ANCHOR, baseStartedAt: n(changed.baseStartedAt), halfTimeMs: n(0) }));
    await world.until(run);
    expect(world.now).toBe(planned(1, switchedAt)[0].at); // the first message after the switch
    expect(logged()).toEqual([stopped("refused")]);
    expect(world.lease().until).toEqual(n(0));

    const { run: next } = await world.start();
    endAt(world, startOf(3, changed));
    await world.until(next);
    expect(JSON.stringify(matchOf(world.items(2)))).toBe(JSON.stringify(REAL_MATCH));
    expect(world.items(3)).toEqual([]);
  });

  test("at the first message when rally-ingest alone is off", async () => {
    const world = createFeedWorld({ now: startOf(1) });
    world.feed.isIngestOn = false;
    await world.until((await world.start()).run);
    expect(world.feed.calls).toHaveLength(1);
    expect(world.items()).toEqual([]);
    expect(logged()).toEqual([stopped("refused", 1)]);
    expect(world.lease().until).toEqual(n(0));
  });
});

test("anchor-missing: the run stops at once, and gives the lease back", async () => {
  const world = createFeedWorld({ now: startOf(1) });
  world.feed.onRequest = () => { world.tables.State.delete("match#test"); }; // gone once the visitor has started the run
  await world.until((await world.start()).run);
  expect(world.feed.calls).toEqual([]);
  expect(logged()).toEqual([stopped("anchor-missing", 0)]);
  expect(world.lease().until).toEqual(n(0));
});

test("the anchor is read at every loop, and never written", async () => {
  const world = createFeedWorld({ now: startOf(1) });
  const reads = [];
  world.feed.onRequest = (operation, { Key }) => {
    if (operation === "GetItem") reads.push(world.now);
    else expect(Key).toEqual({ pk: { S: "feed#test" } });
  };
  await world.until((await world.start()).run);
  expect(reads).toEqual([1, 2, 3, 4, 5].map((loop) => startOf(loop)));
  expect(world.tables.State.get("match#test")).toEqual(HALF_TIME_ANCHOR);
});
