// The calendar without AWS and without the source: a table in memory, a list of games that the test
// changes, and a clock that only moves when the test, a wait or a request moves it.
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createGuard } from "../src/live/guard/guard.mjs";
import { createRead } from "../src/live/read/read.mjs";
import { read } from "../src/ws/store.mjs";
import { createTable } from "./live-table.mjs";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const SEASON = 2027;
export const CONTACT = "guard@example.test";
export const CALENDAR_URL = "https://source.test/?q=games";
export const gameUrl = (id) => `https://source.test/?q=games;game=${id}`;
export const EXPIRE_AT = 1_822_521_600; // when the players are deleted
export const utc = (text) => Date.parse(`${text}Z`);

/** An entry of the source. The ground is 11 hours ahead of UTC. */
export function entry(id, startAt, { round = 1, home = `Home ${id}`, away = `Away ${id}`, ...others } = {}) {
  return {
    id, round, roundname: `Round ${round}`, year: SEASON, unixtime: startAt / 1000,
    localtime: new Date(startAt + 11 * HOUR).toISOString().slice(0, 19).replace("T", " "),
    date: "not the true time", tz: "+10:00", hteam: home, ateam: away, venue: "S.C.G.", complete: 0, ...others,
  };
}

export function createCalendar({ now = utc("2027-03-01T00:00:00"), games = [], isLiveEnabled = true, readContact = async () => CONTACT } = {}) {
  const { items, plays, room, perform } = createTable();
  const world = {
    now, games, items, plays, room,
    calls: [],           // the requests to the source
    requests: [],        // { operation, sk, table, at }: the requests to the table
    latency: 0,          // the duration of a request to the table, in ms
    before: undefined,   // called before each request to the table: it can fail
    answer: undefined,   // replaces the answer of the source
    launches: [],        // the calls of rally-live-listen
  };
  let launchCount = 0;
  const request = async (operation, input) => {
    await world.before?.(operation, input);
    world.requests.push({ operation, sk: (input.Key ?? input.Item)?.sk.S, table: input.TableName, at: world.now });
    world.now += world.latency;
    return perform(operation, input);
  };
  const guardWith = (options) => createGuard({
    isLiveEnabled, send: request, table: "T", season: SEASON, playsTable: "P", playersTable: "L", playersExpireAt: EXPIRE_AT, readContact, now: () => world.now,
    wait: async (ms) => { world.now += ms; },
    fetch: async (url, options) => {
      world.calls.push({ url, ...options });
      return world.answer ? world.answer(url) : Response.json({ games: world.games });
    },
    newId: () => `launch-${++launchCount}`,
    startListener: async (launch) => { world.launches.push(launch); },
    calendarUrl: CALENDAR_URL, gameUrl, calendarLimitMs: 15_000,
    ...options,
  });
  const createReader = (options) => createRead({
    send: request, now: () => world.now, table: "T", playsTable: "P", playersTable: "L", connectionsTable: "C", maxConnections: 50, season: SEASON, isLiveEnabled, ...options,
  });
  const item = (sk) => read(items.get(`${SEASON} ${sk}`));
  return Object.assign(world, {
    guardWith, createReader, item,
    guard: guardWith(),
    match: (id) => item(`match#${id}`),
    agenda: () => item("agenda"),
    writes: () => world.requests.filter(({ operation }) => operation === "PutItem" || operation === "UpdateItem"),
    /** Moves the clock to the next reading, then runs it. */
    async readAgain(games = world.games) {
      world.games = games;
      world.now = Math.max(world.now, world.agenda()?.dueAt ?? 0);
      await world.guard();
    },
  });
}

/** Keeps the logs of a test. After each test, none of them may contain the contact address. */
export function watchLiveLogs() {
  let logs;
  beforeEach(() => {
    logs = [];
    for (const method of ["log", "info", "warn", "error", "debug"]) {
      vi.spyOn(console, method).mockImplementation((...args) => { logs.push(args.map(String).join(" ")); });
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const line of logs) expect(line).not.toMatch(/example\.test|guard@/);
  });
  return { logged: () => logs.map((line) => JSON.parse(line)) };
}
