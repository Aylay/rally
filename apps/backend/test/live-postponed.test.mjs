// Real matches whose source changes its mind, played whole: put off, abandoned, and two at once.
import { describe, expect, test } from "vitest";
import { DAY, HOUR, MINUTE, SEASON, utc } from "./live-world.mjs";
import { uuid, watchRoomLogs } from "./live-room-world.mjs";
import { listMoved, planSeason } from "../src/live/guard/schedule.mjs";
import { createSourceWorld, lengthOf, totalsOfScript } from "./live-source-world.mjs";

const { logged } = watchRoomLogs();
const T = utc("2027-03-20T05:00:00");
const ANNA = { name: "Anna", token: uuid(1) };
const SCRIPT = 3;
const idOf = (id) => `${SEASON}-${id}`;
const slugOf = (id) => `2027-03-20-home-${id}-v-away-${id}`;
const isFinished = (world, id) => () => world.match(id).result !== undefined && world.live(id).endedAt !== undefined;
const statusOf = async (world, id) => (await world.read({ view: "match", slug: slugOf(id) })).status;

/** A page that joins one hour before the match, and answers two questions. */
async function openWith(options = {}) {
  const world = createSourceWorld({ now: T - 2 * HOUR, matches: [{ id: 1, startAt: T, script: SCRIPT }], isPreview: false, ...options });
  await world.begin();
  await world.run(T - 50 * MINUTE);
  const page = await world.enter(idOf(1), ANNA);
  await world.all(page.pick("match", "home"), page.pick("q1_win", "away"));
  expect(page.of("pick_ok").length).toBe(2);
  return { world, page, match: world.matches[0] };
}

/** The same, and the match does not start until the source gives it another time. */
async function openLate(options) {
  const opened = await openWith(options);
  opened.match.isHeld = true;
  return { ...opened, move(startAt, isHeld = false) { Object.assign(opened.match, { startAt, isHeld }); } };
}

/** The player comes back at the new time, and finds their choices. */
async function comeBack(world, id = 1) {
  const page = await world.enter(idOf(id), ANNA);
  expect(page.of("joined").at(-1)).toMatchObject({ name: "Anna", picks: { match: "home", q1_win: "away" } });
  return page;
}

function checkWhole(world, id, script) {
  expect(JSON.parse(world.live(id).state)).toMatchObject({ phase: "full", isConfirmed: true, totals: totalsOfScript(script) });
  expect(JSON.parse(world.match(id).result)).toMatchObject({ ...totalsOfScript(script), isAbandoned: false });
  expect(world.failure).toBeUndefined();
}

