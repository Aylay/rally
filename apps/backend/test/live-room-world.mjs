// The room of a match without AWS: rally-live-ws, its tables, its connections and pages that follow the rule of the
// messages. On top of made-up-world.mjs, which has the guard, the listeners, the public address and the clock.
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createFootballMatch, withPresent } from "../../../packages/engine/src/index.ts";
import { answersIn } from "../src/live/made-up.mjs";
import { createRoom } from "../src/live/ws/room.mjs";
import { createStore } from "../src/live/ws/store.mjs";
import { read } from "../src/ws/store.mjs";
import { EXPIRE_AT, createMadeUpWorld } from "./made-up-world.mjs";

export const ORIGIN = "https://rally.test";
export const HOUR = 3_600_000;
export const MATCH = "2027-40308";
export const OTHER_MATCH = "2027-40309";
export const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
export const toItem = (fields) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === "number" ? { N: String(value) } : { S: value }]));
/** The untouched match, as a page has it. */
const { plays: noPlay, ...UNTOUCHED } = createFootballMatch();

/**
 * A page of a visitor. It follows the rule of the messages: a revision that it already has is ignored, one that
 * follows is applied, anything else asks for the whole match. The leaderboard with the highest revision is kept, and
 * whoever joins after it gets a row. With `isPatient`, the page asks again for what does not come: an answer, or the
 * leaderboard that follows a new result.
 */
function createPage(world, matchId, { name, token } = {}) {
  const page = { matchId, name, token, rev: undefined, state: undefined, plays: new Map(), closed: undefined, received: [], lives: 0, gaps: 0, isOpen: false, id: undefined, standings: undefined, isPatient: false };
  const answersNow = () => JSON.stringify(answersIn({ ...page.state, plays: [...page.plays.values()].sort((a, b) => a.n - b.n) }));
  /** Asks for the match every 10 seconds until `isMet()`, for 2 minutes. */
  const expectSoon = (isMet, tries = 12) => {
    if (!page.isPatient || tries === 0) return;
    const { id } = page;
    world.at(world.now + 10_000, () => {
      if (!page.isOpen || page.id !== id || isMet()) return;
      Promise.resolve(page.send({ action: "sync" })).catch((error) => { world.failure = error; });
      expectSoon(isMet, tries - 1);
    });
  };
  page.receive = (message) => {
    page.received.push(message);
    if (message.type === "standings") {
      if (!(message.rev < page.standings?.rev)) page.standings = { rev: message.rev, rows: message.rows };
    } else if (message.type === "player_joined") {
      const { rows, rev } = page.standings ?? {};
      if (rows && !rows.some(({ name, isBot }) => !isBot && name === message.name)) {
        page.standings = { rev, rows: withPresent(rows, [message.name]).map(({ id, ...row }) => ({ correct: 0, total: rows[0].total, ...row })) };
      }
    } else if (message.type === "live") {
      page.lives += 1;
      if (page.rev !== undefined && message.rev <= page.rev) return;
      if (page.rev === undefined || message.from > page.rev) {
        if (page.rev !== undefined) page.gaps += 1; // otherwise, its first match is still on its way
        page.sync();
        return;
      }
      const [rev, before] = [page.rev, page.isPatient && answersNow()];
      for (const { n, play } of message.changed) {
        if (play) page.plays.set(n, play);
        else page.plays.delete(n);
      }
      Object.assign(page, { rev: message.rev, state: message.state, closed: message.closed });
      if (page.isPatient && answersNow() !== before) expectSoon(() => page.standings?.rev > rev);
    } else if (message.type === "match" && !(message.rev <= page.rev)) {
      Object.assign(page, { rev: message.rev, state: message.state, closed: message.closed, plays: new Map(message.plays.map((play) => [play.n, play])) });
    }
  };
  /** Gives the status of `$connect`. */
  page.connect = async () => {
    page.id = `c${++world.connectionCount}`;
    const { statusCode } = await world.handle({ route: "$connect", connectionId: page.id, headers: { Origin: ORIGIN }, query: { match: matchId } });
    page.isOpen = statusCode === 200;
    if (page.isOpen) world.sockets.set(page.id, page);
    return statusCode;
  };
  /** The connection closes. `isSilent`: AWS does not know it yet. */
  page.leave = ({ isSilent = false } = {}) => {
    page.isOpen = false;
    world.sockets.delete(page.id);
    return isSilent ? undefined : world.handle({ route: "$disconnect", connectionId: page.id });
  };
  page.send = (message) => (page.isOpen ? world.handle({ route: message.action, connectionId: page.id, body: JSON.stringify(message) }) : undefined);
  page.join = (fields) => page.send({ action: "join", v: 1, name, token, ...fields });
  page.pick = (questionId, choice) => page.send({ action: "pick", questionId, choice });
  page.sync = () => {
    const from = page.received.length;
    const has = (type) => page.received.slice(from).some((message) => message.type === type);
    expectSoon(() => has("match") && has("standings"));
    return page.send({ action: "sync" });
  };
  page.of = (type) => page.received.filter((message) => message.type === type);
  page.last = () => page.received.at(-1);
  return page;
}

