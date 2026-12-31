// The leaderboard: when the listener ranks the players and tells the room, what a listener that stops leaves to the
// next one, and what the room answers to a page that asks.
import { describe, expect, test } from "vitest";
import { FOOTBALL_QUESTIONS, checkNickname } from "../../../packages/engine/src/index.ts";
import { createStandings } from "../src/live/listen/standings.mjs";
import { finalStateOf } from "../src/live/made-up.mjs";
import { rankPlayers } from "../src/live/standings.mjs";
import { read } from "../src/ws/store.mjs";
import { EXPIRE_AT, NOW, createMadeUpWorld } from "./made-up-world.mjs";
import { MATCH, OTHER_MATCH, createRoomWorld, toItem, uuid, watchRoomLogs } from "./live-room-world.mjs";

const { logged } = watchRoomLogs();
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const ANNA = { name: "Anna", token: uuid(1) };

const FINAL = finalStateOf({ script: 1, corrections: 0 });
const SIDES = { home: "away", away: "home" };
/** The same match, where each side has the points of the other. */
const swapped = { ...FINAL, totals: { home: FINAL.totals.away, away: FINAL.totals.home }, plays: FINAL.plays.map((play) => ({ ...play, side: SIDES[play.side] })) };
const START = { ...FINAL, phase: "before", quarter: 0, clock: 0, lengths: [null, null, null, null], plays: [], isConfirmed: false, totals: { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } } };
const CLOSED = Object.fromEntries(FOOTBALL_QUESTIONS.map(({ id }) => [id, { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } }]));

const put = (world, matchId, n, name, picks = {}) => {
  world.room.players.set(`${matchId} player#${n}`, toItem({ matchId, sk: `player#${n}`, name, writes: 1, expiresAt: EXPIRE_AT, ...picks }));
  world.room.players.set(`${matchId} count`, toItem({ matchId, sk: "count", players: world.playersOf(matchId).length, expiresAt: EXPIRE_AT }));
};
const rowOf = (standings, name) => standings.rows.find((row) => row.name === name);
const recordedIn = (world, matchId = MATCH) => {
  const item = read(world.room.players.get(`${matchId} standings`));
  return item && { rev: item.rev, players: item.players, rows: JSON.parse(item.rows) };
};
const listReadings = (world, by) => world.requests.filter((request) => request.by === by && request.operation === "Query" && request.input.TableName === "L").length;

/** The leaderboard as a listener has it, with Anna who chose the home side and Ben who chose the other. */
async function openStandings({ isGiven = () => true, latency = () => 10, sentRev } = {}) {
  const world = createRoomWorld({ latency });
  world.addMatch(MATCH);
  put(world, MATCH, 1, "Anna", { match: "home" });
  put(world, MATCH, 2, "Ben", { match: "away" });
  const page = await world.enter(MATCH);
  const process = world.createProcess("listen");
  const logs = [];
  const standings = createStandings({
    send: world.sendFor(process), playersTable: "L", connectionsTable: "C", matchId: MATCH, expiresAt: EXPIRE_AT, isGiven, now: () => world.now,
    post: (input, signal) => world.post(input, signal, process), wait: world.waitFor(process), log: (reason, fields) => logs.push([reason, fields]),
  });
  const after = (ms) => world.run(world.now + ms);
  return { world, page, process, standings, logs, after, open: (match = { rev: 5, state: START, closed: {} }) => standings.open(match, sentRev) };
}
const known = (state = FINAL) => ({ state, closed: CLOSED });

