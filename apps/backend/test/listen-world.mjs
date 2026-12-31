// The live scores without AWS and without the source: the guard, the listeners, the tables and a source that
// plays a made-up match. The clock is simulated: it jumps to the next timer once nothing else can move.
import { makeRng } from "../../../packages/engine/src/index.ts";
import { createGuard } from "../src/live/guard/guard.mjs";
import { createListen } from "../src/live/listen/listen.mjs";
import { read } from "../src/ws/store.mjs";
import { createTable } from "./live-table.mjs";
import { CONTACT, EXPIRE_AT, MINUTE, SEASON, entry, gameUrl, utc } from "./live-world.mjs";

export const ID = 40308;
export const MATCH_ID = `${SEASON}-${ID}`;
export const START = utc("2027-03-20T05:00:00");
export const FOUR_ZEROS = { hscore: 0, hgoals: 0, hbehinds: 0, ascore: 0, agoals: 0, abehinds: 0 };

const NEVER = new Promise(() => {});
const encoder = new TextEncoder();
const aborted = () => new DOMException("aborted", "AbortError");

/** Timers in order of time, then of creation. */
export function createHeap() {
  const heap = [];
  const isBefore = (a, b) => a.time < b.time || (a.time === b.time && a.order < b.order);
  let order = 0;
  return {
    get size() { return heap.length; },
    get next() { return heap[0]; },
    push(timer) {
      timer.order = order++;
      let i = heap.push(timer) - 1;
      for (let up; i > 0 && isBefore(timer, heap[up = (i - 1) >> 1]); i = up) [heap[i], heap[up]] = [heap[up], heap[i]];
    },
    pop() {
      const [first] = heap;
      const last = heap.pop();
      if (heap.length === 0) return first;
      heap[0] = last;
      for (let i = 0; ;) {
        let least = i;
        for (const child of [2 * i + 1, 2 * i + 2]) if (child < heap.length && isBefore(heap[child], heap[least])) least = child;
        if (least === i) return first;
        [heap[i], heap[least]] = [heap[least], heap[i]];
        i = least;
      }
    },
  };
}

/**
 * `messages`: `[{ at, event, data }]` in ms since the start of the match, which really starts at `kickoff`.
 * `latency()` gives the duration of a request to the table, `lag()` the time that a connection takes to send its
 * first message. The next ones wait for it, then come at once.
 */