describe("a match put off", () => {
  test.each([["30 minutes", 30 * MINUTE, false], ["3 hours", 3 * HOUR, true], ["the next day", DAY, true]])("%s", async (label, delay, isClosed) => {
    const { world, page, move } = await openLate();
    await world.run(T + 5 * MINUTE);
    move(T + delay);
    await world.run(T + 25 * MINUTE);
    // The time changes, the address, the players and the choices do not.
    expect(world.match(1)).toMatchObject({ startAt: T + delay, follow: "followed", slug: slugOf(1) });
    expect(world.match(1).postponedAt !== undefined).toBe(isClosed);
    expect(await statusOf(world, 1)).toBe(isClosed ? "postponed" : "open");
    expect((await world.read({ view: "match", slug: slugOf(1) })).players).toBe(1);
    if (isClosed) {
      expect((await world.all(world.page(idOf(1)).connect()))[0]).toBe(404);
      await world.all(page.pick("match", "away"));
      expect(page.last()).toMatchObject({ type: "pick_rejected", reason: "not_open", kept: "home" });
      expect(world.callsOf("stream", 1).length).toBeLessThan(10);
      page.leave({ isSilent: true });
      await world.run(T + delay - 59 * MINUTE);
      expect(await statusOf(world, 1)).toBe("open");
      await comeBack(world);
    }
    await world.run(T + delay + lengthOf(SCRIPT) + 30 * MINUTE, isFinished(world, 1));
    checkWhole(world, 1, SCRIPT);
    expect(JSON.parse(world.match(1).result)).toMatchObject({ players: 1, picks: 2 });
    expect(await statusOf(world, 1)).toBe("final");
    expect(world.plays.size).toBe(Object.values(totalsOfScript(SCRIPT)).reduce((sum, { goal, behind }) => sum + goal + behind, 0));
    world.isStopped = true;
  });

  test("twice in a row, the second time 5 hours after its first time, when the guard had given up on it", async () => {
    const { world, page, move } = await openLate();
    page.leave({ isSilent: true });
    await world.run(T + 5 * MINUTE);
    move(T + 4 * HOUR, true);
    await world.run(T + 30 * MINUTE);
    expect(world.match(1).startAt).toBe(T + 4 * HOUR);
    await world.run(T + 4 * HOUR + 5 * MINUTE);
    move(T + 2 * DAY);
    await world.run(T + 5 * HOUR);
    expect([world.match(1).startAt, world.match(1).slug, await statusOf(world, 1)]).toEqual([T + 2 * DAY, slugOf(1), "postponed"]);
    await world.run(T + 2 * DAY - 30 * MINUTE);
    await comeBack(world);
    await world.run(T + 2 * DAY + 4 * HOUR, isFinished(world, 1));
    checkWhole(world, 1, SCRIPT);
    world.isStopped = true;
  });

  test("a match whose new time comes after 5 hours: the check finds it, and it is never abandoned", async () => {
    const { world, move } = await openLate();
    // The calendar no longer answers: only the check can tell.
    const { fetch } = world;
    world.fetch = (url, options) => (url.includes("calendar") && world.now > T ? Response.json({ games: [] }) : fetch(url, options));
    await world.run(T + 4 * HOUR);
    move(T + 9 * HOUR);
    await world.run(T + 5 * HOUR + 2 * MINUTE);
    expect(world.callsOf("game", 1).length).toBe(1);
    expect(world.match(1)).toMatchObject({ startAt: T + 9 * HOUR, postponedAt: expect.any(Number) });
    expect(world.live(1)).not.toHaveProperty("endedAt");
    await world.run(T + 13 * HOUR, isFinished(world, 1));
    checkWhole(world, 1, SCRIPT);
    world.isStopped = true;
  });

  test("while a match is late, the calendar is read every 15 minutes, and no more often", async () => {
    const { world } = await openLate();
    await world.run(T + 2 * HOUR);
    const at = world.callsOf("calendar").filter((time) => time > T);
    expect(at.length).toBeGreaterThan(6);
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThan(14 * MINUTE);
    world.isStopped = true;
  });

  test("a match that has started keeps its time, whatever the calendar says", async () => {
    const { world, match } = await openWith();
    await world.run(T + 20 * MINUTE);
    const { fetch } = world;
    world.fetch = async (url, options) => {
      if (!url.includes("calendar")) return fetch(url, options);
      const { games } = await (await fetch(url, options)).json();
      return Response.json({ games: games.map((game) => ({ ...game, unixtime: (T + DAY) / 1000 })) });
    };
    await world.run(T + lengthOf(SCRIPT) + 30 * MINUTE, isFinished(world, 1));
    expect([world.match(1).startAt, world.match(1).postponedAt, match.startAt]).toEqual([T, undefined, T]);
    checkWhole(world, 1, SCRIPT);
    world.isStopped = true;
  });

  test("on the time of another followed match: both are played, and nothing of one goes to the other", async () => {
    const { world, page, move } = await openLate({ matches: [{ id: 1, startAt: T, script: SCRIPT }, { id: 2, startAt: T + 4 * HOUR, script: 8 }] });
    page.leave({ isSilent: true });
    expect(world.match(2).follow).toBe("followed");
    await world.run(T + 5 * MINUTE);
    move(T + 4 * HOUR + 20 * MINUTE);
    await world.run(T + 3 * HOUR + 40 * MINUTE);
    expect([world.match(1).follow, world.match(2).follow, world.match(2).startAt]).toEqual(["followed", "followed", T + 4 * HOUR]);
    const back = await comeBack(world);
    const other = await world.enter(idOf(2), { name: "Ben", token: uuid(2) });
    await world.all(other.pick("match", "away"));
    await world.run(T + 9 * HOUR, () => isFinished(world, 1)() && isFinished(world, 2)());
    checkWhole(world, 1, SCRIPT);
    checkWhole(world, 2, 8);
    expect([1, 2].map((id) => JSON.parse(world.match(id).result)).map(({ players, picks }) => [players, picks])).toEqual([[1, 2], [1, 1]]);
    expect(JSON.stringify(back.received)).not.toContain("Ben");
    expect(JSON.stringify(other.received)).not.toContain("Anna");
    world.isStopped = true;
  });
});

