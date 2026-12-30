// What a listener records on the preview, what happens when it cannot, and what a replay makes of it.
import { describe, expect, test } from "vitest";
import { createRecorder } from "../src/live/listen/recorder.mjs";
import { MINUTE, watchLiveLogs } from "./live-world.mjs";
import { EXPIRE_AT, NOW, createMadeUpWorld } from "./made-up-world.mjs";

const { logged } = watchLiveLogs();
const SECOND = 1_000;
const failures = () => logged().filter(({ reason }) => reason === "recording-failed");
const isRecording = (operation, input) => input.TableName === "R" && operation === "PutItem";
const text = (value) => ({ S: value });
const number = (value) => ({ N: String(value) });

describe("the recording of a match", () => {
  test("has every message, with its connection, in items of the right form", async () => {
    const world = createMadeUpWorld();
    const { matchId } = await world.play({ script: 1, speed: 10, outage: [200, 20] });
    const items = world.recordingOf(matchId);
    const stopped = logged().filter(({ reason }) => reason === "stopped");
    expect(items.reduce((sum, { messages }) => sum + messages.length, 0)).toBe(stopped.reduce((sum, { messages }) => sum + messages, 0));
    expect(new Set(items.map(({ listener }) => listener)).size).toBe(world.listeners.length);
    for (const { expiresAt, n, messages, takenAt, ...others } of items) {
      expect(Object.keys(others).sort()).toEqual(["listener", "runId"]);
      expect(expiresAt).toBe(EXPIRE_AT);
      expect(Math.floor(n / 1000)).toBe(messages[0].receivedAt);
      for (const message of messages) expect(Object.keys(message)).toEqual(["connection", "receivedAt", "event", "data"]);
    }
    expect(items.some(({ takenAt, messages }) => messages[0].receivedAt < takenAt)).toBe(true); // a relay, before its lease
    expect(new Set(items.flatMap(({ messages }) => messages.map(({ connection }) => connection))).size).toBeGreaterThan(1);
    expect(items[0].messages[0].data).toMatch(/^\{"id":\d+,"hscore":0/); // as received
  });

  test("nothing is recorded in production", async () => {
    const world = createMadeUpWorld({ isPreview: false });
    world.items.set("2027 live#5", { season: number(2027), sk: text("live#5"), launchId: text("a") });
    const encoder = new TextEncoder();
    world.fetch = async () => ({ status: 200, body: (async function* body() {
      yield encoder.encode('event: game\ndata: {"id":5}\n\n');
      await new Promise((resolve) => { world.at(world.now + 40 * SECOND, resolve); });
    })() });
    world.listen({ matchId: "2027-5", launchId: "a", startAt: NOW });
    await world.run(NOW + 15 * MINUTE);
    expect(logged().at(-1)).toMatchObject({ reason: "stopped", why: "time" });
    expect(world.recordings.size).toBe(0);
    expect(world.requests.some(({ input }) => input.TableName === "R")).toBe(false);
  });

  test("a message with the contact is not recorded, even escaped, and the others are", async () => {
    const world = createMadeUpWorld();
    world.items.set("2027 live#5", { season: number(2027), sk: text("live#5"), launchId: text("a") });
    const encoder = new TextEncoder();
    world.fetch = async () => ({ status: 200, body: (async function* body() {
      for (const words of ["guard@example.test", "guard\\u0040example.test", "Half Time"]) yield encoder.encode(`event: timestr\ndata: {"gameid":5,"timestr":"${words}"}\n\n`);
      yield encoder.encode("event: guard@example.test\ndata: 1\n\n");
      await new Promise((resolve) => { world.at(world.now + 20 * SECOND, resolve); });
    })() });
    world.listen({ matchId: "2027-5", launchId: "a", startAt: NOW });
    await world.run(NOW + 18 * SECOND);
    const [item, ...others] = world.recordingOf("2027-5");
    expect(others).toEqual([]);
    expect(item.messages.map(({ data }) => JSON.parse(data).timestr)).toEqual(["Half Time"]);
    await world.run(NOW + 15 * MINUTE);
  });

  test("a table that fails during the whole match, or that is slow, does not change the match", async () => {
    for (const outcome of ["fail", 4_900]) {
      const world = createMadeUpWorld();
      world.onRequest = (operation, input) => (isRecording(operation, input) ? outcome : undefined);
      const from = logged().length;
      const { matchId, expected } = await world.play({ script: 1, speed: 10 });
      const lines = logged().slice(from);
      expect(world.stateOf(matchId).totals).toEqual(expected);
      expect(lines.find(({ reason }) => reason === "script-checked")).toMatchObject({ isRight: true, same: 21, unknownPlays: 0 });
      const failed = lines.filter(({ reason }) => reason === "recording-failed");
      if (outcome === "fail") {
        expect(failed.length).toBe(world.listeners.length); // one line each
        for (const line of failed) expect(line).toEqual({ route: "live-listen", reason: "recording-failed", matchId, error: "InternalServerError", lost: expect.any(Number) });
        const heard = lines.filter(({ reason }) => reason === "stopped").reduce((sum, { messages }) => sum + messages, 0);
        expect(failed.reduce((sum, { lost }) => sum + lost, 0)).toBe(heard);
        expect(world.recordings.size).toBe(0);
      } else expect(failed).toEqual([]);
    }
  });

  test("the last write of the match does not wait for a recording being written, and the last recording follows it", async () => {
    const world = createMadeUpWorld({ latency: () => 10 });
    world.onRequest = (operation, input) => (isRecording(operation, input) ? 14_500 : undefined); // almost always being written
    await world.finish(world.guard({ script: 1, delay: 0 }));
    await world.run(NOW + 20 * MINUTE); // without the guard: the listener stops after 14 minutes
    const [listener] = world.listeners;
    expect(listener.isDone).toBe(true);
    const last = world.requests.findIndex(({ input }) => (input.TransactItems?.[0].Update ?? input).ExpressionAttributeValues?.[":runUntil"]?.N === "0");
    const recordings = world.requests.flatMap(({ operation, input, at }, i) => (isRecording(operation, input) ? [{ i, at }] : []));
    const before = recordings.findLast(({ i }) => i < last);
    expect(world.requests[last].at).toBeLessThan(before.at + 14_500); // it was still being written
    expect(world.requests[last].at).toBeLessThan(NOW + 14 * MINUTE + 3 * SECOND);
    expect(recordings.at(-1).i).toBeGreaterThan(last);
    expect(logged().at(-1)).toMatchObject({ reason: "stopped", why: "time" });
  });
});

describe("the recorder", () => {
  /** A recorder with a table that `answer(item)` replaces. */
  function create({ answer = () => ({}), draw = () => 7 } = {}) {
    const world = { now: NOW, items: [], tried: [], logs: [] };
    const recorder = createRecorder({
      table: "R", matchId: "2027-5", listener: "me", expiresAt: EXPIRE_AT, now: () => world.now, wait: async (ms) => { world.now += ms; }, draw,
      log: (fields) => world.logs.push(fields),
      send: async (operation, { Item }) => {
        world.tried.push(Item);
        const result = await answer(Item);
        world.items.push(Item);
        return result;
      },
    });
    const say = (...data) => recorder.add(1, world.now, data.map((value) => ({ event: "e", data: value })));
    const finish = (limitMs = MINUTE) => recorder.finish(world.now + limitMs);
    const written = () => world.items.flatMap(({ messages }) => JSON.parse(messages.S).map(({ data }) => data));
    return Object.assign(world, { recorder, say, finish, written });
  }
  const sizeOf = (item) => Object.entries(item).reduce((sum, [name, value]) => sum + Buffer.byteLength(name + (value.S ?? value.N)), 0);

  test("an item has 40 KB at most, even with characters of several bytes", async () => {
    const world = create();
    const messages = Array.from({ length: 300 }, (_, i) => `${i} "${"é".repeat(300)}"`);
    world.recorder.start(NOW);
    world.say(...messages);
    await world.finish();
    expect(world.written()).toEqual(messages);
    expect(world.items.length).toBeGreaterThan(4);
    for (const item of world.items) expect(sizeOf(item)).toBeLessThanOrEqual(40_000);
    expect(Math.max(...world.items.map(sizeOf))).toBeGreaterThan(38_000);
    const numbers = world.items.map(({ n }) => Number(n.N));
    expect(numbers).toEqual(numbers.map((_, i) => NOW * 1000 + 7 + i)); // always going up
    expect(world.logs).toEqual([]);
  });

  test("a message that does not fit in an item is lost, and only that one", async () => {
    const world = create();
    world.recorder.start(NOW);
    world.say("a", "x".repeat(50_000), "b");
    await world.finish();
    expect(world.written()).toEqual(["a", "b"]);
    expect(world.logs).toEqual([{ error: undefined, lost: 1 }]);
  });

  test("without the lease, nothing is written; once taken, what came before is", async () => {
    const world = create();
    world.say("a");
    await world.finish();
    expect([world.tried, world.logs]).toEqual([[], []]);
    world.recorder.start(NOW + 5);
    world.say("b");
    await world.finish();
    expect(world.written()).toEqual(["a", "b"]);
    expect(world.items[0].takenAt).toEqual(number(NOW + 5));
  });

  test("a write that failed is sent again as it was: its answer may only have been lost", async () => {
    let isDown = true;
    const world = create({ answer: () => { if (isDown) throw Object.assign(new Error("x"), { name: "TimeoutError" }); return {}; } });
    world.recorder.start(NOW);
    world.say("a");
    await world.finish(1);
    expect(world.tried.length).toBe(1);
    world.say("b");
    isDown = false;
    await world.finish();
    expect(world.tried[1]).toEqual(world.tried[0]);
    expect(world.written()).toEqual(["a", "b"]);
  });

  test("2,000 messages are kept at most, and the oldest go first", async () => {
    const world = create();
    world.recorder.start(NOW);
    for (let i = 0; i < 2_500; i++) world.say(String(i));
    await world.finish();
    expect(world.written()).toEqual(Array.from({ length: 2_000 }, (_, i) => String(i + 500)));
    expect(world.logs).toEqual([{ error: undefined, lost: 500 }]);
  });

  test("two listeners in the same millisecond: both are written", async () => {
    const world = createMadeUpWorld();
    world.draw = () => 0;
    const { matchId } = await world.play({ script: 1, speed: 10 });
    expect((await world.replay(matchId)).isSame).toBe(true);
    const taken = new Set();
    const other = create({ answer: ({ n }) => {
      if (taken.has(n.N) || n.N === String(NOW * 1000 + 7)) throw Object.assign(new Error("x"), { name: "ConditionalCheckFailedException" });
      taken.add(n.N);
      return {};
    } });
    other.recorder.start(NOW);
    other.say("a");
    await other.finish();
    expect([other.items.map(({ n }) => n.N), other.logs]).toEqual([[String(NOW * 1000 + 8)], []]);
  });

  test("it is written every 15 seconds", async () => {
    const world = create();
    const stopping = new AbortController();
    const times = [];
    const recorder = createRecorder({
      table: "R", matchId: "2027-5", listener: "me", expiresAt: 1, now: () => world.now, draw: () => 0, log() {},
      wait: async (ms) => { world.now += ms; recorder.add(1, world.now, [{ event: "e", data: "a" }]); if (times.length === 3) stopping.abort(); },
      send: async () => { times.push(world.now - NOW); return {}; },
    });
    recorder.start(NOW);
    await recorder.run(stopping.signal);
    expect(times).toEqual([15 * SECOND, 30 * SECOND, 45 * SECOND]);
  });
});

describe("the replay", () => {
  const totals = (hgoals, hbehinds = 0) => ({ hscore: 6 * hgoals + hbehinds, hgoals, hbehinds, ascore: 0, agoals: 0, abehinds: 0 });
  const game = (score, timestr, complete = 1) => ({ event: "game", data: JSON.stringify({ id: 5, ...score, complete, is_final: 0, timestr }) });
  const goal = (hgoals, timestr) => ({ event: "score", data: JSON.stringify({ gameid: 5, type: "goal", side: "hteam", timestr, score: totals(hgoals) }) });
  const label = (timestr) => ({ event: "timestr", data: JSON.stringify({ gameid: 5, timestr }) });

  /** `runs`: `{ listener, takenAt, messages: [[seconds, connection, message]] }`, in seconds after NOW. */
  function record(world, runs) {
    world.items.set("2027 match#5", { season: number(2027), sk: text("match#5"), startAt: number(NOW) });
    world.items.set("2027 live#5", { season: number(2027), sk: text("live#5") });
    runs.forEach(({ listener, takenAt, messages }, i) => {
      const n = (NOW + messages[0][0] * SECOND) * 1000 + i;
      world.recordings.set(`2027-5 ${n}`, {
        runId: text("2027-5"), n: number(n), listener: text(listener), takenAt: number(NOW + takenAt * SECOND), expiresAt: number(EXPIRE_AT),
        messages: text(JSON.stringify(messages.map(([seconds, connection, message]) => ({ connection, receivedAt: NOW + seconds * SECOND, ...message })))),
      });
    });
  }

  test("at a relay, the messages of the previous listener stop, and those that the next one had are applied at once", async () => {
    const world = createMadeUpWorld();
    record(world, [
      { listener: "a", takenAt: 0, messages: [
        [1, 1, game(totals(0), "Q1  0:01")], [60, 1, goal(1, "Q1  1:00")], [101, 1, goal(2, "Q1  1:41")], [102, 1, goal(3, "Q1  1:42")],
      ] },
      { listener: "b", takenAt: 100, messages: [
        [97, 1, game(totals(1), "Q1  1:37")], [98, 1, label("Q1  1:38")], [101, 1, goal(2, "Q1  1:41")], [102, 1, goal(3, "Q1  1:42")], [103, 1, label("Rain")],
      ] },
    ]);
    const answer = await world.replay("2027-5");
    // Applied twice, or in another order, the last two points would be removed, then added at an unknown moment.
    expect(answer).toMatchObject({
      matchId: "2027-5", listeners: 2, connections: 2, messages: 9, labels: ["Rain"], unknownPlays: 0,
      totals: { home: { goal: 3, behind: 0 }, away: { goal: 0, behind: 0 } }, phase: "break", isConfirmed: false, isSame: false,
    });
    expect(Object.keys(answer.answers).length).toBe(21);
    expect(logged()).toEqual([{ route: "live-listen", reason: "replayed", ...answer }]);
  });

  test("a point that only the previous listener heard, once its lease was lost, is not taken from it", async () => {
    const world = createMadeUpWorld();
    record(world, [
      // Its writes were failing: it still listens, but it no longer writes the match.
      { listener: "a", takenAt: 0, messages: [[1, 1, game(totals(0), "Q1  0:01")], [60, 1, goal(1, "Q1  1:00")], [101, 1, goal(2, "Q1  1:41")]] },
      { listener: "b", takenAt: 100, messages: [[105, 1, game(totals(2), "Q1  1:45")]] },
    ]);
    expect(await world.replay("2027-5")).toMatchObject({ totals: { home: { goal: 2 } }, unknownPlays: 1 });
  });

  test("the listeners follow each other in the order of their leases, not of their first messages", async () => {
    const world = createMadeUpWorld();
    record(world, [
      { listener: "late", takenAt: 200, messages: [[1, 1, game(totals(0), "Q1  0:01")], [250, 1, goal(2, "Q1  4:10")]] },
      { listener: "first", takenAt: 10, messages: [[5, 1, game(totals(0), "Q1  0:05")], [150, 1, goal(1, "Q1  2:30")], [230, 1, goal(3, "Q1  3:50")]] },
    ]);
    expect((await world.replay("2027-5")).totals.home).toEqual({ goal: 2, behind: 0 });
  });

  test("more than 99 points do not stop it", async () => {
    const world = createMadeUpWorld();
    const messages = Array.from({ length: 150 }, (_, i) => [10 + i, 1, goal(i + 1, `Q1  ${Math.floor((10 + i) / 60)}:${String((10 + i) % 60).padStart(2, "0")}`)]);
    record(world, [{ listener: "a", takenAt: 0, messages: [[1, 1, game(totals(0), "Q1  0:01")], ...messages] }]);
    expect(await world.replay("2027-5")).toMatchObject({ totals: { home: { goal: 150 } }, unknownPlays: 0 });
  });

  test("works when the switch is off, and is refused in production", async () => {
    const world = createMadeUpWorld({ isLiveEnabled: false });
    record(world, [{ listener: "a", takenAt: 0, messages: [[1, 1, game(totals(0), "Q1  0:01")]] }]);
    expect((await world.replay("2027-5")).listeners).toBe(1);
    const production = createMadeUpWorld({ isPreview: false });
    record(production, [{ listener: "a", takenAt: 0, messages: [[1, 1, game(totals(0), "Q1  0:01")]] }]);
    await expect(production.replay("2027-5")).rejects.toThrow(/^not-preview$/);
    expect(production.requests).toEqual([]);
  });

  test("an unknown recording and a malformed identifier are refused with a short code", async () => {
    const world = createMadeUpWorld();
    await expect(world.replay("2027-5")).rejects.toThrow(/^unknown-recording$/);
    const count = world.requests.length;
    for (const malformed of [5, null, "", "5", "2027-", "2027-5/x", ["2027-5"]]) await expect(world.replay(malformed)).rejects.toThrow(/^malformed-recording$/);
    expect(world.requests.length).toBe(count);
  });
});
