// The command that starts a made-up match, what the guard does with it, and what production refuses.
import { describe, expect, test } from "vitest";
import { cutScript, scriptMatch } from "../../../packages/engine/src/index.ts";
import { createMadeUpSource } from "../src/live/listen/made-up-source.mjs";
import { createSplitter } from "../src/live/sse.mjs";
import { MINUTE, entry, utc, watchLiveLogs } from "./live-world.mjs";
import { NOW, SLUG, createMadeUpWorld } from "./made-up-world.mjs";

const { logged } = watchLiveLogs();
const SECOND = 1_000;
const ID = NOW;
const whys = () => logged().filter(({ reason }) => reason === "stopped").map(({ why }) => why);
const writes = (world) => world.requests.filter(({ operation }) => !["GetItem", "Query"].includes(operation));

describe("the command", () => {
  test("writes the script, the match, its address and the agenda, then starts the listener", async () => {
    const world = createMadeUpWorld({ latency: () => 0 });
    const answer = await world.finish(world.guard({ script: 1, speed: 10 }));
    expect(answer).toEqual({
      matchId: `2000-${ID}`, slug: SLUG, startAt: "2027-01-10T10:01:00.000Z", endsAt: "2027-01-10T10:16:00.100Z",
      expected: { home: { goal: 15, behind: 12 }, away: { goal: 11, behind: 9 } },
    });
    expect(writes(world).map(({ input }) => input.Key?.sk.S ?? input.Item.sk.S)).toEqual([
      `live#${ID}`, `match#${ID}`, `slug#${SLUG}`, "agenda", `live#${ID}`,
    ]);
    expect(world.item(2000, `match#${ID}`)).toEqual({
      season: 2000, sk: `match#${ID}`, round: 1, roundName: "Test Round", home: "Test Home", away: "Test Away", venue: "Test Ground",
      startAt: NOW + MINUTE, localTime: "2027-01-10T10:01", slug: SLUG, follow: "followed",
    });
    expect(world.item(2000, `slug#${SLUG}`)).toEqual({ season: 2000, sk: `slug#${SLUG}`, matchId: `2000-${ID}` });
    expect(world.item(2000, "agenda")).toEqual({ season: 2000, sk: "agenda", watch: JSON.stringify([{ id: ID, startAt: NOW + MINUTE }]) });
    expect(JSON.parse(world.item(2000, `live#${ID}`).script)).toEqual({ script: 1, speed: 10, corrections: 0 });
    expect(world.launches.map(({ launch }) => launch)).toEqual([{ matchId: `2000-${ID}`, launchId: "launch-1", startAt: NOW + MINUTE }]);
    expect([...world.items.keys()].every((key) => key.startsWith("2000 "))).toBe(true);
  });

  test("with `late`, the score has one more goal at the first check, 2 minutes after the end; the last one comes after 4", async () => {
    const world = createMadeUpWorld();
    const { expected, expectedLate } = await world.play({ script: 1, speed: 20, late: true });
    expect(expectedLate).toEqual({ ...expected, home: { ...expected.home, goal: expected.home.goal + 1 } });
    const live = () => world.item(2000, `live#${ID}`);
    expect(JSON.parse(live().state).totals).toEqual(expected);
    world.isStopped = false;
    world.startGuards();
    const { endedAt } = live();
    await world.run(endedAt + 6 * MINUTE, () => live().checkedAt !== undefined);
    const { checkedAt } = live();
    expect(JSON.parse(live().state).totals).toEqual(expectedLate);
    await world.run(endedAt + 6 * MINUTE);
    expect(JSON.parse(live().state).totals).toEqual(expectedLate);
    const checks = [checkedAt, live().frozenAt].map((at) => Math.floor((at - endedAt) / MINUTE));
    expect([checks[0] >= 2 && checks[0] <= 3, checks[1] >= 4 && checks[1] <= 5]).toEqual([true, true]);
    expect(world.outside).toEqual([]);
    world.isStopped = true;
  });

  test("a match that starts later is launched by the guard, 10 minutes before", async () => {
    const world = createMadeUpWorld();
    world.freezeCalendar();
    await world.finish(world.guard({ script: 1, delay: 3_600, outage: [0, 3_600], corrections: 1 }));
    expect(world.launches).toEqual([]);
    expect(JSON.parse(world.item(2000, `live#${ID}`).script)).toEqual({ script: 1, speed: 1, corrections: 1, outage: [0, 3_600] });
    world.startGuards();
    await world.run(NOW + 55 * MINUTE);
    expect(world.launches.length).toBe(1);
    expect(world.launches[0].at).toBeGreaterThanOrEqual(NOW + 50 * MINUTE);
  });

  test("a second match takes the place of the first one, which is not launched again", async () => {
    const world = createMadeUpWorld();
    world.freezeCalendar();
    world.startGuards();
    const first = await world.finish(world.guard({ script: 1 }));
    await world.run(world.now + 5 * MINUTE);
    const second = await world.finish(world.guard({ script: 2 }));
    await world.run(world.now + 20 * MINUTE);
    const launchesOf = ({ matchId }) => world.launches.filter(({ launch }) => launch.matchId === matchId).length;
    expect([launchesOf(first), launchesOf(second)]).toEqual([1, 2]);
    expect(world.item(2000, `slug#${SLUG}`).matchId).toBe(second.matchId);
    expect(JSON.parse(world.item(2000, "agenda").watch).length).toBe(1);
  });

  test("two commands in the same millisecond: one match", async () => {
    const world = createMadeUpWorld({ latency: () => 10 });
    const answers = Promise.allSettled([world.guard({ script: 1 }), world.guard({ script: 2 })]);
    const [first, second] = await world.finish(answers);
    expect([first.status, second.reason?.message]).toEqual(["fulfilled", "already-started"]);
  });

  test.each([
    { script: 0 }, { script: 1_000_000 }, { script: 1.5 }, { script: "1" }, { script: null }, { script: 1, speed: 0 }, { script: 1, speed: 21 },
    { script: 1, speed: 1.5 }, { script: 1, delay: -1 }, { script: 1, delay: 3_601 }, { script: 1, corrections: 1.1 }, { script: 1, corrections: -0.1 },
    { script: 1, outage: [1] }, { script: 1, outage: [1, 2, 3] }, { script: 1, outage: [-1, 2] }, { script: 1, outage: [1, 3_601] }, { script: 1, outage: 5 },
    { script: 1, outage: null }, { script: 1, seed: 1 }, { script: 1, constructor: 1 },
  ])("is refused: %j", async (command) => {
    const world = createMadeUpWorld();
    await expect(world.finish(world.guard(command))).rejects.toThrow(/^invalid-command$/);
    expect([world.requests, world.launches]).toEqual([[], []]);
  });

  test("is refused in production and when the switch is off", async () => {
    for (const [options, code] of [[{ isPreview: false }, "not-preview"], [{ isLiveEnabled: false }, "off"]]) {
      const world = createMadeUpWorld(options);
      await expect(world.finish(world.guard({ script: 1, speed: 10 }))).rejects.toThrow(code);
      expect([world.requests, world.launches]).toEqual([[], []]);
    }
  });
});

