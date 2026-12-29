// The calendar without AWS and without the source: a table in memory, a list of games that the test
// changes, and a clock that only moves when the test, a wait or a request moves it.
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createGuard } from "../src/live/guard/guard.mjs";
import { createRead } from "../src/live/read/read.mjs";
import { read } from "../src/ws/store.mjs";

export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;
export const SEASON = 2027;
export const CONTACT = "guard@example.test";
export const CALENDAR_URL = "https://source.test/?q=games";
export const utc = (text) => Date.parse(`${text}Z`);

/** An entry of the source. The ground is 11 hours ahead of UTC. */
export function entry(id, startAt, { round = 1, home = `Home ${id}`, away = `Away ${id}`, ...others } = {}) {
  return {
    id, round, roundname: `Round ${round}`, year: SEASON, unixtime: startAt / 1000,
    localtime: new Date(startAt + 11 * HOUR).toISOString().slice(0, 19).replace("T", " "),
    date: "not the true time", tz: "+10:00", hteam: home, ateam: away, venue: "S.C.G.", complete: 0, ...others,
  };
}

/** Interprets the few DynamoDB requests of the calendar, and throws on anything else. */
export function createTable() {
  const items = new Map();
  const idOf = ({ season, sk }) => `${season.N} ${sk.S}`;
  const operations = {
    GetItem: ({ Key }) => ({ Item: structuredClone(items.get(idOf(Key))) }),
    PutItem: ({ Item, ...others }) => {
      expect(Object.keys(others)).toEqual(["TableName"]);
      items.set(idOf(Item), structuredClone(Item));
      return {};
    },
    Query: ({ KeyConditionExpression, ExpressionAttributeValues: values }) => {
      expect(KeyConditionExpression).toBe("season = :season AND sk < :addresses");
      const found = [...items.values()].filter(({ season, sk }) => season.N === values[":season"].N && sk.S < values[":addresses"].S);
      return { Items: structuredClone(found.sort((a, b) => (a.sk.S < b.sk.S ? -1 : 1))) };
    },
    UpdateItem: ({ Key, UpdateExpression, ConditionExpression, ExpressionAttributeNames: names = {}, ExpressionAttributeValues: values }) => {
      const item = structuredClone(items.get(idOf(Key)));
      if (ConditionExpression) {
        const isMet = {
          "attribute_not_exists(dueAt)": () => item?.dueAt === undefined,
          "dueAt = :before": () => item?.dueAt?.N === values[":before"].N,
        }[ConditionExpression];
        if (!isMet()) throw Object.assign(new Error("The conditional request failed"), { name: "ConditionalCheckFailedException" });
      }
      const next = item ?? structuredClone(Key);
      const field = (name) => (name.startsWith("#") ? names[name] : name);
      const [, set, removed] = /^SET (.+?)(?: REMOVE (.+))?$/.exec(UpdateExpression);
      for (const part of set.split(", ")) {
        const [name, value] = part.split(" = ");
        expect(values[value], value).toBeDefined();
        next[field(name)] = values[value];
      }
      for (const name of removed?.split(", ") ?? []) delete next[field(name)];
      items.set(idOf(Key), next);
      return {};
    },
  };
  return { items, send: async (operation, input) => { await null; return operations[operation](input); } };
}

export function createCalendar({ now = utc("2027-03-01T00:00:00"), games = [], isLiveEnabled = true, readContact = async () => CONTACT } = {}) {
  const { items, send } = createTable();
  const world = {
    now, games, items,
    calls: [],           // the requests to the source
    requests: [],        // { operation, sk, at }: the requests to the table
    latency: 0,          // the duration of a request to the table, in ms
    before: undefined,   // called before each request to the table: it can fail
    answer: undefined,   // replaces the answer of the source
  };
  const request = async (operation, input) => {
    await world.before?.(operation, input);
    world.requests.push({ operation, sk: (input.Key ?? input.Item)?.sk.S, at: world.now });
    world.now += world.latency;
    return send(operation, input);
  };
  const guardWith = (options) => createGuard({
    isLiveEnabled, send: request, table: "T", season: SEASON, readContact, now: () => world.now,
    wait: async (ms) => { world.now += ms; },
    fetch: async (url, options) => {
      world.calls.push({ url, ...options });
      return world.answer ? world.answer() : Response.json({ games: world.games });
    },
    calendarUrl: CALENDAR_URL, calendarLimitMs: 15_000,
    ...options,
  });
  const createReader = (options) => createRead({
    send: request, now: () => world.now, table: "T", season: SEASON, isLiveEnabled, ...options,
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