describe("what the listener sends", () => {
  test("a new leaderboard when a result changes, and only then", async () => {
    const { world, page, standings, after, open } = await openStandings();
    open();
    await after(SECOND);
    const first = listReadings(world, "listen");
    standings.written(6, { state: { ...START, phase: "playing", quarter: 1, clock: 9 }, closed: {} });
    await after(SECOND);
    expect([listReadings(world, "listen"), page.of("standings").length]).toEqual([first, 1]);
    standings.written(7, known());
    await after(SECOND);
    expect(page.of("standings").map(({ rev }) => rev)).toEqual([5, 7]);
    expect(page.standings.rows.map((row) => Object.keys(row))).toEqual(Array(5).fill(["rank", "name", "isBot", "points", "correct", "total"]));
    expect(recordedIn(world)).toEqual({ rev: 7, players: 2, rows: page.standings.rows });
    expect(standings.sentRev).toBe(7);
  });

  test("a result that is corrected moves the points from one player to the other", async () => {
    const { page, standings, after, open } = await openStandings();
    open();
    standings.written(6, known());
    await after(SECOND);
    const points = () => ["Anna", "Ben"].map((name) => rowOf(page.standings, name).points);
    expect(points()).toEqual([10, 0]);
    standings.written(7, known(swapped));
    await after(SECOND);
    expect(points()).toEqual([0, 10]);
    standings.written(8, known(START));
    await after(SECOND);
    expect([points(), page.standings.rev]).toEqual([[0, 0], 8]);
  });

  test("one at a time: what comes during a slow one is made together, from the last state", async () => {
    const { world, page, standings, after, open } = await openStandings();
    open();
    await after(SECOND);
    world.onRequest = (operation, input) => (input.TableName === "L" && operation === "Query" ? 5 * SECOND : undefined);
    const before = listReadings(world, "listen");
    standings.written(6, known());
    await after(SECOND);
    standings.written(7, known(swapped));
    standings.written(8, known());
    standings.written(9, known(swapped));
    await after(20 * SECOND);
    expect(listReadings(world, "listen") - before).toBe(2);
    expect(page.standings.rev).toBe(9);
    expect(rowOf(page.standings, "Ben").points).toBe(10);
  });

  test("it waits for the match of the same revision to be sent", async () => {
    let given = 5;
    const { page, standings, after, open } = await openStandings({ isGiven: (rev) => rev <= given });
    open();
    standings.written(6, known());
    await after(10 * SECOND);
    expect(page.of("standings").filter(({ rev }) => rev === 6)).toEqual([]);
    given = 6;
    standings.given();
    await after(SECOND);
    expect(page.of("standings").at(-1).rev).toBe(6);
  });

  test("a failure is logged and made up for at the next write", async () => {
    const { world, page, standings, logs, after, open } = await openStandings();
    open();
    await after(SECOND);
    world.onRequest = () => "fail";
    standings.written(6, known());
    await after(SECOND);
    expect(logs).toEqual([["standings-failed", { error: "InternalServerError" }]]);
    world.onRequest = undefined;
    standings.written(7, known());
    await after(SECOND);
    expect(rowOf(page.standings, "Anna").points).toBe(10);
  });

  test("someone who joins while it is made is in the next one", async () => {
    const { world, page, standings, after, open } = await openStandings();
    open();
    await after(SECOND);
    world.onRequest = (operation, input) => {
      if (operation !== "PutItem" || input.TableName !== "L" || rowOf({ rows: JSON.parse(input.Item.rows.S) }, "Zoe")) return undefined;
      put(world, MATCH, 3, "Zoe");
      return 100;
    };
    standings.written(6, known());
    await after(5 * SECOND);
    expect([page.standings.rows.length, recordedIn(world).players]).toEqual([6, 3]);
  });

  test("a listener that was replaced records and sends nothing more", async () => {
    const { world, standings, after, open } = await openStandings();
    open();
    await after(SECOND);
    const [posts, recorded] = [world.posts.length, recordedIn(world)];
    world.onRequest = () => 500;
    standings.written(6, known());
    await after(100);
    standings.close();
    await after(10 * SECOND);
    await world.finish(standings.finish(world.now + MINUTE));
    expect([world.posts.length, recordedIn(world)]).toEqual([posts, recorded]);
  });

  test("the last one is tried three times before the end, and nothing starts after the limit", async () => {
    const { world, standings, after, open } = await openStandings();
    open();
    await after(SECOND);
    world.onRequest = () => "fail";
    standings.written(6, known());
    await world.finish(standings.finish(world.now + MINUTE));
    const { length } = world.requests;
    await world.finish(standings.finish(world.now));
    await after(MINUTE);
    expect(world.requests.length).toBe(length);
  });
});