describe("the call of every minute", () => {
  const seasons = (world) => world.requests.map(({ input }) => (input.Key ?? input.Item)?.season.N).filter(Boolean);
  test.each([undefined, null, {}, { version: "0", detail: {} }, "script"])("%j is not a command", async (event) => {
    const world = createMadeUpWorld();
    world.freezeCalendar();
    expect(await world.finish(world.guard(event))).toBe(undefined);
    expect(seasons(world)).toEqual(["2027", "2000"]);
  });

  test("production never reads the season of the made-up matches", async () => {
    const world = createMadeUpWorld({ isPreview: false });
    world.freezeCalendar();
    await world.finish(world.guard());
    expect(seasons(world)).toEqual(["2027"]);
  });

  test("a failure for the made-up matches does not stop the calendar", async () => {
    const world = createMadeUpWorld();
    world.fetch = async () => ({ status: 200, ok: true, json: async () => ({ games: [entry(1, utc("2027-03-20T05:00:00"))] }) });
    world.onRequest = (operation, input) => (input.Key?.season.N === "2000" ? "fail" : undefined);
    await world.finish(world.guard());
    expect(logged().map(({ reason }) => reason)).toEqual(["made-up-failed", "calendar"]);
  });

  test("a reading of the calendar leaves the made-up match as it is", async () => {
    const world = createMadeUpWorld();
    await world.finish(world.guard({ script: 1, delay: 3_600 }));
    const madeUp = () => JSON.stringify([...world.items].filter(([key]) => key.startsWith("2000 ")));
    const before = madeUp();
    world.fetch = async () => ({ status: 200, ok: true, json: async () => ({ games: [entry(1, utc("2027-03-20T05:00:00"))] }) });
    await world.finish(world.guard());
    expect(logged().at(-1)).toMatchObject({ reason: "calendar", followed: 1 });
    expect(madeUp()).toBe(before);
    expect(world.item(2027, "agenda").watch).not.toContain(String(ID));
  });
});