export function createListenWorld({
  seed = "world", now = START - 20 * MINUTE, messages = [], kickoff = START, latency = () => 10, lag = () => 0,
  isLiveEnabled = true, quarterCloseLeadMs = 0, readContact = async () => CONTACT, games = [entry(ID, START)],
} = {}) {
  const rng = makeRng(`${seed}:world`);
  const between = (min, max) => min + Math.floor(rng() * (max - min + 1));
  const { items, plays, room, perform } = createTable();

  // ----- Clock -----
  const timers = createHeap();
  const at = (time, action) => {
    const timer = { time, action };
    timers.push(timer);
    return timer;
  };
  const sleep = (ms) => new Promise((resolve) => { at(world.now + ms, resolve); });
  /** Lets everything that does not wait for the clock end. Much faster than a turn of the event loop. */
  const settle = async () => { for (let i = 0; i < 60; i++) await null; };

  const world = {
    now, items, plays, room, games, rng, between,
    listeners: [],            // every listener started: { launch, isDead, isDone, timers, connections }
    launches: [],             // { at, launch }: the calls made by the guard
    opened: [],               // { at, listener }: the calls to the source
    writes: [],               // { at, runId, rev, listener }: the writes of the match that succeeded
    refused: [],              // the same, refused
    faults: [],               // what must never happen
    maxConnections: 0,
    copies: () => 1,          // how many times a launch is delivered
    onRequest: undefined,     // (operation, input, listener) → "fail", "lost", "late", "killed" or "killed-lost"
    post: async () => { throw new Error("nobody is in the room"); },
    onOpen: undefined,        // (listener) → a status, "unreachable" or "silent"
  };
  const item = (sk) => read(items.get(`${SEASON} ${sk}`));
  const connections = () => world.listeners.flatMap((listener) => [...listener.connections]);

  // ----- The source -----
  let sent = messages.map((message) => ({ ...message, at: kickoff + message.at }));
  /** The `game` sent when a connection opens: the whole state at that time. */
  function snapshot(time) {
    const game = { id: ID, ...FOUR_ZEROS, complete: 0, is_final: 0, timestr: null };
    for (const { at: sentAt, event, data } of sent) {
      if (sentAt > time) break;
      if ("timestr" in data) game.timestr = data.timestr;
      if (event === "timestr") continue;
      Object.assign(game, event === "score" ? data.score : data, { id: ID });
    }
    return { event: "game", data: game };
  }
  const encode = ({ event, data }) => `event: ${event}\ndata: ${JSON.stringify(event === "game" ? { id: ID, ...data } : { ...data, gameid: ID })}\n\n`;

  function createStream(listener, signal, lagMs) {
    const chunks = [];
    let ending; // { error } once there is nothing more to read
    let ring;
    const wake = () => { ring?.(); ring = undefined; };
    const connection = {
      listener, isMute: false,
      readyAt: world.now + lagMs, // nothing is sent before
      send(text) {
        if (connection.isMute || ending) return;
        const bytes = encoder.encode(text);
        const cut = rng() < 0.1 ? between(1, bytes.length - 1) : bytes.length;
        chunks.push(bytes.subarray(0, cut), ...(cut < bytes.length ? [bytes.subarray(cut)] : []));
        wake();
      },
      close(error) {
        ending ??= { error };
        listener.connections.delete(connection);
        wake();
      },
    };
    signal.addEventListener("abort", () => { chunks.length = 0; connection.close(aborted()); }, { once: true });
    listener.connections.add(connection);
    world.maxConnections = Math.max(world.maxConnections, connections().length);

    const openedAt = world.now;
    const first = encode(snapshot(openedAt));
    if (world.isTalking !== false) at(connection.readyAt, () => connection.send(first));
    let index = sent.findIndex((message) => message.at > openedAt);
    (function follow() {
      if (index < 0 || index >= sent.length || ending) return;
      const message = sent[index++];
      at(Math.max(message.at, connection.readyAt), () => { connection.send(encode(message)); follow(); });
    })();
    (function comment() {
      at(world.now + 10_000, () => { if (!ending) { connection.send(": ping\n"); comment(); } });
    })();
    return {
      async* [Symbol.asyncIterator]() {
        try {
          for (;;) {
            if (chunks.length > 0) yield chunks.shift();
            else if (ending?.error) throw ending.error;
            else if (ending) return;
            else await new Promise((resolve) => { ring = resolve; });
          }
        } finally {
          connection.close();
        }
      },
    };
  }

  const fetchFor = (listener) => async (url, { signal }) => {
    if (url.includes("calendar")) return { status: 200, ok: true, json: async () => ({ games: world.games }) };
    world.opened.push({ at: world.now, url, listener });
    const outcome = world.onOpen?.(listener);
    if (outcome === "silent") return new Promise((resolve, reject) => { signal.addEventListener("abort", () => reject(aborted()), { once: true }); });
    await sleep(between(50, 500));
    if (listener.isDead) return NEVER;
    if (signal.aborted) throw aborted();
    if (outcome === "unreachable") throw Object.assign(new TypeError(`failed for ${CONTACT}`), { cause: { code: "ECONNREFUSED" } });
    if (outcome) return { status: outcome, body: null };
    return { status: 200, body: createStream(listener, signal, lag()) };
  };

  // ----- The table -----
  const writers = new Map(); // lease → listener
  /** Checks each write of the match: one writer for each lease, `rev` goes up, a closed question stays as it is. */
  function performFor(listener, operation, input) {
    const update = operation === "TransactWriteItems" ? input.TransactItems[0].Update : input;
    const values = update.ExpressionAttributeValues;
    const isSave = values?.[":rev"] !== undefined && values[":runId"] !== undefined;
    const before = isSave && item(`live#${ID}`);
    const write = isSave && { at: world.now, runId: values[":runId"].S, rev: Number(values[":rev"].N), listener };
    let answer;
    try {
      answer = perform(operation, input);
    } catch (error) {
      if (isSave) world.refused.push(write);
      throw error;
    }
    if (!isSave) return answer;
    const after = item(`live#${ID}`);
    if (before.runId !== write.runId) world.faults.push("written without the lease");
    if (!writers.has(write.runId)) writers.set(write.runId, listener);
    if (writers.get(write.runId) !== listener) world.faults.push("two writers under one lease");
    if (!((before.rev ?? 0) < after.rev)) world.faults.push("rev went back");
    const closed = JSON.parse(after.closed);
    for (const [id, totals] of Object.entries(JSON.parse(before.closed ?? "{}"))) {
      if (JSON.stringify(closed[id]) !== JSON.stringify(totals)) world.faults.push(`${id} opened again`);
    }
    world.writes.push(write);
    return answer;
  }

  const sendFor = (listener) => async (operation, input) => {
    const outcome = world.onRequest?.(operation, input, listener);
    const total = latency();
    const timeout = () => Object.assign(new DOMException("time limit", "TimeoutError"));
    if (outcome === "fail") {
      await sleep(total);
      if (listener.isDead) return NEVER;
      throw Object.assign(new Error("x"), { name: "InternalServerError" });
    }
    if (outcome === "late") {
      at(world.now + between(5_000, 20_000), () => { try { performFor(listener, operation, input); } catch { /* refused */ } });
      await sleep(5_000);
      if (listener.isDead) return NEVER;
      throw timeout();
    }
    if (outcome === "killed" || outcome === "killed-lost") world.kill(listener);
    if (outcome === "killed-lost") return NEVER;
    await sleep(total / 2);
    let answer, error;
    try {
      answer = performFor(listener, operation, input);
    } catch (e) {
      error = e;
    }
    await sleep(outcome === "lost" ? 5_000 : total / 2);
    if (listener.isDead) return NEVER;
    if (outcome === "lost") throw timeout();
    if (error) throw error;
    return answer;
  };

  // ----- The functions -----
  const waitFor = (listener) => (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    let isOver = false;
    listener.timers += 1;
    const end = () => {
      if (isOver) return;
      isOver = true;
      listener.timers -= 1;
      signal?.removeEventListener("abort", end);
      if (!listener.isDead) resolve();
    };
    at(world.now + ms, end);
    signal?.addEventListener("abort", end, { once: true });
  });
  const createProcess = (launch) => ({ launch, isDead: false, isDone: false, timers: 0, connections: new Set() });
  let ids = 0;

  /** Starts a listener, as AWS does. A dead listener never does anything again. */
  world.listen = (launch) => {
    const listener = createProcess(launch);
    world.listeners.push(listener);
    listener.promise = createListen({
      isLiveEnabled, send: sendFor(listener), matchesTable: "M", playsTable: "P", playersTable: "L", playersExpireAt: EXPIRE_AT, connectionsTable: "C", readContact,
      fetch: fetchFor(listener), post: (input, signal) => world.post(input, signal), now: () => world.now, wait: waitFor(listener), newId: () => `run-${++ids}`,
      eventsUrl: (id) => `https://source.test/events/${id}`, quarterCloseLeadMs,
    })(launch).then(() => {
      listener.isDone = true;
      listener.endedAt = world.now;
      if (listener.timers > 0) world.faults.push("a timer was left");
      if (listener.connections.size > 0) world.faults.push("a connection was left open");
    });
    return listener;
  };
  world.kill = (listener) => {
    listener.isDead = true;
    for (const connection of [...listener.connections]) connection.close();
  };
  world.guard = () => {
    const process = createProcess();
    return createGuard({
      isLiveEnabled, send: sendFor(process), table: "M", playsTable: "P", playersTable: "L", playersExpireAt: EXPIRE_AT, season: SEASON, readContact, fetch: fetchFor(process),
      now: () => world.now, wait: waitFor(process), newId: () => `launch-${++ids}`,
      startListener: async (launch) => {
        world.launches.push({ at: world.now, launch });
        for (let i = 0; i < world.copies(); i++) at(world.now + between(50, 900) + i * between(0, 3_000), () => { world.listen(launch); });
      },
      calendarUrl: "https://source.test/calendar", gameUrl, calendarLimitMs: 15_000,
    })();
  };

  /** Moves the clock from timer to timer until `isOver()`, or until `time`. */
  world.run = async (time, isOver = () => false) => {
    for (;;) {
      await settle();
      if (isOver()) return;
      if (!timers.next || timers.next.time > time) break;
      const timer = timers.pop();
      world.now = Math.max(world.now, timer.time);
      timer.action();
    }
    world.now = Math.max(world.now, time);
  };
  /** Starts the guard now, then every minute. */
  world.startGuards = () => {
    (function next() {
      world.guard().catch((error) => world.faults.push(`guard: ${error.stack}`));
      at(world.now + MINUTE, next);
    })();
  };
  /** Runs a listener from its launch, as if the guard had just booked it. */
  world.launch = (launchId = `launch-${++ids}`) => {
    const key = `${SEASON} live#${ID}`;
    items.set(key, { ...(items.get(key) ?? { season: { N: String(SEASON) }, sk: { S: `live#${ID}` } }), launchId: { S: launchId }, launchedAt: { N: String(world.now) } });
    return world.listen({ matchId: MATCH_ID, launchId, startAt: START });
  };
  /** The source says something new now. */
  world.say = (event, data) => {
    const message = { at: world.now, event, data };
    sent = [...sent, message];
    for (const connection of connections()) {
      if (connection.readyAt <= world.now) connection.send(encode(message));
      else at(connection.readyAt, () => connection.send(encode(message)));
    }
  };
  world.connections = connections;
  world.at = at;
  world.isEnded = () => items.get(`${SEASON} live#${ID}`)?.endedAt !== undefined;
  world.live = () => item(`live#${ID}`);
  world.plays = () => [...plays.values()].map(read).sort((a, b) => a.n - b.n)
    .map(({ from, to, ...play }) => ({ ...play, from: JSON.parse(from), to: JSON.parse(to) }));
  world.state = () => ({ ...JSON.parse(world.live().state), plays: world.plays().map(({ matchId, ...play }) => play) });
  world.closed = () => JSON.parse(world.live().closed ?? "{}");
  return world;
}

export const clockLabel = (quarter, seconds) =>
  `Q${quarter} ${String(Math.floor(seconds / 60)).padStart(2)}:${String(seconds % 60).padStart(2, "0")}`;
/** The totals as the source gives them. */
export const totalsOf = (hgoals, hbehinds, agoals = 0, abehinds = 0) =>
  ({ hscore: 6 * hgoals + hbehinds, hgoals, hbehinds, ascore: 6 * agoals + abehinds, agoals, abehinds });