describe("the lease is taken", () => {
  test("nothing is sent when the previous listener has sent the same one", async () => {
    const { world, page, after, open } = await openStandings({ sentRev: 5 });
    const { rows } = rankPlayers(MATCH, { rev: 5, ...known() }, world.playersOf(MATCH));
    world.room.players.set(`${MATCH} standings`, toItem({ matchId: MATCH, sk: "standings", rev: 5, players: 2, rows: JSON.stringify(rows), expiresAt: EXPIRE_AT }));
    open({ rev: 9, ...known() });
    await after(5 * SECOND);
    expect([page.of("standings"), recordedIn(world).rev]).toEqual([[], 5]);
  });

  test.each([["recorded another one", FINAL, 5], ["recorded this one without sending it", swapped, 4]])("it is sent when the previous listener %s", async (label, state, sentRev) => {
    const { world, page, after, open } = await openStandings({ sentRev });
    const { rows } = rankPlayers(MATCH, { rev: 5, ...known(state) }, world.playersOf(MATCH));
    world.room.players.set(`${MATCH} standings`, toItem({ matchId: MATCH, sk: "standings", rev: 5, players: 2, rows: JSON.stringify(rows), expiresAt: EXPIRE_AT }));
    open({ rev: 9, ...known(swapped) });
    await after(5 * SECOND);
    expect(rowOf(page.standings, "Ben").points).toBe(10);
  });

  /** A made-up match with Anna, whose first listener is killed by its first request that `isFatal` accepts. */
  async function playKilled(isFatal) {
    const world = createRoomWorld({ seed: "killed" });
    world.freezeCalendar();
    const { matchId, startAt } = await world.finish(world.guard({ script: 5, speed: 1, delay: 60 }));
    world.at(world.now + 5 * SECOND, world.startGuards);
    await world.run(world.now + SECOND);
    const page = await world.enter(matchId, ANNA);
    await world.all(page.pick("match", "home"), page.pick("q1_win", "home"));
    let killedAt;
    world.onRequest = (operation, input, process) => {
      if (killedAt || process.by !== "listen" || input.TableName !== "L" || world.now < Date.parse(startAt) + 15 * MINUTE || !isFatal(operation, input)) return undefined;
      killedAt = world.now;
      return "killed";
    };
    await world.run(world.now + 60 * MINUTE, () => killedAt !== undefined);
    expect(killedAt).toBeDefined();
    const before = page.standings.rev;
    // The lease runs out, another listener comes, and no other result is known yet.
    await world.run(killedAt + 4 * MINUTE);
    world.isStopped = true;
    const id = matchId.slice(5);
    const live = world.item(2000, `live#${id}`);
    const right = rankPlayers(matchId, { rev: live.rev, state: world.stateOf(matchId), closed: JSON.parse(live.closed) }, world.playersOf(matchId));
    return { page, before, right, recorded: recordedIn(world, matchId) };
  }

  test.each([
    ["between the match and the leaderboard", (operation) => operation === "Query"],
    ["between its record and its sending", (operation) => operation === "PutItem"],
  ])("a listener killed %s: the next one sends it", async (label, isFatal) => {
    const { page, before, right, recorded } = await playKilled(isFatal);
    expect(page.standings.rev).toBeGreaterThan(before);
    expect(page.standings.rows).toEqual(right.rows);
    expect(right.rows[0].total).toBeGreaterThan(0);
    expect(recorded.rows).toEqual(right.rows);
  });
});

