// The live scores on the preview, without AWS: the guard, the listeners, the public address and the replay share
// their tables, and the source is the made-up one of the product. The clock jumps from timer to timer.
import { expect } from "vitest";
import { FOOTBALL_QUESTIONS, answersOf, makeRng } from "../../../packages/engine/src/index.ts";
import { createGuard } from "../src/live/guard/guard.mjs";
import { createListen } from "../src/live/listen/listen.mjs";
import { createReplay } from "../src/live/listen/replay.mjs";
import { createRead } from "../src/live/read/read.mjs";
import { read } from "../src/ws/store.mjs";
import { createTable } from "./live-table.mjs";
import { EXPIRE_AT, MINUTE, SEASON, gameUrl, utc } from "./live-world.mjs";
import { createHeap } from "./listen-world.mjs";
import { ROOM_TABLES } from "./live-room-table.mjs";

export const NOW = utc("2027-01-10T10:00:00");
export { EXPIRE_AT };
export const SLUG = "2000-01-01-test-home-v-test-away";
const NEVER = new Promise(() => {});

/** The tables, by name. The recordings are here, the others in live-table.mjs. */
function createTables() {
  const { items, plays, room, begin } = createTable();
  const recordings = new Map(); // `runId n` → item
  const others = {
    PutItem({ Item, ConditionExpression, ExpressionAttributeNames, ExpressionAttributeValues }) {
      expect([ConditionExpression, ExpressionAttributeNames]).toEqual(["attribute_not_exists(#n) OR #listener = :listener", { "#n": "n", "#listener": "listener" }]);
      const key = `${Item.runId.S} ${Item.n.N}`;
      const before = recordings.get(key);
      if (before && before.listener.S !== ExpressionAttributeValues[":listener"].S) throw Object.assign(new Error("x"), { name: "ConditionalCheckFailedException" });
      recordings.set(key, structuredClone(Item));
      return {};
    },
    Query({ KeyConditionExpression, ExpressionAttributeValues }) {
      expect(KeyConditionExpression).toBe("runId = :runId");
      const found = [...recordings.values()].filter(({ runId }) => runId.S === ExpressionAttributeValues[":runId"].S);
      return { Items: structuredClone(found.sort((a, b) => a.n.N - b.n.N)) };
    },
  };
  return {
    items, plays, recordings, room,
    begin(operation, input) {
      if (input.TableName === "R") return () => others[operation](input);
      const isPlays = operation === "Query" && input.KeyConditionExpression.startsWith("matchId");
      if (operation !== "TransactWriteItems" && !ROOM_TABLES.includes(input.TableName)) expect(input.TableName).toBe(isPlays ? "P" : "M");
      return begin(operation, input);
    },
  };
}

