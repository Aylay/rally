// The guard of the calendar: when it reads, what it writes, and what it does when something fails.
import { describe, expect, test } from "vitest";
import { template } from "./live-stack.mjs";
import { CALENDAR_URL, CONTACT, DAY, HOUR, MINUTE, createCalendar, entry, utc, watchLiveLogs } from "./live-world.mjs";

const { logged } = watchLiveLogs();
const START = utc("2027-03-01T00:00:00");
const T = utc("2027-03-20T05:00:00");
const LAMBDA_LIMIT_MS = template.Resources.GuardFunction.Properties.Timeout * 1000;
const OK = { route: "live-guard", reason: "calendar", status: 200, games: 1, ignored: 0, followed: 1, skipped: 0, unconfirmed: 0, withdrawn: 0, written: 2 };
const calendarOf = (world) => new Map([...world.items].filter(([key]) => !/agenda$| live#/.test(key)).map(([key, item]) => [key, structuredClone(item)]));

describe("the first reading", () => {
  test("calls the source once, with the contact, then writes the address, the match and the agenda", async () => {
    const world = createCalendar({ games: [entry(40308, T, { home: "Sydney", away: "Geelong" }), entry(2, T, { home: null })] });
    await world.guard();
    expect(world.calls).toEqual([{
      url: CALENDAR_URL, headers: { "User-Agent": `Rally live scores (rally.lucas-attali.me) - ${CONTACT}` },
      redirect: "manual", signal: expect.any(AbortSignal),
    }]);
    expect(world.requests.map(({ operation, sk }) => [operation, sk])).toEqual([
      ["GetItem", "agenda"], ["UpdateItem", "agenda"], ["Query", undefined],
      ["PutItem", "slug#2027-03-20-sydney-v-geelong"], ["UpdateItem", "match#40308"], ["UpdateItem", "agenda"],
    ]);
    expect(world.match(40308)).toEqual({
      season: 2027, sk: "match#40308", round: 1, roundName: "Round 1", home: "Sydney", away: "Geelong", venue: "S.C.G.",
      startAt: T, localTime: "2027-03-20T16:00", slug: "2027-03-20-sydney-v-geelong", follow: "followed",
    });
    expect(world.item("slug#2027-03-20-sydney-v-geelong")).toEqual({
      season: 2027, sk: "slug#2027-03-20-sydney-v-geelong", matchId: "2027-40308",
    });
    const readAt = world.agenda().readAt;
    expect(world.agenda()).toEqual({
      season: 2027, sk: "agenda", readAt, dueAt: readAt + 6 * HOUR, failures: 0, watch: JSON.stringify([{ id: 40308, startAt: T }]),
    });
    expect(logged()).toEqual([{ ...OK, games: 2, ignored: 1 }]);
  });

  test("218 matches: more than 400 writes, under 50 per second, within the limit of the Lambda", async () => {
    const games = Array.from({ length: 218 }, (_, i) => entry(i + 1, T + i * 12 * HOUR, { round: Math.ceil((i + 1) / 9) }));
    for (const latency of [0, 5, 60]) {
      const world = createCalendar({ games, now: START });
      world.latency = latency;
      await world.guard();
      const times = world.writes().map(({ at }) => at);
      expect(times.length).toBe(2 * 218 + 2);
      for (let i = 0; i < times.length; i++) {
        expect(times.filter((at) => at >= times[i] && at < times[i] + 1000).length).toBeLessThan(50);
      }
      expect(world.now - START).toBeLessThan(LAMBDA_LIMIT_MS - 20_000); // 15 s for the source, 5 s for the contact
    }
  });
});

describe("the agenda", () => {
  test("does nothing before the next reading, not even a log", async () => {
    const world = createCalendar({ games: [entry(1, T)] });
    await world.guard();
    const { dueAt } = world.agenda();
    const count = world.requests.length;
    world.now = dueAt - 1;
    await world.guard();
    expect(world.requests.slice(count).map(({ operation }) => operation)).toEqual(["GetItem"]);
    expect([world.calls.length, logged().length]).toEqual([1, 1]);
    world.now = dueAt;
    await world.guard();
    expect(world.calls.length).toBe(2);
  });

  test("goes from 6 hours to one hour on the day before a match", async () => {
    const world = createCalendar({ games: [entry(1, T)], now: T - DAY - 8 * HOUR });
    const steps = [];
    for (let i = 0; i < 4; i++) {
      await world.readAgain();
      steps.push(world.agenda().dueAt - T);
    }
    expect(steps).toEqual([-DAY - 2 * HOUR, -DAY, -DAY + HOUR, -DAY + 2 * HOUR].map((ms) => expect.closeTo(ms, -3)));
  });

  test("waits 10, 20, 40, then 60 minutes after failures, and starts again after a success", async () => {
    const world = createCalendar({ games: [entry(1, T)] });
    const refuse = () => new Response("", { status: 403 });
    world.answer = refuse;
    const steps = [];
    for (let i = 1; i <= 5; i++) {
      await world.readAgain();
      expect(world.agenda()).toEqual({ season: 2027, sk: "agenda", failures: i, dueAt: expect.any(Number), blockedUntil: world.now + 10 * MINUTE });
      steps.push((world.agenda().dueAt - world.now) / MINUTE);
    }
    expect(steps).toEqual([10, 20, 40, 60, 60]);
    world.answer = undefined;
    await world.readAgain();
    expect(world.agenda().failures).toBe(0);
    world.answer = refuse;
    await world.readAgain();
    expect((world.agenda().dueAt - world.now) / MINUTE).toBe(10);
    expect(world.calls.length).toBe(7);
  });

  test.each(["the first reading", "a later reading"])("two guards at the same moment make one call: %s", async (label) => {
    const world = createCalendar({ games: [entry(1, T)] });
    if (label !== "the first reading") {
      await world.guard();
      world.now = world.agenda().dueAt;
    }
    const before = world.calls.length;
    await Promise.all([world.guard(), world.guardWith()()]);
    expect(world.calls.length - before).toBe(1);
    expect(world.agenda().failures).toBe(0);
    expect(logged().length).toBe(before + 1); // the other one says nothing
  });

  test("a guard that starts during a reading does not call the source", async () => {
    const world = createCalendar({ games: [entry(1, T)] });
    world.answer = async () => {
      world.now += MINUTE;
      await world.guardWith()();
      return Response.json({ games: world.games });
    };
    await world.guard();
    expect(world.calls.length).toBe(1);
  });
});

describe("what is written", () => {
  test("the same calendar a second time: only the agenda", async () => {
    const world = createCalendar({ games: [entry(1, T), entry(2, T + HOUR), entry(3, T + DAY, { round: 2 }), entry(4, T + DAY, { round: 2 })] });
    await world.guard();
    await world.readAgain(world.games.slice(1)); // one is withdrawn
    const count = world.writes().length;
    await world.readAgain();
    expect(world.writes().slice(count).map(({ sk }) => sk)).toEqual(["agenda", "agenda"]);
    expect(logged().at(-1)).toMatchObject({ withdrawn: 1, followed: 1, unconfirmed: 2, written: 0 });
  });

  test("the attributes that others add to a match are kept", async () => {
    const world = createCalendar({ games: [entry(1, T), entry(2, T + HOUR)] });
    await world.guard();
    world.items.get("2027 match#2").result = { S: "other" };
    await world.readAgain([entry(1, T), entry(2, T + 5 * HOUR)]);
    expect(world.match(2)).toMatchObject({ result: "other", startAt: T + 5 * HOUR, follow: "followed" });
    expect(world.match(2)).not.toHaveProperty("overlaps");
  });

  test("a match moved to another date keeps its old address", async () => {
    const teams = { home: "Sydney", away: "Geelong" };
    const world = createCalendar({ games: [entry(1, T, teams)] });
    await world.guard();
    await world.readAgain([entry(1, T + DAY, teams)]);
    const get = world.createReader();
    const slugs = ["2027-03-20-sydney-v-geelong", "2027-03-21-sydney-v-geelong"];
    for (const slug of slugs) {
      const { match } = JSON.parse((await get({ method: "GET", query: { view: "match", slug } })).body);
      expect(match).toMatchObject({ id: "2027-1", slug: slugs[1], startAt: T + DAY });
    }
  });

  test("a match that has started is not written again when the source moves it, then no longer gives it", async () => {
    const world = createCalendar({ games: [entry(1, T)], now: T - 2 * HOUR });
    await world.guard();
    world.items.set("2027 live#1", { season: { N: "2027" }, sk: { S: "live#1" }, phase: { S: "playing" } });
    const before = calendarOf(world);
    world.now = T - HOUR;
    await world.readAgain([entry(1, T + DAY)]);
    await world.readAgain([]);
    expect(calendarOf(world)).toEqual(before);
    expect(world.agenda().failures).toBe(0);
  });

  test("a guard that stops in the middle: the reading has failed, and the next one finishes the work", async () => {
    const games = [1, 2, 3, 4].map((id) => entry(id, T + id * DAY));
    const world = createCalendar({ games });
    world.before = (operation, input) => {
      if (input.Key?.sk.S === "match#3") throw Object.assign(new Error("stopped"), { name: "TestError" });
    };
    await expect(world.guard()).rejects.toThrow("stopped");
    expect(world.agenda()).toEqual({ season: 2027, sk: "agenda", failures: 1, dueAt: START + 10 * MINUTE });
    expect([1, 2, 3, 4].map((id) => world.match(id)?.follow)).toEqual(["followed", "followed", undefined, undefined]);

    world.before = undefined;
    const count = world.writes().length;
    await world.readAgain();
    expect(world.writes().slice(count).map(({ sk }) => sk.split("#")[0])).toEqual(["agenda", "slug", "match", "slug", "match", "agenda"]);
    expect([1, 2, 3, 4].map((id) => world.match(id).follow)).toEqual(Array(4).fill("followed"));
    expect(world.agenda().failures).toBe(0);
  });

  test("a guard that stops in the middle never leaves two followed matches too close", async () => {
    const world = createCalendar({ games: [entry(1, T), entry(2, T + 3 * HOUR)] });
    await world.guard();
    let writes = 0;
    world.before = (operation, input) => {
      if (input.Key?.sk.S.startsWith("match#") && ++writes === 2) throw new Error("stopped");
    };
    await expect(world.readAgain([entry(1, T + HOUR), entry(2, T + 3 * HOUR)])).rejects.toThrow("stopped");
    expect([world.match(1), world.match(2)].map(({ startAt, follow }) => [startAt, follow])).toEqual([[T, "followed"], [T + 3 * HOUR, "skipped"]]);
  });

  test("the counts of the log are those of the matches to come", async () => {
    const world = createCalendar({ games: [entry(1, T), entry(2, T + HOUR), entry(3, T + DAY)], now: T - 2 * HOUR });
    await world.guard();
    expect(logged().at(-1)).toMatchObject({ games: 3, followed: 2, skipped: 1, written: 6 });
    world.now = T + 2 * HOUR;
    await world.guard();
    expect(logged().at(-1)).toMatchObject({ games: 3, followed: 1, skipped: 0, written: 0 });
  });

  test("teams unknown, then known", async () => {
    const world = createCalendar({ games: [entry(1, T), entry(2, T + DAY, { home: null, away: null })] });
    await world.guard();
    expect(world.match(2)).toBeUndefined();
    await world.readAgain([entry(1, T), entry(2, T + DAY)]);
    expect(world.match(2).follow).toBe("followed");
  });
});

describe("a failed reading", () => {
  const page = () => new Response("<html></html>");
  test.each([
    ...[403, 429, 500].map((status) => ({ label: status, answer: () => new Response("", { status }), fields: { status } })),
    { label: 302, answer: () => new Response("", { status: 302, headers: { Location: "https://elsewhere.test" } }), fields: { status: 302 } },
    { label: "an HTML page", answer: page, fields: { status: 200, error: "SyntaxError" } },
    { label: "no list", answer: () => Response.json({ error: "x" }), fields: { status: 200, error: "TypeError" } },
    { label: "an empty list", answer: () => Response.json({ games: [] }), fields: { status: 200, error: "NoMatch" } },
    { label: "no valid match", answer: () => Response.json({ games: [null, {}] }), fields: { status: 200, error: "NoMatch" } },
    {
      label: "a failure whose message contains the contact",
      answer: () => { throw Object.assign(new TypeError(`bad header ${CONTACT}`), { cause: { code: "ECONNRESET" } }); },
      fields: { status: null, error: "ECONNRESET" },
    },
  ])("$label: the calendar does not move, and the source is called once", async ({ answer, fields }) => {
    const world = createCalendar({ games: [entry(1, T)] });
    await world.guard();
    const before = calendarOf(world);
    const { readAt } = world.agenda();
    world.answer = answer;
    await world.readAgain();
    expect(calendarOf(world)).toEqual(before);
    expect(world.agenda()).toMatchObject({ readAt, failures: 1, dueAt: world.now + 10 * MINUTE });
    expect(world.calls.length).toBe(2);
    expect(logged().slice(1)).toEqual([{ route: "live-guard", reason: "calendar-failed", ...fields }]);
  });

  test("a source that never answers is left after the time limit", async () => {
    const world = createCalendar();
    await world.guardWith({ calendarLimitMs: 20, fetch: () => new Promise(() => {}) })();
    expect(logged()).toEqual([{ route: "live-guard", reason: "calendar-failed", status: null, error: "TimeoutError" }]);
    expect(world.agenda().failures).toBe(1);
  });

  test("an empty list is a success when no match is to come", async () => {
    const world = createCalendar();
    await world.guard();
    expect(world.agenda()).toMatchObject({ failures: 0, readAt: START });
    expect(logged()).toEqual([{ ...OK, games: 0, followed: 0, written: 0 }]);
  });

  test("a withdrawn match is not a match to come", async () => {
    const world = createCalendar({ games: [entry(1, T), entry(2, T + DAY)], now: T - 2 * HOUR });
    await world.guard();
    await world.readAgain([entry(1, T)]);
    world.now = T + 3 * HOUR;
    await world.readAgain([]);
    expect(world.agenda().failures).toBe(0);
  });
});

describe("the contact address", () => {
  const missing = async () => { throw Object.assign(new Error("x"), { name: "ParameterNotFound" }); };
  test.each([
    { label: "missing", readContact: missing, reason: "contact-missing" },
    { label: "empty", readContact: async () => " ", reason: "contact-missing" },
    { label: "invalid", readContact: async () => `${CONTACT}\nX: y`, reason: "contact-invalid" },
  ])("$label: the source is not called", async ({ readContact, reason }) => {
    const world = createCalendar({ readContact });
    await world.guard();
    expect(world.calls).toEqual([]);
    expect(logged()).toEqual([{ route: "live-guard", reason }]);
    expect(world.agenda()).toMatchObject({ failures: 1, dueAt: START + 10 * MINUTE });
  });

  test("another failure is thrown, and the source is not called", async () => {
    const world = createCalendar({ readContact: async () => { throw Object.assign(new Error("denied"), { name: "AccessDeniedException" }); } });
    await expect(world.guard()).rejects.toThrow("denied");
    expect(world.calls).toEqual([]);
  });

  test("it is not kept in the table", async () => {
    const world = createCalendar({ games: [entry(1, T)] });
    await world.guard();
    expect(JSON.stringify([...world.items])).not.toContain("example.test");
  });
});

test("when it is off, it reads, calls, writes and logs nothing", async () => {
  const world = createCalendar({ games: [entry(1, T)], isLiveEnabled: false, readContact: () => { throw new Error("read"); } });
  await world.guard();
  expect([world.requests, world.calls, logged()]).toEqual([[], [], []]);
});