describe("the plan of the season", () => {
  const game = (id, startAt, round = 1) => ({ id, round, roundName: `Round ${round}`, home: `H${id}`, away: `A${id}`, venue: "V", startAt, localTime: new Date(startAt).toISOString().slice(0, 16), slug: `s-${id}-v-x` });
  const putOff = { ...game(1, T + DAY), follow: "followed", postponedAt: T };

  test("a match put off stays followed when the time of its round is no longer confirmed", () => {
    const games = [game(1, T + DAY), game(2, T + 3 * DAY), game(3, T + 3 * DAY)];
    const matches = planSeason({ season: SEASON, games, recorded: [putOff], now: T });
    expect(matches.map(({ id, follow }) => [id, follow])).toEqual([[1, "followed"], [2, "unconfirmed"], [3, "unconfirmed"]]);
    expect(matches[0]).toEqual(putOff);
  });

  test("a match put off only takes a time to come, and only its time changes", () => {
    expect(listMoved({ games: [game(1, T - HOUR)], recorded: [putOff], now: T })).toEqual([]);
    const games = [{ ...game(1, T + 2 * DAY), home: "Other", slug: "other-v-x" }];
    expect(listMoved({ games, recorded: [putOff], now: T })).toEqual([putOff]);
    const [match] = planSeason({ season: SEASON, games, recorded: [putOff], now: T + HOUR, movable: new Set([1]) });
    expect(match).toEqual({ ...putOff, startAt: T + 2 * DAY, localTime: games[0].localTime, postponedAt: T + HOUR });
  });
});

describe("a match that never ends", () => {
  test("its listener, still alive, is stopped after 5 hours; the last check confirms the match", async () => {
    const { world, match } = await openWith();
    match.stopsAt = T + 100 * MINUTE;
    await world.run(T + 5 * HOUR - MINUTE);
    expect([world.live(1).endedAt, world.callsOf("game", 1).length, world.listeners.some(({ isDone }) => !isDone)]).toEqual([undefined, 0, true]);
    await world.run(T + 5 * HOUR + 2 * MINUTE);
    expect(world.live(1)).toMatchObject({ abandonedAt: expect.any(Number), endedAt: expect.any(Number) });
    expect(world.listeners.every(({ isDone }) => isDone)).toBe(true);
    expect(logged().some(({ reason, why }) => reason === "stopped" && why === "replaced")).toBe(true);
    expect(await statusOf(world, 1)).toBe("abandoned");
    expect((await world.read({ view: "season" })).past).toMatchObject([{ id: idOf(1), isAbandoned: true, players: 1 }]);
    const { launches: { length } } = world;
    delete match.stopsAt;
    await world.run(T + 30 * HOUR, () => world.live(1).frozenAt !== undefined);
    await world.run(world.now + MINUTE);
    expect(world.launches.length).toBe(length);
    expect(world.live(1)).not.toHaveProperty("abandonedAt");
    checkWhole(world, 1, SCRIPT);
    expect(world.callsOf("game", 1).length).toBe(2);
    expect(await statusOf(world, 1)).toBe("final");
    world.isStopped = true;
  });
});