export function createMadeUpWorld({ seed = "world", now = NOW, isPreview = true, isLiveEnabled = true, quarterCloseLeadMs = 0, latency } = {}) {
  const rng = makeRng(`${seed}:made-up`);
  const between = (min, max) => min + Math.floor(rng() * (max - min + 1));
  const { items, plays, recordings, room, begin } = createTables();
  const world = {
    now, items, plays, recordings, room, rng, between,
    listeners: [],        // { launch, isDead, isDone, timers }
    launches: [],
    requests: [],         // { operation, input, by, at }: `by` is "guard", "listen", "read" or "replay"
    outside: [],          // the calls to the source or to the contact: there must be none
    onRequest: undefined, // (operation, input, process) → "fail", "throttled", "killed", or how long it takes in ms
    fetch: undefined,     // of a real match
    post: undefined,      // (input, signal, process): a message to a connection of the room
  };

  const timers = createHeap();
  const at = (time, action) => { timers.push({ time, action }); };
  const sleep = (ms) => new Promise((resolve) => { at(world.now + ms, resolve); });
  const settle = async () => { for (let i = 0; i < 60; i++) await null; };

  const waitFor = (process) => (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let isOver = false;
    process.timers += 1;
    const end = () => {
      if (isOver) return;
      isOver = true;
      process.timers -= 1;
      signal?.removeEventListener("abort", end);
      if (!process.isDead) resolve();
    };
    at(world.now + ms, end);
    signal?.addEventListener("abort", end, { once: true });
  });

  const sendFor = (process) => async (operation, input) => {
    world.requests.push({ operation, input, by: process.by, at: world.now });
    const outcome = world.onRequest?.(operation, input, process);
    if (outcome === "killed") process.isDead = true;
    const end = outcome === "fail" || outcome === "throttled" ? undefined : begin(operation, input);
    const total = typeof outcome === "number" ? outcome : latency?.() ?? between(5, 100);
    await sleep(total / 2);
    let answer, error;
    try {
      if (outcome === "fail") throw Object.assign(new Error("x"), { name: "InternalServerError" });
      if (outcome === "throttled") {
        throw Object.assign(new Error("x"), { name: "TransactionCanceledException", CancellationReasons: input.TransactItems.map(() => ({ Code: "ThrottlingError" })) });
      }
      answer = end();
    } catch (e) {
      error = e;
    }
    await sleep(total / 2);
    if (process.isDead) return NEVER;
    if (error) throw error;
    return answer;
  };
  const createProcess = (by, launch) => ({ by, launch, isDead: false, isDone: false, timers: 0 });
  const outside = (what) => async (...args) => {
    if (what === "fetch" && world.fetch) return world.fetch(...args);
    world.outside.push(what);
    if (what === "contact" && world.fetch) return "guard@example.test";
    throw new Error(`${what} was called`);
  };

  let ids = 0;
  world.listen = (launch) => {
    const process = createProcess("listen", launch);
    world.listeners.push(process);
    process.promise = createListen({
      isPreview, isLiveEnabled, send: sendFor(process), matchesTable: "M", playsTable: "P", recordingsTable: "R", recordingsExpireAt: EXPIRE_AT, playersTable: "L", playersExpireAt: EXPIRE_AT,
      connectionsTable: "C", post: (input, signal) => world.post(input, signal, process),
      readContact: outside("contact"), fetch: outside("fetch"), now: () => world.now, wait: waitFor(process), newId: () => `run-${++ids}`,
      eventsUrl: (id) => `https://source.test/events/${id}`, quarterCloseLeadMs, draw: world.draw ?? (() => between(0, 999)),
    })(launch).then(() => {
      process.isDone = true;
      process.stoppedAt = world.now;
      expect(process.timers).toBe(0);
    });
    return process;
  };
  /** The guard as AWS calls it. With a command, gives its answer. */
  world.guard = (event) => {
    const process = createProcess("guard");
    return createGuard({
      isPreview, isLiveEnabled, send: sendFor(process), table: "M", playsTable: "P", playersTable: "L", playersExpireAt: EXPIRE_AT, season: SEASON, readContact: outside("contact"), fetch: outside("fetch"),
      now: () => world.now, wait: waitFor(process), newId: () => `launch-${++ids}`,
      startListener: async (launch) => {
        world.launches.push({ at: world.now, launch });
        at(world.now + between(50, 900), () => { world.listen(launch); });
      },
      calendarUrl: "https://source.test/calendar", gameUrl, calendarLimitMs: 15_000,
    })(event);
  };
  const reader = createRead({ send: sendFor(createProcess("read")), now: () => world.now, table: "M", playsTable: "P", playersTable: "L", connectionsTable: "C", maxConnections: 50, season: SEASON, isLiveEnabled, isPreview });
  world.read = async (query) => {
    const { statusCode, body } = await world.finish(reader({ method: "GET", query }));
    return { statusCode, ...JSON.parse(body) };
  };
  world.replay = (recording) => world.finish(createReplay({
    isPreview, send: sendFor(createProcess("replay")), matchesTable: "M", playsTable: "P", recordingsTable: "R", quarterCloseLeadMs,
  })({ recording }));

  /** Moves the clock until `isOver()`, or until `time`. */
  world.run = async (time, isOver = () => false) => {
    for (;;) {
      await settle();
      if (isOver()) return;
      if (!timers.next || timers.next.time > time) break;
      const next = timers.pop();
      world.now = Math.max(world.now, next.time);
      next.action();
    }
    world.now = Math.max(world.now, time);
  };
  /** Moves the clock until `promise` is settled. */
  world.finish = async (promise) => {
    let isOver = false;
    const end = () => { isOver = true; };
    promise.then(end, end);
    await world.run(Infinity, () => isOver);
    return promise;
  };
  /** The calendar was just read, and is not read again: the guard only looks after the matches. */
  world.freezeCalendar = (watch = []) => {
    items.set(`${SEASON} agenda`, {
      season: { N: String(SEASON) }, sk: { S: "agenda" }, readAt: { N: String(world.now) }, dueAt: { N: "9e15" }, watch: { S: JSON.stringify(watch) },
    });
  };
  /** Starts the guard now, then every minute. */
  world.startGuards = () => {
    (function next() {
      if (world.isStopped) return;
      world.guard().catch((error) => { world.failure = error; });
      at(world.now + MINUTE, next);
    })();
  };
  world.at = at;
  Object.assign(world, { createProcess, sendFor, waitFor });
  world.item = (season, sk) => read(items.get(`${season} ${sk}`));
  world.stateOf = (matchId) => {
    const [season, id] = matchId.split("-");
    const found = [...plays.values()].map(read).filter((play) => play.matchId === matchId).sort((a, b) => a.n - b.n);
    return {
      ...JSON.parse(world.item(season, `live#${id}`).state),
      plays: found.map(({ from, to, ...play }) => ({ ...play, from: JSON.parse(from), to: JSON.parse(to) })),
    };
  };
  world.recordingOf = (matchId) => [...recordings.values()].map(read).filter(({ runId }) => runId === matchId).sort((a, b) => a.n - b.n)
    .map(({ messages, ...item }) => ({ ...item, messages: JSON.parse(messages) }));

  /** Plays a made-up match to its end, as on the preview: the command, then the guard every minute. */
  world.play = async (command) => {
    world.freezeCalendar();
    const answer = await world.finish(world.guard(command));
    at(world.now + between(1_000, MINUTE), world.startGuards);
    const [season, id] = answer.matchId.split("-");
    const isDone = () => world.item(season, `live#${id}`).endedAt !== undefined && world.listeners.every((listener) => listener.isDone || listener.isDead);
    await world.run(world.now + 7 * 60 * MINUTE, isDone);
    world.isStopped = true;
    return answer;
  };
  return world;
}

export const answersById = (state) => Object.fromEntries(FOOTBALL_QUESTIONS.map((question) => [question.id, answersOf(question, state)]));