describe("a launch of the season 2000", () => {
  const launch = (world, script) => {
    world.items.set("2000 live#5", { season: { N: "2000" }, sk: { S: "live#5" }, launchId: { S: "a" }, ...(script && { script: { S: script } }) });
    return world.listen({ matchId: "2000-5", launchId: "a", startAt: NOW });
  };
  test.each([undefined, "{", "null", "[]", '{"speed":2}', '{"script":0}', '{"script":1,"other":1}'])("stops without opening anything when its script is %j", async (script) => {
    const world = createMadeUpWorld();
    await world.finish(launch(world, script).promise);
    expect([whys(), world.outside, world.recordings.size]).toEqual([["script-invalid"], [], 0]);
    expect(world.item(2000, "live#5")).not.toHaveProperty("runId");
  });

  test("stops without reading anything in production", async () => {
    const world = createMadeUpWorld({ isPreview: false });
    await world.finish(launch(world, '{"script":1}').promise);
    expect([whys(), world.requests, world.outside]).toEqual([["not-preview"], [], []]);
  });

  test.each([true, false])("a real match with a `script` is listened to normally, preview: %j", async (isPreview) => {
    const world = createMadeUpWorld({ isPreview });
    world.items.set("2027 live#5", { season: { N: "2027" }, sk: { S: "live#5" }, launchId: { S: "a" }, script: { S: '{"script":1,"speed":20}' } });
    const urls = [];
    world.fetch = async (url) => { urls.push(url); return { status: 403, body: null }; };
    await world.finish(world.listen({ matchId: "2027-5", launchId: "a", startAt: NOW }).promise);
    expect([urls, world.outside, whys()]).toEqual([["https://source.test/events/5"], ["contact"], ["refused"]]);
  });
});

