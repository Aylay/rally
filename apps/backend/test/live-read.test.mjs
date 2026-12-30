// The public address of the calendar, on the items that the guard writes.
import { describe, expect, test } from "vitest";
import { DAY, HOUR, MINUTE, createCalendar, entry, utc, watchLiveLogs } from "./live-world.mjs";

watchLiveLogs();
const T = utc("2027-03-20T05:00:00");
const HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

/** A calendar read by the guard at `now`, then the public address. */
async function published({ games, now, ...options }) {
  const world = createCalendar({ games, now });
  await world.guard();
  world.now = now;
  world.requests.length = 0;
  const handle = world.createReader(options);
  const ask = async (query) => {
    const { statusCode, headers, body } = await handle({ method: "GET", query });
    expect(headers).toEqual(HEADERS);
    expect(body).not.toMatch(/example\.test/);
    return { statusCode, ...JSON.parse(body) };
  };
  return Object.assign(world, { handle, ask, home: () => ask({ view: "home" }), season: () => ask({ view: "season" }) });
}
const NO_PAST = { past: [], totals: { matches: 0, joined: 0, picks: 0, correct: 0 } };
const ids = (matches) => matches.map(({ id }) => Number(id.split("-")[1]));

describe("the season", () => {
  const games = [
    entry(1, T, { home: "Sydney", away: "Geelong" }), entry(2, T + 2 * HOUR), entry(3, T + 5 * HOUR),
    entry(4, T + 7 * DAY, { round: 2 }), entry(5, T + 7 * DAY, { round: 2 }), entry(6, T + 8 * DAY, { round: 2 }),
  ];

  test("home gives the next match, and season adds the rest of its round", async () => {
    const world = await published({ games, now: T - 2 * DAY });
    const match = {
      id: "2027-1", slug: "2027-03-20-sydney-v-geelong", home: "Sydney", away: "Geelong", venue: "S.C.G.", roundName: "Round 1",
      startAt: T, localTime: "2027-03-20T16:00", follow: "followed", score: null, players: 0,
    };
    const state = { statusCode: 200, serverNow: T - 2 * DAY, isLiveEnabled: true, status: "next", match };
    expect(await world.home()).toEqual(state);
    const { upcoming, ...others } = await world.season();
    expect(others).toEqual({ ...state, ...NO_PAST });
    expect(ids(upcoming)).toEqual([2, 3]);
    expect(upcoming[0]).toMatchObject({ follow: "skipped", overlaps: { home: "Sydney", away: "Geelong" } });
    expect(upcoming[1]).not.toHaveProperty("overlaps");
  });

  test("`upcoming` moves to the next round with the first match to come", async () => {
    const world = await published({ games, now: T - 2 * HOUR });
    const steps = [];
    for (const now of [T - 1, T, T + 2 * HOUR, T + 5 * HOUR, T + 7 * DAY]) {
      world.now = now;
      world.items.get("2027 agenda").readAt.N = String(now);
      const { status, match, upcoming } = JSON.parse((await world.createReader()({ method: "GET", query: { view: "season" } })).body);
      steps.push([status, ids([match])[0], ids(upcoming)]);
    }
    expect(steps).toEqual([
      ["open", 1, [2, 3]],
      ["open", 1, [2, 3]],    // 1 has started
      ["hold", 1, [3]],       // and nobody hears it
      ["open", 3, [4, 5, 6]], // 1 started 5 hours ago, and 3 has started
      ["next", 6, []],
    ]);
  });

  test("a withdrawn match is not published in the season", async () => {
    const world = await published({ games: games.slice(0, 3), now: T - 2 * DAY });
    await world.readAgain(games.slice(1, 3));
    const { match, upcoming } = JSON.parse((await world.createReader()({ method: "GET", query: { view: "season" } })).body);
    expect([ids([match]), ids(upcoming)]).toEqual([[2], [3]]);
  });
});