test("a leaderboard that takes 40 seconds does not delay the match: each point is written within 2 seconds", async () => {
  const world = createMadeUpWorld({ latency: () => 20 });
  world.post = async () => ({});
  world.freezeCalendar();
  const { matchId } = await world.finish(world.guard({ script: 1, speed: 1, delay: 60 }));
  put(Object.assign(world, { playersOf: () => [1] }), matchId, 1, "Anna", { match: "home" });
  const delays = [];
  let slow = 0;
  world.onRequest = (operation, input, { by }) => {
    if (by !== "listen") return undefined;
    if (input.TableName === "L") { slow += 1; return 40 * SECOND; }
    for (const { Put } of input.TransactItems ?? []) if (Put?.TableName === "P") delays.push(world.now - Number(Put.Item.receivedAt.N));
    return undefined;
  };
  world.at(world.now + SECOND, world.startGuards);
  await world.run(world.now + 60 * MINUTE);
  world.isStopped = true;
  expect(slow).toBeGreaterThan(5);
  expect(delays.length).toBeGreaterThan(8);
  expect(Math.max(...delays)).toBeLessThan(2 * SECOND);
});

test("200 players with the longest nicknames: the leaderboard stays under 32 KB", async () => {
  const world = createRoomWorld({ latency: () => 10 });
  world.addMatch(MATCH);
  let widest = 0;
  while (checkNickname("É".repeat(widest + 3)).ok || widest < 3) widest += 1;
  const nameOf = (n) => `${"É".repeat(widest - 1)}${String(n).padStart(3, "0")}`;
  expect([checkNickname(nameOf(0)).ok, checkNickname(`${nameOf(0)}0`).ok]).toEqual([true, false]);
  const picks = Object.fromEntries(FOOTBALL_QUESTIONS.map(({ id }) => [id, "home"]));
  for (let n = 0; n < 200; n++) put(world, MATCH, n, nameOf(n), picks);
  world.write(MATCH, { state: FINAL, closed: CLOSED, rev: 900 });
  for (const { n, side, kind, from, to } of FINAL.plays) world.plays.set(`${MATCH} ${n}`, toItem({ matchId: MATCH, n, side, kind, from: JSON.stringify(from), to: JSON.stringify(to), receivedAt: NOW }));
  const page = await world.enter(MATCH);
  await world.finish(page.sync());
  expect(page.standings.rows.length).toBe(203);
  expect(page.standings.rows[0].total).toBe(21);
  const item = Buffer.byteLength(JSON.stringify(world.room.players.get(`${MATCH} standings`)));
  const message = Buffer.byteLength(JSON.stringify(page.of("standings")[0]));
  if (process.env.SHOW_SHARES) process.stdout.write(`standings with 200 players: ${message} bytes sent, ${item} bytes recorded\n`);
  expect(Math.max(item, message)).toBeLessThan(32 * 1024);
});