describe("the made-up source", () => {
  const START = 1_000_000;
  const { messages } = scriptMatch("7");
  /** Opens a connection at `now`, and reads it until `until` or its end. The clock follows the waits. */
  async function open({ now, until = Infinity, speed = 10, outage }) {
    const clock = { now };
    const stopping = new AbortController();
    const received = [];
    const lines = [];
    let timers = 0;
    let error;
    const fetch = createMadeUpSource({
      id: 99, startAt: START, script: { script: 7, speed, corrections: 0, outage }, now: () => clock.now,
      wait: async (ms, signal) => {
        expect(ms).toBeGreaterThan(0);
        expect(signal).toBe(stopping.signal);
        timers += 1;
        if (clock.now + ms > until) stopping.abort(); else clock.now += ms;
        timers -= 1;
      },
    });
    const { status, body } = await fetch("https://source.test", { signal: stopping.signal });
    if (!body) return { status };
    const split = createSplitter(({ event, data }) => received.push({ at: clock.now, event, data: JSON.parse(data) }));
    try {
      for await (const chunk of body) {
        const line = new TextDecoder().decode(chunk);
        if (line.startsWith(":")) lines.push([clock.now, line]);
        split(chunk);
      }
    } catch (e) {
      error = e;
    }
    return { status, received, lines, error, endedAt: clock.now, timers };
  }
  const withId = ({ event, data }) => ({ event, data: event === "game" ? { id: 99, ...data } : { ...data, gameid: 99 } });

  test("gives an empty match before the start, then each message at its time, with the identifier of the match", async () => {
    const { received, lines, timers } = await open({ now: START - 30_000, until: START + 1_000_000 });
    expect(received[0]).toEqual({ at: START - 30_000, ...withId({ event: "game", data: { hscore: 0, hgoals: 0, hbehinds: 0, ascore: 0, agoals: 0, abehinds: 0, complete: 0, is_final: 0, timestr: null } }) });
    expect(received.slice(1)).toEqual(messages.map((message) => ({ at: START + Math.ceil(message.at / 10), ...withId(message) })));
    expect(lines.slice(0, 3)).toEqual([[START - 20_000, ":\n"], [START - 10_000, ":\n"], [START, ":\n"]]);
    expect(timers).toBe(0);
  });

  test("opens in the middle with the state of that moment, the same for two listeners", async () => {
    const now = START + 300_000;
    const sent = messages.filter(({ at }) => at <= 3_000_000).length;
    const { received } = await open({ now, until: now + 5_000 });
    expect(received[0]).toEqual({ at: now, ...withId(cutScript(messages, 0, sent)[1]) });
    const earlier = await open({ now: now - 60_000, until: now + 5_000 });
    expect(earlier.received.filter(({ at }) => at > now)).toEqual(received.slice(1));
    const over = await open({ now: START + 5_000_000, until: START + 5_020_000 });
    expect(over.received.map(({ data }) => data.complete)).toEqual([100]);
  });

  test("an outage cuts the connections in place, refuses the new ones, then ends", async () => {
    const outage = [60, 30];
    const cut = await open({ now: START, outage });
    expect([cut.endedAt, cut.error.name, cut.error.cause.code]).toEqual([START + 60_000, "TypeError", "UND_ERR_SOCKET"]);
    expect((await open({ now: START + 60_000, outage })).status).toBe(503);
    expect((await open({ now: START + 89_999, outage })).status).toBe(503);
    expect(await open({ now: START + 90_000, until: START + 95_000, outage })).toMatchObject({ status: 200, error: undefined });
    expect((await open({ now: START, until: START + 70_000, outage: [60, 0] })).error).toBe(undefined);
  });

  test("leaves nothing behind once interrupted, with real timers", async () => {
    const stopping = new AbortController();
    const { setTimeout: sleep } = await import("node:timers/promises");
    const fetch = createMadeUpSource({
      id: 1, startAt: Date.now() + 60_000, script: { script: 1, speed: 1, corrections: 0 }, now: Date.now,
      wait: (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {}),
    });
    const { body } = await fetch("x", { signal: stopping.signal });
    const chunks = [];
    setTimeout(() => stopping.abort(), 20);
    for await (const chunk of body) chunks.push(chunk);
    expect(chunks.length).toBe(1);
    expect(process.getActiveResourcesInfo().filter((name) => name === "Timeout").length).toBeLessThanOrEqual(1); // the one of the test
    await expect(fetch("x", { signal: stopping.signal })).rejects.toThrow();
  });
});

test("after an outage, the connection is opened again with the real delays", async () => {
  const world = createMadeUpWorld();
  await world.play({ script: 3, speed: 20, delay: 5, outage: [60, 40] });
  const statuses = logged().filter(({ reason }) => reason === "connection-lost").map(({ status, error }) => status + (error ?? ""));
  expect(statuses).toEqual(["200UND_ERR_SOCKET", "503", "503", "503", "503"]); // after 2, 4, 8, 15 and 30 s
});