/**
 * `onPost(connectionId, message, process)` changes what happens to a message: "error", "lost", "never" or how long it
 * takes in ms. `config`: of the room.
 */
export function createRoomWorld({ config, ...options } = {}) {
  const world = createMadeUpWorld(options);
  Object.assign(world, {
    connectionCount: 0,
    sockets: new Map(), // connection → page
    pages: [],
    events: [],         // { route, connectionId, at, statusCode }
    picks: [],          // { at, matchId, playerId, questionId, choice, seen }: the choices written, with the time of their event and the state of the match that the room has read for them
    posts: [],          // { by, connectionId, message, at }
    onPost: undefined,
    connectionsOf: (matchId) => [...world.room.connections.values()].map(read).filter(({ pk }) => pk === `match#${matchId}`).map(({ sk }) => sk),
    playersOf: (matchId) => [...world.room.players.values()].map(read).filter((item) => item.matchId === matchId && item.sk.startsWith("player#")),
    namesOf: (matchId) => [...world.room.players.values()].map(read).filter((item) => item.matchId === matchId && item.sk.startsWith("name#")),
    countOf: (matchId) => read(world.room.players.get(`${matchId} count`))?.players ?? 0,
  });

  world.post = async ({ ConnectionId: connectionId, Data }, signal, process) => {
    const message = JSON.parse(Data);
    if (process.isDead) return new Promise(() => {});
    world.posts.push({ by: process.by, connectionId, message, at: world.now });
    const outcome = world.onPost?.(connectionId, message, process);
    if (outcome === "never") return new Promise(() => {});
    if (outcome === "error") throw Object.assign(new Error("x"), { name: "InternalServerErrorException" });
    const total = typeof outcome === "number" ? outcome : world.between(4, 40);
    await new Promise((resolve) => { world.at(world.now + total / 2, resolve); });
    if (signal.aborted) throw new DOMException("aborted", "AbortError");
    const page = world.sockets.get(connectionId);
    if (!page) throw Object.assign(new Error("x"), { name: "GoneException" });
    if (outcome !== "lost") page.receive(message);
    await new Promise((resolve) => { world.at(world.now + total / 2, resolve); });
    return {};
  };

  /** Calls rally-live-ws with an event, as AWS does. */
  world.handle = async (event) => {
    const process = world.createProcess("ws");
    const at = world.now;
    const send = world.sendFor(process);
    let seen; // the state of the match, as the table gave it to the room
    const handle = createRoom({
      store: createStore({
        async send(operation, input) {
          const answer = await send(operation, input);
          if (operation === "GetItem" && input.TableName === "M" && input.Key.sk.S.startsWith("live#")) seen = answer.Item?.state && JSON.parse(answer.Item.state.S);
          if (operation === "UpdateItem" && input.TableName === "L") {
            world.picks.push({
              at, matchId: input.Key.matchId.S, playerId: input.Key.sk.S.slice("player#".length),
              questionId: input.ExpressionAttributeNames["#question"], choice: input.ExpressionAttributeValues[":choice"].S, seen,
            });
          }
          return answer;
        },
        wait: world.waitFor(process), draw: (max) => world.between(0, max - 1),
        matchesTable: "M", playsTable: "P", playersTable: "L", connectionsTable: "C", playersExpireAt: EXPIRE_AT,
      }),
      now: () => world.now, wait: world.waitFor(process),
      config: { allowedOrigins: [ORIGIN], maxConnections: 50, isLiveEnabled: true, isPreview: true, ...config },
    });
    const answer = await handle(event, (input, signal) => world.post(input, signal, process));
    expect(process.timers).toBe(0);
    world.events.push({ route: event.route, connectionId: event.connectionId, at, ...answer });
    return answer;
  };
  /** Several events at the same time, or one: their answers. */
  world.all = (...promises) => world.finish(Promise.all(promises));

  world.page = (matchId, player) => {
    const page = createPage(world, matchId, player);
    world.pages.push(page);
    return page;
  };
  /** A page that is connected and, with a nickname, has joined. */
  world.enter = async (matchId, player) => {
    const page = world.page(matchId, player);
    expect((await world.all(page.connect()))[0]).toBe(200);
    if (player) await world.all(page.join());
    return page;
  };

  /** A followed match of the calendar. */
  world.addMatch = (matchId, fields) => {
    const [season, id] = matchId.split("-");
    world.items.set(`${season} match#${id}`, toItem({
      season: Number(season), sk: `match#${id}`, round: 1, roundName: "Round 1", home: "A", away: "B", venue: "C", localTime: "x", slug: `slug-${id}`,
      startAt: world.now, follow: "followed", ...fields,
    }));
  };
  /** The match as a listener would have written it, without a listener. `script`, `clockAt`, …: of the live item. */
  world.write = (matchId, { state, closed = {}, ...fields } = {}) => {
    const [season, id] = matchId.split("-");
    const full = { ...UNTOUCHED, ...state };
    world.items.set(`${season} live#${id}`, toItem({
      season: Number(season), sk: `live#${id}`, rev: 1, state: JSON.stringify(full), closed: JSON.stringify(closed), phase: full.phase,
      sourceAt: world.now, heardAt: world.now, clockAt: world.now, ...fields,
    }));
  };
  return world;
}