describe("a page that asks", () => {
  /** A room of 50 pages and 40 players, whose match has its results. */
  async function openFull() {
    const world = createRoomWorld();
    world.addMatch(MATCH);
    world.addMatch(OTHER_MATCH);
    world.write(MATCH, { state: { ...START, phase: "playing", quarter: 1, clock: 60 }, rev: 12 });
    for (let n = 1; n <= 40; n++) put(world, MATCH, 100 + n, `Player ${n}`);
    const pages = [];
    for (let i = 0; i < 49; i++) pages.push(await world.enter(MATCH));
    return { world, pages };
  }

  test("50 at the same moment: few of them read every player, and nobody does once it is recorded", async () => {
    const { world, pages } = await openFull();
    const zoe = world.page(MATCH, { name: "Zoe", token: uuid(7) });
    await world.all(zoe.connect());
    await world.all(...pages.map((page) => page.sync()), zoe.sync());
    const first = listReadings(world, "ws");
    await world.all(...pages.map((page) => page.sync()));
    const second = listReadings(world, "ws") - first;
    // Then someone joins while everybody asks.
    await world.all(...pages.map((page) => page.sync()), zoe.join());
    const third = listReadings(world, "ws") - first - second;
    if (process.env.SHOW_SHARES) process.stdout.write(`50 sync: ${first} readings of every player, then ${second}, then ${third} with a join\n`);
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(25);
    expect(second).toBe(0);
    expect(third).toBeLessThan(25);
    for (const page of [...pages, zoe]) expect(rowOf(page.standings, "Zoe")).toMatchObject({ points: 0, isBot: false });
    await world.finish(pages[0].sync());
    expect(rowOf(pages[0].of("standings").at(-1), "Zoe")).toBeDefined();
    expect(recordedIn(world).players).toBe(41);
  });

  test("the match comes first, then the leaderboard; a failure of the leaderboard leaves the match", async () => {
    const world = createRoomWorld();
    world.addMatch(MATCH);
    const page = await world.enter(MATCH, ANNA);
    world.onRequest = (operation, input) => (input.TableName === "L" && input.Key?.sk.S === "standings" ? "fail" : undefined);
    await world.finish(page.sync());
    expect(page.received.map(({ type }) => type)).toEqual(["joined", "player_joined", "match"]);
    expect(logged()).toEqual([{ route: "live-ws", event: "sync", reason: "standings-failed", error: "InternalServerError" }]);
    world.onRequest = undefined;
    await world.finish(page.sync());
    expect(page.received.slice(3).map(({ type }) => type)).toEqual(["match", "standings"]);
  });

  test("a leaderboard of an old revision does not replace a more recent one, nor one with fewer players", async () => {
    const world = createRoomWorld();
    world.addMatch(MATCH);
    world.write(MATCH, { state: START, rev: 3 });
    put(world, MATCH, 1, "Anna");
    const page = await world.enter(MATCH);
    const more = { rev: 8, players: 2, rows: JSON.stringify([{ rank: 1, name: "Recent", isBot: false, points: 0, correct: 0, total: 0 }]) };
    world.onRequest = (operation, input) => {
      if (operation === "Query" && input.TableName === "L") world.room.players.set(`${MATCH} standings`, toItem({ matchId: MATCH, sk: "standings", expiresAt: EXPIRE_AT, ...more }));
      return undefined;
    };
    await world.finish(page.sync());
    expect(recordedIn(world)).toMatchObject({ rev: 8, players: 2 });
    more.players = 1; // as many players, at a more recent revision
    world.room.players.delete(`${MATCH} standings`);
    await world.finish(page.sync());
    expect(recordedIn(world)).toMatchObject({ rev: 8, players: 1, rows: [{ name: "Recent" }] });
    Object.assign(more, { rev: 3, players: 2 }); // the same revision, with one more player
    world.room.players.delete(`${MATCH} standings`);
    await world.finish(page.sync());
    expect(recordedIn(world)).toMatchObject({ rev: 3, players: 2 });
  });

  test("players called constructor, standings and count are players like the others", async () => {
    const world = createRoomWorld();
    world.addMatch(MATCH);
    world.write(MATCH, { state: FINAL, closed: CLOSED });
    const names = ["constructor", "standings", "count", "toString"];
    const pages = [];
    world.write(MATCH, { state: START });
    for (const [i, name] of names.entries()) pages.push(await world.enter(MATCH, { name, token: uuid(20 + i) }));
    await world.all(...pages.map((page) => page.pick("match", "home")));
    world.write(MATCH, { state: FINAL, closed: CLOSED, rev: 2 });
    for (const { n, side, kind, from, to } of FINAL.plays) world.plays.set(`${MATCH} ${n}`, toItem({ matchId: MATCH, n, side, kind, from: JSON.stringify(from), to: JSON.stringify(to), receivedAt: NOW }));
    world.room.players.delete(`${MATCH} standings`);
    await world.finish(pages[0].sync());
    expect(names.map((name) => rowOf(pages[0].standings, name))).toEqual(names.map((name) => ({ rank: expect.any(Number), name, isBot: false, points: 10, correct: 1, total: 21 })));
  });

  test("the choices of the others never come out, only their points", async () => {
    const { world, page } = await openStandings();
    world.write(MATCH, { state: FINAL, closed: CLOSED });
    await world.finish(page.sync());
    expect(JSON.stringify(page.standings)).not.toMatch(/home|away|player#/);
  });
});
