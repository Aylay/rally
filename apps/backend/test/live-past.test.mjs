// What stays of the season: the matches that are over, without a nickname, and the second when the players are gone.
import { describe, expect, test } from "vitest";
import { createStandings } from "../src/live/listen/standings.mjs";
import { finalStateOf } from "../src/live/made-up.mjs";
import { DAY, HOUR, MINUTE, createCalendar, entry, utc } from "./live-world.mjs";
import { EXPIRE_AT, SLUG } from "./made-up-world.mjs";
import { MATCH, createRoomWorld, toItem, uuid, watchRoomLogs } from "./live-room-world.mjs";

const { logged } = watchRoomLogs();
const T = utc("2027-03-20T05:00:00");
const SCORE = { home: { goal: 12, behind: 7 }, away: { goal: 9, behind: 10 } };
const resultOf = (fields) => JSON.stringify({ ...SCORE, isAbandoned: false, players: 3, picks: 40, correct: 15, ...fields });
const ask = async (handle, query) => JSON.parse((await handle({ method: "GET", query })).body);

/** Matches one week apart, with their `results`, 100 days later. */
async function createPast({ results, now = T + 100 * DAY, ...options }) {
  const world = createCalendar({ games: results.map((_, i) => entry(i + 1, T + i * 7 * DAY, { round: i + 1 })), now: T - 2 * HOUR, ...options });
  await world.guard();
  results.forEach((result, i) => { if (result) world.items.get(`2027 match#${i + 1}`).result = { S: result }; });
  world.now = now;
  world.requests.length = 0;
  return world;
}
const addMadeUp = (world, result) => {
  world.items.set("2000 agenda", toItem({ season: 2000, sk: "agenda", watch: JSON.stringify([{ id: 9, startAt: T }]) }));
  world.items.set("2000 match#9", toItem({
    season: 2000, sk: "match#9", round: 1, roundName: "Test Round", home: "Test Home", away: "Test Away", venue: "Test Ground", localTime: "2027-03-20T05:00",
    slug: SLUG, startAt: T, follow: "followed", result,
  }));
};

describe("the season", () => {
  test("past gives the matches with a result, the most recent one first, and totals adds them up", async () => {
    const world = await createPast({ results: [resultOf(), resultOf({ players: 0, picks: 0, correct: 0, isAbandoned: true }), undefined] });
    const { past, totals } = await ask(world.createReader(), { view: "season" });
    expect(past).toEqual([
      {
        id: "2027-2", slug: "2027-03-27-home-2-v-away-2", home: "Home 2", away: "Away 2", venue: "S.C.G.", roundName: "Round 2", startAt: T + 7 * DAY,
        localTime: "2027-03-27T16:00", follow: "followed", score: SCORE, isAbandoned: true, players: 0,
      },
      expect.objectContaining({ id: "2027-1", score: SCORE, isAbandoned: false, players: 3 }),
    ]);
    expect(totals).toEqual({ matches: 2, joined: 3, picks: 40, correct: 15 });
    expect(await ask(world.createReader(), { view: "home" })).not.toHaveProperty("past");
  });

  test.each([["the source is silent", {}, "down"], ["the switch is off", { isLiveEnabled: false }, "down"]])("they stay when %s", async (label, options, status) => {
    const world = await createPast({ results: [resultOf()] });
    const answer = await ask(world.createReader(options), { view: "season" });
    expect(answer).toMatchObject({ status, match: null, past: [{ id: "2027-1" }], totals: { matches: 1, joined: 3, picks: 40, correct: 15 } });
  });

  test("no made-up match in production; the preview counts the last one", async () => {
    const world = await createPast({ results: [resultOf()] });
    addMadeUp(world, resultOf({ players: 5 }));
    const production = await ask(world.createReader(), { view: "season" });
    expect([production.past.map(({ id }) => id), production.totals.matches]).toEqual([["2027-1"], 1]);
    expect(world.requests.length).toBe(2);
    const preview = await ask(world.createReader({ isPreview: true }), { view: "season" });
    expect([preview.past.map(({ id }) => id).sort(), preview.totals]).toEqual([["2000-9", "2027-1"], { matches: 2, joined: 8, picks: 80, correct: 30 }]);
  });

  test("the season 2028 adds up 2027, but only shows its own matches", async () => {
    const world = await createPast({ results: [resultOf(), resultOf()] });
    world.items.set("2028 match#50", { ...structuredClone(world.items.get("2027 match#1")), season: { N: "2028" }, sk: { S: "match#50" } });
    const { past, totals } = await ask(world.createReader({ season: 2028 }), { view: "season" });
    expect([past.map(({ id }) => id), totals]).toEqual([["2028-50"], { matches: 3, joined: 9, picks: 120, correct: 45 }]);
  });

  test("the calendar never reads the state of the matches: 180 of them do not weigh on it", async () => {
    const world = await createPast({ results: Array(20).fill(undefined) });
    const seen = [];
    world.before = (operation, input) => { if (operation === "Query" && input.TableName === "T") seen.push(input.ExpressionAttributeValues); };
    await ask(world.createReader(), { view: "season" });
    expect(seen.map((values) => values[":matches"])).toEqual([{ S: "match#" }]);
  });

  test("a match that is abandoned leaves its place to the next one", async () => {
    const world = await createPast({ results: [undefined, undefined], now: T + 3 * HOUR });
    world.items.get("2027 agenda").readAt = { N: String(world.now) };
    const { plays, ...state } = finalStateOf({ script: 1, corrections: 0 });
    world.items.set("2027 live#1", toItem({
      season: 2027, sk: "live#1", rev: 9, phase: "playing", state: JSON.stringify({ ...state, phase: "playing", quarter: 3, clock: 9, isConfirmed: false }), closed: "{}",
      sourceAt: world.now, heardAt: world.now,
    }));
    expect(await ask(world.createReader(), { view: "home" })).toMatchObject({ status: "live", match: { id: "2027-1" } });
    world.items.get("2027 live#1").abandonedAt = { N: String(world.now) };
    expect(await ask(world.createReader(), { view: "home" })).toMatchObject({ status: "next", match: { id: "2027-2" } });
    const match = await ask(world.createReader(), { view: "match", slug: "2027-03-20-home-1-v-away-1" });
    expect(match.status).toBe("abandoned");
    expect(Object.keys(match.live).sort()).toEqual(["closed", "heardAt", "plays", "rev", "sourceAt", "state"]);
  });
});