describe("the status", () => {
  test.each([
    { label: "more than one hour before", now: T - HOUR - 1, status: "next" },
    { label: "one hour before", now: T - HOUR, status: "open" },
    { label: "just before", now: T - 1, status: "open" },
    { label: "at the start", now: T, status: "open" },
    { label: "one millisecond after it, and nobody listens", now: T + 1, status: "hold" },
    { label: "just before 5 hours after the start", now: T + 5 * HOUR - 1, status: "hold" },
    { label: "5 hours after the start", now: T + 5 * HOUR, status: "none" },
  ])("$label: $status", async ({ now, status }) => {
    const world = await published({ games: [entry(1, T)], now: T - 2 * HOUR });
    world.now = now;
    const answer = await world.season();
    expect(answer).toMatchObject({ status, upcoming: [] });
    expect(answer.match === null).toBe(status === "none");
  });

  test("an unconfirmed match is the next one, but does not open", async () => {
    const world = await published({ games: [entry(2, T), entry(1, T)], now: T - MINUTE });
    expect(await world.season()).toMatchObject({ status: "next", match: { id: "2027-1", follow: "unconfirmed" }, upcoming: [{ id: "2027-2" }] });
  });

  test("a skipped match alone is not the next one", async () => {
    const world = await published({ games: [entry(1, T), entry(2, T + HOUR)], now: T });
    world.items.set("2027 live#1", { season: { N: "2027" }, sk: { S: "live#1" }, rev: { N: "1" }, state: { S: '{"phase":"full","isConfirmed":true}' }, closed: { S: "{}" } });
    expect(await world.season()).toMatchObject({ status: "none", match: null, upcoming: [{ id: "2027-2", follow: "skipped" }] });
  });

  const DOWN = { status: "down", match: null, upcoming: [] };
  test("down when the last reading is more than 24 hours old", async () => {
    const world = await published({ games: [entry(1, T)], now: T - 3 * DAY });
    const { readAt } = world.agenda();
    world.now = readAt + DAY;
    expect((await world.season()).status).toBe("next");
    world.now = readAt + DAY + 1;
    expect(await world.season()).toMatchObject(DOWN);
    expect(await world.home()).not.toHaveProperty("upcoming");
  });

  test("down when the calendar was never read, even after a failure", async () => {
    const world = createCalendar();
    const ask = async () => JSON.parse((await world.createReader()({ method: "GET", query: { view: "season" } })).body);
    expect(await ask()).toEqual({ serverNow: world.now, isLiveEnabled: true, ...DOWN, ...NO_PAST });
    world.answer = () => new Response("", { status: 500 });
    await world.guard();
    expect(await ask()).toMatchObject(DOWN);
  });

  test("down when the switch is off: only the past is read", async () => {
    const world = await published({ games: [entry(1, T)], now: T - DAY, isLiveEnabled: false });
    expect(await world.season()).toEqual({ statusCode: 200, serverNow: T - DAY, isLiveEnabled: false, ...DOWN, ...NO_PAST });
    expect(world.requests.map(({ operation, sk }) => sk ?? operation)).toEqual(["agenda", "Query"]);
    world.requests.length = 0;
    expect(await world.home()).toMatchObject({ status: "down", match: null });
    expect(world.requests).toEqual([]);
  });
});

describe("what is kept in memory", () => {
  test("the calendar for 60 seconds, but never the time nor the status", async () => {
    const world = await published({ games: [entry(1, T)], now: T - HOUR - 30_000 });
    const at = world.now;
    expect((await world.home()).status).toBe("next");
    world.now = at + 59_000;
    expect(await world.season()).toMatchObject({ status: "open", serverNow: at + 59_000 });
    const calendar = [["T", "GetItem"], ["T", "Query"]]; // the agenda, then the matches alone
    const room = [["L", "GetItem"], ["C", "Query"]]; // read once the match opens, then kept
    expect(world.requests.map(({ table, operation }) => [table, operation])).toEqual([...calendar, ...room]);
    world.now = at + 61_000;
    await world.home();
    expect(world.requests.map(({ table, operation }) => [table, operation])).toEqual([...calendar, ...room, ...calendar]);
  });

  test("`serverNow` is taken after the request to the table", async () => {
    const world = await published({ games: [entry(1, T)], now: T - DAY });
    world.latency = 300;
    expect((await world.home()).serverNow).toBe(T - DAY + 600); // two requests
  });

  test("a failure of the table is thrown, and never kept", async () => {
    const world = await published({ games: [entry(1, T)], now: T - DAY });
    world.before = () => { throw new Error("table"); };
    await expect(world.home()).rejects.toThrow("table");
    world.before = undefined;
    expect((await world.home()).status).toBe("next");
  });
});