const REASONS = [
  "origin", "off", "malformed", "not-preview", "unknown-match", "too-early", "too-late", "ended", "full", "length", "charset", "reserved", "unknown-connection",
  "already-joined", "taken", "match-full", "changing", "send-failed", "failed", "not_joined", "unknown_question", "unknown_choice", "locked",
  "not_open", "on_hold", "rate_limited", "expired", "standings-failed",
];

/** Keeps the logs of a test. After each test, those of the room only have known fields with known values. */
export function watchRoomLogs() {
  let logs;
  beforeEach(() => {
    logs = [];
    for (const method of ["log", "info", "warn", "error", "debug"]) {
      vi.spyOn(console, method).mockImplementation((...args) => { logs.push(JSON.parse(args.join(" "))); });
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    for (const { route, event, reason, error, failed, ...others } of logs.filter((line) => line.route === "live-ws")) {
      expect(others).toEqual({});
      expect(["$connect", "$disconnect", "join", "pick", "sync"]).toContain(event);
      expect(REASONS).toContain(reason);
      expect(["undefined", "string"]).toContain(typeof error);
      expect(error ?? "").toMatch(/^\w*$/);
      expect(["undefined", "number"]).toContain(typeof failed);
    }
  });
  return { logged: () => logs, reasons: () => logs.filter(({ route }) => route === "live-ws").map(({ reason }) => reason) };
}