describe("the second when the players are gone", () => {
  const NAMES = ["Marguerite", "constructor", "standings", "Bartholomew"];
  const EXPIRY = EXPIRE_AT * 1000;
  const SLUG_OF_MATCH = "2027-10-02-home-v-away";
  /** A match over, but for its result, with four players whom AWS never deletes. */
  function createLast() {
    const world = createRoomWorld({ now: EXPIRY - 40 * MINUTE, latency: () => 1, isPreview: false });
    world.addMatch(MATCH, { slug: SLUG_OF_MATCH, startAt: EXPIRY - 30 * MINUTE });
    world.items.set(`2027 slug#${SLUG_OF_MATCH}`, toItem({ season: 2027, sk: `slug#${SLUG_OF_MATCH}`, matchId: MATCH }));
    const { plays, ...state } = finalStateOf({ script: 1, corrections: 0 });
    for (const { n, side, kind, from, to } of plays) world.plays.set(`${MATCH} ${n}`, toItem({ matchId: MATCH, n, side, kind, from: JSON.stringify(from), to: JSON.stringify(to), receivedAt: 1 }));
    world.write(MATCH, { state: { ...state, isConfirmed: true }, rev: 30 });
    world.freezeCalendar([{ id: 40308, startAt: EXPIRY - 30 * MINUTE }]);
    return world;
  }

  test("before it, everything has the nicknames; from it on, nothing that comes out has one, in the four functions", async () => {
    const world = createLast();
    const pages = [];
    for (const [i, name] of NAMES.entries()) pages.push(await world.enter(MATCH, { name, token: uuid(i + 1) }));
    const [page] = pages;
    const listenFrom = (process) => createStandings({
      send: world.sendFor(process), playersTable: "L", connectionsTable: "C", matchId: MATCH, expiresAt: EXPIRE_AT, isGiven: () => true, now: () => world.now,
      post: (input, signal) => world.post(input, signal, process), wait: world.waitFor(process), log: () => {},
    });
    const { state, closed, rev } = world.item(2027, "live#40308");
    const match = { rev, state: { ...JSON.parse(state), plays: world.stateOf(MATCH).plays }, closed: JSON.parse(closed) };

    await world.run(EXPIRY - 1_000);
    page.received.length = 0;
    await world.finish(page.sync());
    const answer = await world.read({ view: "match", slug: SLUG_OF_MATCH });
    for (const text of [JSON.stringify(page.received), JSON.stringify(answer.standings)]) for (const name of NAMES) expect(text).toContain(name);
    expect([answer.players, world.now < EXPIRY]).toEqual([4, true]);

    // The same instance of each function, which still has it all in memory.
    await world.run(EXPIRY);
    for (const one of pages) one.received.length = 0;
    const [posts, requests, logs] = [world.posts.length, world.requests.length, logged().length];
    const { players, standings, result, status } = await world.read({ view: "match", slug: SLUG_OF_MATCH });
    expect([players, standings, result, status]).toEqual([0, null, null, "final"]);
    const others = [await world.read({ view: "home" }), await world.read({ view: "season" })];
    await world.finish(page.sync());
    await world.finish(world.guard());
    world.write(MATCH, { rev: 31 }); // a question is open
    await world.finish(page.pick("match", "home"));
    const again = await world.enter(MATCH, { name: NAMES[0], token: uuid(1) });
    const fresh = await world.enter(MATCH, { name: "Newcomer", token: uuid(9) });
    const listening = listenFrom(world.createProcess("listen"));
    listening.open(match, undefined);
    await world.finish(listening.finish(world.now + MINUTE));
    expect(page.of("match").at(-1).players).toBe(0);
    expect(page.last().type).toBe("standings"); // the CPU players only
    expect(page.of("pick_rejected")).toMatchObject([{ reason: "not_joined", kept: null }]);
    expect([again.of("joined"), fresh.of("joined")]).toEqual([[], []]);
    const written = world.requests.slice(requests).filter(({ operation }) => operation === "PutItem" || operation === "TransactWriteItems").map(({ input }) => input)
      .filter(({ TableName, TransactItems }) => TableName === "L" || TransactItems?.some(({ Put }) => Put?.TableName === "L"));
    const output = JSON.stringify([others, world.posts.slice(posts), logged().slice(logs), written]);
    for (const name of [...NAMES, "Newcomer"]) expect(output).not.toContain(`"name":"${name}"`);
    for (const name of ["Marguerite", "Bartholomew", "Newcomer", "constructor"]) expect(output).not.toContain(name); // "standings" is also a message
    expect(world.item(2027, "match#40308")).not.toHaveProperty("result"); // nobody is counted any more
  });

  test("a leaderboard ranked before it is not sent after it", async () => {
    const world = createLast();
    const page = await world.enter(MATCH, { name: NAMES[0], token: uuid(1) });
    await world.run(EXPIRY - 200);
    const process = world.createProcess("listen");
    const listening = createStandings({
      send: world.sendFor(process), playersTable: "L", connectionsTable: "C", matchId: MATCH, expiresAt: EXPIRE_AT, isGiven: () => true, now: () => world.now,
      post: (input, signal) => world.post(input, signal, process), wait: world.waitFor(process), log: () => {},
    });
    page.received.length = 0;
    world.onRequest = (operation, input) => (input.TableName === "C" ? 500 : undefined);
    const { state } = world.item(2027, "live#40308");
    listening.open({ rev: 30, state: { ...JSON.parse(state), plays: world.stateOf(MATCH).plays }, closed: {} }, undefined);
    await world.finish(listening.finish(world.now + MINUTE));
    expect(world.now).toBeGreaterThanOrEqual(EXPIRY);
    expect(JSON.stringify(page.received)).not.toContain(NAMES[0]);
  });

  test("the result stays, without the leaderboard", async () => {
    const world = createLast();
    await world.enter(MATCH, { name: NAMES[0], token: uuid(1) });
    await world.run(EXPIRY - 20 * MINUTE);
    world.items.get("2027 live#40308").endedAt = { N: String(world.now) };
    await world.finish(world.guard());
    const before = await world.read({ view: "match", slug: SLUG_OF_MATCH });
    expect([before.result, before.standings.length]).toEqual([{ players: 1, picks: 0, correct: 0 }, 4]);
    world.now = EXPIRY;
    const after = await world.read({ view: "match", slug: SLUG_OF_MATCH });
    expect([after.result, after.players, after.standings]).toEqual([before.result, 1, null]);
    expect((await world.read({ view: "season" })).totals).toEqual({ matches: 1, joined: 1, picks: 0, correct: 0 });
  });
});