describe("a match", () => {
  const games = [entry(1, T, { home: "Sydney", away: "Geelong" }), entry(2, T + HOUR, { home: "Carlton", away: "Essendon" })];
  const slug = "2027-03-20-carlton-v-essendon";

  test("is given with the names of the match it overlaps with, and is not kept in memory", async () => {
    const world = await published({ games, now: T - DAY });
    const answer = await world.ask({ view: "match", slug });
    expect(answer).toEqual({
      statusCode: 200, serverNow: T - DAY, isLiveEnabled: true, status: "scheduled", players: 0, isFull: false, live: null, standings: null, result: null,
      match: {
        id: "2027-2", slug, home: "Carlton", away: "Essendon", venue: "S.C.G.", roundName: "Round 1",
        startAt: T + HOUR, localTime: "2027-03-20T17:00", follow: "skipped", overlaps: { home: "Sydney", away: "Geelong" },
      },
    });
    expect(world.requests.map(({ sk }) => sk)).toEqual([`slug#${slug}`, "match#2", "match#1"]);
    await world.ask({ view: "match", slug });
    expect(world.requests.length).toBe(6);
  });

  test("is given when the switch is off, once over, and when it is withdrawn", async () => {
    const world = await published({ games, now: T - DAY, isLiveEnabled: false });
    expect(await world.ask({ view: "match", slug })).toMatchObject({ statusCode: 200, isLiveEnabled: false });
    await world.readAgain(games.slice(0, 1));
    world.now = T + 30 * DAY;
    const { match } = await world.ask({ view: "match", slug });
    expect(match.follow).toBe("withdrawn");
    expect(match).not.toHaveProperty("overlaps");
  });

  test("is given for another season", async () => {
    const world = await published({ games, now: T - DAY });
    const move = (sk, fields) => world.items.set(`2026 ${sk}`, { ...world.items.get(`2027 ${sk}`), season: { N: "2026" }, ...fields });
    move("match#1");
    world.items.set("2026 slug#2026-03-20-sydney-v-geelong", { matchId: { S: "2026-1" } });
    expect((await world.ask({ view: "match", slug: "2026-03-20-sydney-v-geelong" })).match.id).toBe("2026-1");
  });

  test("an unknown address is a 404", async () => {
    const world = await published({ games, now: T - DAY });
    expect(await world.ask({ view: "match", slug: "2027-03-21-carlton-v-essendon" })).toEqual({ statusCode: 404, error: "unknown-match" });
    world.items.delete("2027 match#2"); // the guard stopped between the address and the match
    expect((await world.ask({ view: "match", slug })).statusCode).toBe(404);
  });

  test.each([
    undefined, "", "carlton-v-essendon", "2027-03-20", "2027-03-20-carlton", "2027-03-20-carlton-v-", "2027-03-20-Carlton-v-essendon",
    "2027-03-20--carlton-v-essendon", "2027-3-20-carlton-v-essendon", `${slug}#`, `${slug}\n`, `${slug}/`, `${slug}-${"a".repeat(200)}`,
  ])("a malformed address is a 404, without reading the table: %j", async (malformed) => {
    const world = await published({ games, now: T - DAY });
    expect((await world.ask({ view: "match", slug: malformed })).statusCode).toBe(404);
    expect(world.requests).toEqual([]);
  });
});

describe("another request", () => {
  test.each([undefined, {}, { view: "" }, { view: "HOME" }, { view: "home,season" }])("%j is a 400", async (query) => {
    const world = await published({ games: [], now: T });
    expect(await world.ask(query)).toEqual({ statusCode: 400, error: "unknown-view" });
    expect(world.requests).toEqual([]);
  });

  test.each(["POST", "PUT", "DELETE", "HEAD", "OPTIONS"])("%s is a 405", async (method) => {
    const world = await published({ games: [], now: T });
    const response = await world.handle({ method, query: { view: "home" } });
    expect(response).toEqual({ statusCode: 405, headers: { ...HEADERS, allow: "GET" }, body: '{"error":"method-not-allowed"}' });
    expect(world.requests).toEqual([]);
  });
});
