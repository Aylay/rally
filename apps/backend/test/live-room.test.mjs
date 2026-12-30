// The rules of the room of a football match, event by event: who enters, who owns a nickname, which picks count.
import { describe, expect, test } from "vitest";
import { template } from "./live-stack.mjs";
import { HOUR, MATCH, ORIGIN, OTHER_MATCH, createRoomWorld, toItem, uuid, watchRoomLogs } from "./live-room-world.mjs";
import { NOW, SLUG } from "./made-up-world.mjs";

const { reasons } = watchRoomLogs();
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const ANNA = { name: "Anna", token: uuid(1) };
const BEN = { name: "Ben", token: uuid(2) };

/** A match that starts in 30 minutes, and its room. `live`: what a listener has written of it. */
function openRoom({ live, matchId = MATCH, ...options } = {}) {
  const world = createRoomWorld(options);
  world.addMatch(matchId, { startAt: NOW + 30 * MINUTE });
  if (live) world.write(matchId, live);
  return world;
}
const playing = (quarter, clock, fields) => ({ state: { phase: "playing", quarter, clock }, ...fields });

describe("$connect", () => {
  const connect = (world, { matchId = MATCH, origin = ORIGIN, id = "x" } = {}) => world.finish(world.handle({
    route: "$connect", connectionId: id, headers: origin && { origin }, query: matchId === undefined ? undefined : { match: matchId },
  })).then(({ statusCode }) => statusCode);
  const tableRequests = (world) => world.requests.map(({ operation, input }) => [operation, (input.TableName ?? "C")]);

  test("writes two items that last 2 h 10", async () => {
    const world = openRoom();
    expect(await connect(world)).toBe(200);
    const expiresAt = Math.ceil((NOW + 130 * MINUTE) / 1000);
    expect([...world.room.connections.values()]).toEqual([
      toItem({ pk: `match#${MATCH}`, sk: "x", expiresAt }),
      toItem({ pk: "connection#x", sk: "match", matchId: MATCH, joinedAt: NOW, expiresAt }),
    ]);
  });

  test.each([undefined, "https://other.test", "null", ""])("origin %j: 403, before anything else", async (origin) => {
    const world = openRoom({ config: { isLiveEnabled: false } });
    expect(await world.finish(world.handle({ route: "$connect", connectionId: "x", headers: origin === undefined ? undefined : { origin }, query: undefined }))).toEqual({ statusCode: 403 });
    expect([world.requests, reasons()]).toEqual([[], ["origin"]]);
  });

  test("the switch is off: 503, whatever the match is", async () => {
    const world = openRoom({ config: { isLiveEnabled: false } });
    expect([await connect(world), await connect(world, { matchId: "nothing" })]).toEqual([503, 503]);
    expect(world.requests).toEqual([]);
  });

  test.each([undefined, "", "40308", "2027-", "2027-40308/x", "27-1", "2027-40308\n", `2027-${"1".repeat(30)}`])("a match written %j: 404, without reading", async (match) => {
    const world = openRoom();
    expect(await world.finish(world.handle({ route: "$connect", connectionId: "x", headers: { Origin: ORIGIN }, query: match === undefined ? null : { match } }))).toEqual({ statusCode: 404 });
    expect(world.requests).toEqual([]);
  });

  test("a match that is unknown or not followed: 404", async () => {
    const world = openRoom();
    expect(await connect(world, { matchId: "2027-1" })).toBe(404);
    for (const follow of ["skipped", "unconfirmed", "withdrawn"]) {
      world.addMatch(MATCH, { follow });
      expect(await connect(world)).toBe(404);
    }
    expect(world.room.connections.size).toBe(0);
  });

  test("a made-up match: 404 in production, without reading, and open on the preview", async () => {
    const world = openRoom({ matchId: "2000-7", config: { isPreview: false } });
    expect(await connect(world, { matchId: "2000-7" })).toBe(404);
    expect([world.requests, reasons()]).toEqual([[], ["not-preview"]]);
    expect(await connect(openRoom({ matchId: "2000-7" }), { matchId: "2000-7" })).toBe(200);
  });

  test("one hour before the start, not a second earlier, and until the match is over", async () => {
    const world = openRoom({ latency: () => 0 });
    world.addMatch(MATCH, { startAt: NOW + HOUR + SECOND });
    expect(await connect(world)).toBe(404);
    world.now += SECOND;
    expect(await connect(world)).toBe(200);
    world.write(MATCH, { state: { phase: "full", quarter: 4, isConfirmed: true } });
    expect(await connect(world, { id: "y" })).toBe(200);
    world.write(MATCH, { state: { phase: "full", quarter: 4, isConfirmed: true }, endedAt: NOW });
    expect(await connect(world, { id: "z" })).toBe(404);
    expect(reasons()).toEqual(["too-early", "ended"]);
  });

  test("a match whose end nobody has seen: until 5 hours after its start, like the guard", async () => {
    const world = openRoom({ latency: () => 0 });
    world.addMatch(MATCH, { startAt: NOW });
    world.write(MATCH, playing(4, 100));
    world.now = NOW + 5 * HOUR - 1;
    expect(await connect(world)).toBe(200);
    world.now += 1;
    expect(await connect(world, { id: "y" })).toBe(404);
    expect([reasons(), world.connectionsOf(MATCH)]).toEqual([["too-late"], ["x"]]);
  });

  test("50 connections, not 51. An expired one no longer counts, nor does one of another match", async () => {
    const world = openRoom();
    world.addMatch(OTHER_MATCH);
    const pages = [];
    for (let i = 0; i < 50; i++) pages.push(await world.enter(MATCH));
    expect(await connect(world)).toBe(503);
    expect(await connect(world, { matchId: OTHER_MATCH })).toBe(200);
    await world.finish(pages[0].leave());
    expect(await connect(world)).toBe(200);
    expect(await connect(world, { id: "y" })).toBe(503);
    const { expiresAt } = world.room.connections.get(`match#${MATCH} ${pages[1].id}`);
    world.now = Number(expiresAt.N) * 1000 - 100;
    expect(await connect(world, { id: "y" })).toBe(503);
    world.now = Number(expiresAt.N) * 1000;
    expect(await connect(world, { id: "y" })).toBe(200);
  });

  test("a maximum of 0 closes the room", async () => {
    const world = openRoom({ config: { maxConnections: 0 } });
    expect(await connect(world)).toBe(503);
    expect(tableRequests(world).at(-1)).toEqual(["Query", "C"]);
  });

  test("a table that fails: 500, and nobody is in the room", async () => {
    const world = openRoom();
    world.onRequest = () => "fail";
    expect(await connect(world)).toBe(500);
    expect(world.room.connections.size).toBe(0);
  });
});

describe("the messages", () => {
  const raw = async (world, page, route, body) => {
    const [posts, requests] = [world.posts.length, world.requests.length];
    expect(await world.finish(world.handle({ route, connectionId: page.id, body }))).toEqual({ statusCode: 200 });
    return [world.posts.length - posts, world.requests.length - requests];
  };
  const join = { action: "join", v: 1, ...ANNA };

  test.each([
    ["join", undefined], ["join", ""], ["join", "{"], ["join", "null"], ["join", "[]"], ["join", "3"],
    ["join", JSON.stringify({ ...join, v: 2 })], ["join", JSON.stringify({ ...join, v: undefined })], ["join", JSON.stringify({ ...join, v: "1" })],
    ["join", JSON.stringify({ ...join, name: 12 })], ["join", JSON.stringify({ ...join, token: "abc" })], ["join", JSON.stringify({ ...join, token: undefined })],
    ["join", JSON.stringify({ ...join, action: undefined })],
    ["pick", JSON.stringify({ action: "pick", questionId: "q1_win" })], ["pick", JSON.stringify({ action: "pick", questionId: ["q1_win"], choice: "home" })],
    ["pick", JSON.stringify({ questionId: "q1_win", choice: "home" })], ["sync", "{}"], ["sync", "sync"],
    [undefined, JSON.stringify(join)], ["$default", "{}"],
  ])("%s, %j: ignored, without an answer or a request", async (route, body) => {
    const world = openRoom();
    const page = await world.enter(MATCH);
    expect(await raw(world, page, route, body)).toEqual([0, 0]);
  });

  test("512 bytes are read, 513 are ignored", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH);
    const sized = (action, size) => {
      const body = JSON.stringify({ action, x: "é" });
      return body.replace("é", `é${"a".repeat(size - Buffer.byteLength(body))}`);
    };
    expect(await raw(world, page, "sync", sized("sync", 513))).toEqual([0, 0]);
    expect((await raw(world, page, "sync", sized("sync", 512)))[0]).toBe(2); // the match and its leaderboard
  });

  test("a connection that is unknown or has expired is ignored", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH, ANNA);
    const posts = world.posts.length;
    world.now += 131 * MINUTE;
    await world.all(page.join(), page.pick("q1_win", "home"), page.sync(), page.join({ name: "x" }));
    await world.finish(world.handle({ route: "sync", connectionId: "nobody", body: '{"action":"sync"}' }));
    expect([world.posts.length, world.picks]).toEqual([posts, []]);
  });

  test("a route that fails: 500, with the name of the error alone", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH);
    world.onRequest = () => "fail";
    expect(await world.finish(page.sync())).toEqual({ statusCode: 500 });
    expect(reasons()).toEqual(["failed"]);
  });
});

describe("join", () => {
  test("gives the place, and tells the whole room", async () => {
    const world = openRoom();
    const watcher = await world.enter(MATCH);
    const page = await world.enter(MATCH, { name: "  Zoé   B ", token: uuid(1) });
    expect(page.received).toEqual([{ type: "joined", name: "Zoé B", picks: {} }, { type: "player_joined", name: "Zoé B", players: 1 }]);
    expect(watcher.received).toEqual([{ type: "player_joined", name: "Zoé B", players: 1 }]);
    const [{ sk, ...player }] = world.playersOf(MATCH);
    expect(sk).toMatch(/^player#[0-9a-f]{32}$/);
    expect(player).toEqual({ matchId: MATCH, name: "Zoé B", writes: 0, expiresAt: 1_822_521_600 });
    expect(world.namesOf(MATCH)).toEqual([{ matchId: MATCH, sk: "name#zoé b", playerId: sk.slice(7), expiresAt: 1_822_521_600 }]);
    expect(JSON.stringify([...world.room.players.values(), ...world.room.connections.values()])).not.toContain(uuid(1));
  });

  test("the identifier of a player is the start of the SHA-256 of the token, the match and the nickname", async () => {
    const world = openRoom();
    await world.enter(MATCH, ANNA);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ANNA.token}\n${MATCH}\nanna`));
    expect(world.playersOf(MATCH)[0].sk).toBe(`player#${Buffer.from(digest).toString("hex").slice(0, 32)}`);
  });

  test.each([["a", "length"], ["a".repeat(21), "length"], ["<b>", "charset"], ["Chalk", "reserved"], ["cpu 1", "reserved"]])("%j is not valid: %s", async (name, reason) => {
    const world = openRoom();
    const page = await world.enter(MATCH, { name, token: uuid(1) });
    expect([page.received, world.room.players.size]).toEqual([[{ type: "name_invalid", reason }], 0]);
  });

  test("a nickname that is taken, whatever its case is, stays so without its connection", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH, ANNA);
    await world.finish(page.leave());
    const other = await world.enter(MATCH, { name: "ANNA", token: uuid(2) });
    expect([other.received, world.countOf(MATCH)]).toEqual([[{ type: "name_taken" }], 1]);
    await world.finish(other.join({ name: "Anna B" }));
    expect([other.of("joined").length, world.countOf(MATCH)]).toEqual([1, 2]);
  });

  test("the same page comes back: the place and the picks are given back, even after Full Time, and the room hears nothing", async () => {
    const world = openRoom();
    const watcher = await world.enter(MATCH);
    const page = await world.enter(MATCH, ANNA);
    await world.finish(page.pick("q1_win", "home"));
    await world.finish(page.leave());
    world.write(MATCH, { state: { phase: "full", quarter: 4 } });
    const back = await world.enter(MATCH, { ...ANNA, name: "anna" });
    expect(back.received).toEqual([{ type: "joined", name: "Anna", picks: { q1_win: "home" } }]);
    expect([watcher.received.length, world.countOf(MATCH)]).toEqual([1, 1]);
    expect(watcher.received[0]).toEqual({ type: "player_joined", name: "Anna", players: 1 });
  });

  test("a connection that has a player may ask for it again, and for no other", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH, ANNA);
    await world.finish(page.join());
    expect(page.received.map(({ type }) => type)).toEqual(["joined", "player_joined", "joined"]);
    await world.finish(page.join({ name: "Ben" }));
    expect([page.received.length, world.countOf(MATCH), reasons()]).toEqual([3, 1, ["already-joined"]]);
    await world.finish(page.join({ token: uuid(9) }));
    expect(page.last()).toEqual({ type: "name_taken" });
  });

  test("two tabs share the place, and both can pick", async () => {
    const world = openRoom();
    const [a, b] = [await world.enter(MATCH, ANNA), await world.enter(MATCH, ANNA)];
    await world.all(a.pick("q1_win", "home"));
    await world.all(b.pick("q1_win", "away"));
    expect([a.last(), b.last()]).toEqual([{ type: "pick_ok", questionId: "q1_win", choice: "home" }, { type: "pick_ok", questionId: "q1_win", choice: "away" }]);
    expect(world.playersOf(MATCH)).toMatchObject([{ q1_win: "away", writes: 2 }]);
    await world.all(b.leave());
    await world.all(a.pick("q1_first", "home"));
    expect(a.last().type).toBe("pick_ok");
  });

  test("the same token in another match is another player, without the picks", async () => {
    const world = openRoom();
    world.addMatch(OTHER_MATCH);
    const page = await world.enter(MATCH, ANNA);
    await world.finish(page.pick("q1_win", "home"));
    const other = await world.enter(OTHER_MATCH, ANNA);
    expect(other.received).toEqual([{ type: "joined", name: "Anna", picks: {} }, { type: "player_joined", name: "Anna", players: 1 }]);
    expect(world.playersOf(OTHER_MATCH)[0].sk).not.toBe(world.playersOf(MATCH)[0].sk);
    expect(page.of("player_joined").length).toBe(1);
  });

  test("200 players, not 201. The 200th can come back", async () => {
    const world = openRoom();
    world.room.players.set(`${MATCH} count`, toItem({ matchId: MATCH, sk: "count", players: 199, expiresAt: 1_822_521_600 }));
    const last = await world.enter(MATCH, ANNA);
    expect(last.last()).toEqual({ type: "player_joined", name: "Anna", players: 200 });
    const late = await world.enter(MATCH, BEN);
    expect([late.received, world.countOf(MATCH), world.playersOf(MATCH).length, world.namesOf(MATCH).length]).toEqual([[{ type: "match_full" }], 200, 1, 1]);
    expect((await world.enter(MATCH, ANNA)).received[0].type).toBe("joined");
    expect((await world.enter(MATCH, { ...ANNA, token: uuid(3) })).received).toEqual([{ type: "name_taken" }]);
  });

  test.each(Array.from({ length: 10 }, (_, i) => i))("twenty people at the same time: twenty places, in at most three more tries (%i)", async (i) => {
    const world = openRoom({ seed: `twenty:${i}` });
    const pages = [];
    for (let k = 0; k < 20; k++) pages.push(await world.enter(MATCH));
    await world.all(...pages.map((page, k) => page.join({ name: `Player ${k}`, token: uuid(k) })));
    expect(pages.map((page) => page.of("joined").length)).toEqual(pages.map(() => 1));
    expect([world.countOf(MATCH), world.playersOf(MATCH).length, world.namesOf(MATCH).length]).toEqual([20, 20, 20]);
    expect(Math.max(...pages[0].of("player_joined").map(({ players }) => players))).toBe(20);
    expect(reasons()).toEqual([]);
  });

  test("a conflict that lasts is a failure after three more tries, and never a nickname that is taken", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH);
    // Another transaction holds the number of players all along.
    const hold = world.room.begin("TransactWriteItems", { TransactItems: [{ Put: { TableName: "L", Item: toItem({ matchId: MATCH, sk: "count", players: 0 }) } }] });
    expect(await world.finish(page.join(ANNA))).toEqual({ statusCode: 500 });
    expect(world.requests.filter(({ operation, input }) => operation === "TransactWriteItems" && input.TransactItems.length === 4).length).toBe(4);
    expect([page.received, reasons()]).toEqual([[], ["failed"]]);
    hold();
    await world.finish(page.join(ANNA));
    expect(page.of("joined").length).toBe(1);
  });

  test("a table that is asked too much at once is tried again too", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH);
    let count = 0;
    world.onRequest = (operation, input) => {
      if (operation !== "TransactWriteItems" || input.TransactItems.length !== 4 || ++count > 2) return undefined;
      return "throttled";
    };
    await world.finish(page.join(ANNA));
    expect([count, page.of("joined").length]).toEqual([3, 1]);
  });
});

describe("pick", () => {
  /** What the first page receives when it picks, `ms` after the last word of the match. */
  async function pick(live, questionId, choice, { ms = 0, heardAt = NOW + ms, matchId = MATCH, ...options } = {}) {
    const world = openRoom({ live, matchId, ...options });
    const page = await world.enter(matchId, ANNA);
    if (live) world.write(matchId, { sourceAt: NOW, heardAt, clockAt: NOW, ...live });
    world.now = NOW + ms;
    await world.finish(page.pick(questionId, choice));
    const { type, reason, kept } = page.last();
    if (type === "pick_ok") expect(world.playersOf(matchId)[0][questionId]).toBe(choice);
    else expect([kept, world.playersOf(matchId)[0].writes]).toEqual([null, 0]);
    return type === "pick_ok" ? type : reason;
  }

  test("before the match, with or without a listener: the first quarter and the match", async () => {
    for (const live of [undefined, { state: {} }]) {
      expect(await pick(live, "q1_win", "home")).toBe("pick_ok");
      expect(await pick(live, "match", "away")).toBe("pick_ok");
      expect(await pick(live, "q2_win", "home")).toBe("not_open");
      expect(await pick(live, "q1_w10", "level")).toBe("not_open");
    }
  });

  test("w10 closes at 8:00 by a message", async () => {
    expect(await pick(playing(1, 479), "q1_w10", "level")).toBe("pick_ok");
    expect(await pick(playing(1, 480), "q1_w10", "level")).toBe("locked");
    expect(await pick(playing(1, 479), "q1_w20", "home")).toBe("not_open");
    expect(await pick(playing(1, 480), "q1_w20", "home")).toBe("pick_ok");
  });

  test.each([[1, MATCH, {}], [10, "2000-7", { script: '{"script":1,"speed":10}' }]])("w10 closes at 8:00 by the time alone, without a listener, at speed %i", async (speed, matchId, fields) => {
    const live = playing(1, 440, { heardAt: NOW, ...fields });
    const until = (40 * SECOND) / speed;
    expect(await pick(live, "q1_w10", "level", { ms: until - 1, matchId })).toBe("pick_ok");
    expect(await pick(live, "q1_w10", "level", { ms: until, matchId })).toBe("locked");
    expect(await pick(live, "q1_w20", "level", { ms: until - 1, matchId })).toBe("not_open");
    expect(await pick(live, "q1_w20", "level", { ms: until, matchId })).toBe("pick_ok");
  });

  test("the time of the event counts, not the one of the answer of the table", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH, ANNA);
    world.write(MATCH, playing(1, 479, { clockAt: world.now }));
    world.onRequest = () => 700; // the table answers after 8:00
    await world.finish(page.pick("q1_w10", "home"));
    expect(world.now - world.picks[0].at).toBeGreaterThan(SECOND);
    expect(page.last().type).toBe("pick_ok");
  });

  test("what the listener has closed stays closed, even if the clock goes back", async () => {
    const zero = { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } };
    expect(await pick(playing(1, 470, { closed: { q1_w10: zero } }), "q1_w10", "home")).toBe("locked");
  });

  test("on hold after 120 seconds without the source during play, but not during a break", async () => {
    const live = playing(1, 1_200);
    expect(await pick(live, "q2_win", "home", { ms: 119 * SECOND })).toBe("pick_ok");
    expect(await pick(live, "q2_win", "home", { ms: 120 * SECOND })).toBe("pick_ok");
    expect(await pick(live, "q2_win", "home", { ms: 121 * SECOND })).toBe("on_hold");
    expect(await pick({ state: { phase: "break", quarter: 2, clock: 1_700 } }, "q3_win", "home", { ms: 20 * MINUTE })).toBe("pick_ok");
    expect(await pick(undefined, "q1_win", "home", { ms: 20 * MINUTE })).toBe("pick_ok");
  });

  test.each([
    ["during play", playing(1, 1_200), "q2_win"], ["during a break", { state: { phase: "break", quarter: 1, clock: 1_700 } }, "q2_win"],
    ["after the start that nobody has seen", { state: {} }, "match"],
  ])("%s, on hold when the last sign of the source is more than 60 seconds old", async (_, live, questionId) => {
    const ms = 31 * MINUTE;
    const recent = { ...live, sourceAt: NOW + ms, clockAt: NOW + ms };
    expect(await pick(recent, questionId, "home", { ms, heardAt: NOW + ms - 59 * SECOND })).toBe("pick_ok");
    expect(await pick(recent, questionId, "home", { ms, heardAt: NOW + ms - 60 * SECOND })).toBe("pick_ok");
    expect(await pick(recent, questionId, "home", { ms, heardAt: NOW + ms - 61 * SECOND })).toBe("on_hold");
  });

  test("a match that nobody listens to takes picks until its start, and none 2 minutes later", async () => {
    expect(await pick(undefined, "q1_win", "home", { ms: 30 * MINUTE })).toBe("pick_ok");
    expect(await pick(undefined, "q1_win", "home", { ms: 32 * MINUTE })).toBe("on_hold");
    expect(await pick({ state: {} }, "q1_win", "home", { ms: 20 * MINUTE, heardAt: NOW })).toBe("pick_ok"); // too early to worry
  });

  test("the first reason is given, in order", async () => {
    const world = openRoom({ live: playing(1, 500, { sourceAt: NOW - 200 * SECOND, heardAt: NOW - 200 * SECOND }) });
    const page = await world.enter(MATCH);
    const rejected = async (questionId, choice) => {
      await world.finish(page.pick(questionId, choice));
      const { type, ...answer } = page.last();
      expect([type, answer.questionId]).toEqual(["pick_rejected", questionId]);
      return answer.reason;
    };
    expect(await rejected("nothing", "home")).toBe("not_joined");
    await world.finish(page.join(ANNA));
    world.room.players.get(`${MATCH} ${world.playersOf(MATCH)[0].sk}`).writes.N = "100";
    expect(await rejected("nothing", "nothing")).toBe("unknown_question");
    expect(await rejected("q1_win", "level")).toBe("unknown_choice");
    expect(await rejected("q1_win", "home")).toBe("locked");
    expect(await rejected("q3_win", "home")).toBe("not_open");
    expect(await rejected("q2_win", "home")).toBe("on_hold");
    world.write(MATCH, playing(1, 500));
    expect(await rejected("q2_win", "home")).toBe("rate_limited");
  });

  test("a choice may change while the question is open, then the refusal gives the one that is kept", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH, ANNA);
    await world.finish(page.pick("q1_goals", "low"));
    await world.finish(page.pick("q1_goals", "high"));
    expect(page.last()).toEqual({ type: "pick_ok", questionId: "q1_goals", choice: "high" });
    await world.finish(page.pick("q1_goals", "home"));
    expect(page.last()).toEqual({ type: "pick_rejected", questionId: "q1_goals", reason: "unknown_choice", kept: "high" });
    world.write(MATCH, playing(1, 12));
    await world.finish(page.pick("q1_goals", "low"));
    expect(page.last()).toEqual({ type: "pick_rejected", questionId: "q1_goals", reason: "locked", kept: "high" });
    await world.finish(page.pick("q1_first", "home"));
    expect(page.last().kept).toBeNull();
  });

  test("100 writes for a player, not 101", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH, ANNA);
    for (let i = 0; i < 100; i++) await world.finish(page.pick("q1_win", i % 2 ? "home" : "away"));
    expect(page.of("pick_ok").length).toBe(100);
    await world.finish(page.pick("q1_win", "away"));
    expect(page.last()).toEqual({ type: "pick_rejected", questionId: "q1_win", reason: "rate_limited", kept: "home" });
  });

  test("a choice only goes to its author", async () => {
    const world = openRoom();
    const [page, other] = [await world.enter(MATCH, ANNA), await world.enter(MATCH, BEN)];
    const count = other.received.length;
    await world.finish(page.pick("q1_win", "home"));
    expect(other.received.length).toBe(count);
  });

  test("a nickname, a question and a choice with the name of a property of every object", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH, { name: "constructor", token: uuid(1) });
    expect(page.received[0]).toEqual({ type: "joined", name: "constructor", picks: {} });
    for (const questionId of ["__proto__", "constructor", "name", "writes"]) {
      await world.finish(page.pick(questionId, "home"));
      expect(page.last()).toEqual({ type: "pick_rejected", questionId, reason: "unknown_question", kept: null });
    }
    await world.finish(page.pick("q1_win", "constructor"));
    expect(page.last()).toMatchObject({ reason: "unknown_choice", kept: null });
  });
});

describe("sync", () => {
  test("before a listener has written anything: the untouched match, for everyone", async () => {
    const world = openRoom();
    const page = await world.enter(MATCH);
    await world.finish(page.sync());
    expect(page.received.map(({ type }) => type)).toEqual(["match", "standings"]);
    expect(page.received[0]).toEqual({
      type: "match", rev: 0, closed: {}, plays: [], sourceAt: null, heardAt: null, players: 0, serverNow: expect.any(Number),
      state: {
        phase: "before", quarter: 0, clock: 0, lengths: [null, null, null, null], totals: { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } },
        nextN: 1, gapFrom: { quarter: 1, clock: 0 }, correctedAt: null, isConfirmed: false, isTimeLost: true, hasExtraTime: true,
      },
    });
  });

  test("the revision, the state and the plays go together, even when the match changes in the meantime", async () => {
    const world = openRoom({ live: playing(2, 61, { rev: 8 }) });
    const addPlay = (n) => world.plays.set(`${MATCH} ${n}`, toItem({ matchId: MATCH, n, side: "home", kind: "goal", from: '{"quarter":1,"clock":5}', to: '{"quarter":1,"clock":5}', receivedAt: NOW }));
    addPlay(1);
    const page = await world.enter(MATCH, ANNA);
    let count = 0;
    world.onRequest = (operation, input) => {
      if (input.TableName !== "P" || ++count > 1) return undefined;
      world.at(world.now + 60, () => { world.write(MATCH, playing(2, 70, { rev: 9 })); addPlay(2); });
      return 100;
    };
    await world.finish(page.sync());
    const { rev, state, plays, players } = page.of("match").at(-1);
    expect([rev, state.clock, plays.map(({ n }) => n), players]).toEqual([9, 70, [1, 2], 1]);
    expect(count).toBe(3); // the third reading is for the leaderboard
    expect(state).not.toHaveProperty("plays");
  });
});

describe("$disconnect", () => {
  test("both items leave, even twice, the place stays, and nobody is told", async () => {
    const world = openRoom();
    const [page, other] = [await world.enter(MATCH, ANNA), await world.enter(MATCH)];
    const count = other.received.length;
    await world.all(page.leave(), page.leave());
    expect(await world.finish(page.leave())).toEqual({ statusCode: 200 });
    expect([...world.room.connections.keys()]).toEqual([`match#${MATCH} ${other.id}`, `connection#${other.id} match`]);
    expect([other.received.length, world.countOf(MATCH)]).toEqual([count, 1]);
  });

  test("a dead connection leaves the room at the next message, and holds nobody", async () => {
    const world = openRoom();
    const [dead, mute, page] = [await world.enter(MATCH), await world.enter(MATCH), await world.enter(MATCH)];
    dead.leave({ isSilent: true });
    world.onPost = (id) => (id === mute.id ? "never" : undefined);
    const from = world.now;
    const joining = await world.enter(MATCH, ANNA);
    expect(world.now - from).toBeLessThan(3_600);
    expect([joining, page].map((one) => one.of("player_joined").length)).toEqual([1, 1]);
    expect(world.connectionsOf(MATCH).sort()).toEqual([mute.id, page.id, joining.id].sort());
    expect([world.room.connections.has(`connection#${dead.id} match`), reasons()]).toEqual([false, ["send-failed"]]);
  });
});

describe("two matches at the same time", () => {
  test("no message, player, nickname or pick goes from one to the other", async () => {
    const world = createRoomWorld();
    world.freezeCalendar();
    const starts = [];
    for (const script of [1, 2]) {
      starts.push(await world.finish(world.guard({ script, speed: 20, delay: 5 })));
      await world.run(world.now + SECOND);
    }
    const [one, two] = starts.map(({ matchId }) => matchId);
    // The same people, with the same nicknames and tokens.
    const rooms = [];
    for (const matchId of [one, two]) rooms.push([await world.enter(matchId, ANNA), await world.enter(matchId, matchId === one ? BEN : undefined)]);
    await world.all(...rooms.flat().map((page) => page.sync()));
    const choices = ["home", "away"];
    await world.all(...rooms.map(([page], i) => page.pick("match", choices[i])));
    expect(world.listeners.length).toBe(2);
    await world.run(world.now + 20 * MINUTE, () => world.listeners.every(({ isDone }) => isDone));

    [one, two].forEach((matchId, i) => {
      const { plays, ...state } = world.stateOf(matchId);
      for (const page of rooms[i]) {
        expect(page.state).toEqual(state);
        expect([...page.plays.values()]).toEqual(plays.map(({ matchId: _, ...play }) => play));
        expect(page.state.totals).toEqual(starts[i].expected);
        expect([page.gaps, page.lives]).toEqual([0, world.item(2000, `live#${matchId.slice(5)}`).rev - page.of("match")[0].rev]);
      }
      expect(world.playersOf(matchId)).toMatchObject([{ name: "Anna", match: choices[i] }, { name: "Ben" }].slice(0, 2 - i));
      expect([world.countOf(matchId), world.namesOf(matchId).length]).toEqual([2 - i, 2 - i]);
      const known = rooms[i].map(({ id }) => id);
      expect(world.connectionsOf(matchId).sort()).toEqual(known.sort());
    });
    expect(starts[0].expected).not.toEqual(starts[1].expected);
    expect(rooms[1].flatMap((page) => page.of("player_joined")).map(({ name, players }) => [name, players])).toEqual([["Anna", 1]]);
  });
});

describe("the public address", () => {
  test("gives the number of players and whether the room is full, for 15 seconds, and never who", async () => {
    const world = openRoom();
    world.freezeCalendar();
    const slug = "2027-01-10-a-v-b";
    world.addMatch(MATCH, { slug });
    world.items.set(`2027 slug#${slug}`, toItem({ season: 2027, sk: `slug#${slug}`, matchId: MATCH }));
    const views = async () => {
      const [match, home, season] = [await world.read({ view: "match", slug }), await world.read({ view: "home" }), await world.read({ view: "season" })];
      expect(home.match.players).toBe(match.players);
      expect(season.match.players).toBe(match.players);
      expect(home).not.toHaveProperty("isFull");
      const text = JSON.stringify([match, home, season]);
      for (const secret of ["Anna", "anna", "playerId", "connection", ...world.sockets.keys()].filter((word) => word.length > 2)) expect(text).not.toContain(secret);
      return [match.players, match.isFull];
    };
    const pages = [await world.enter(MATCH, ANNA)];
    for (let i = 1; i < 49; i++) pages.push(await world.enter(MATCH));
    expect(await views()).toEqual([1, false]);
    const readAt = world.now;
    await world.enter(MATCH, BEN);
    world.now = readAt + 13 * SECOND;
    expect(await views()).toEqual([1, false]);
    world.now = readAt + 15 * SECOND;
    expect(await views()).toEqual([2, true]);
    await world.finish(pages[1].leave());
    world.now += 15 * SECOND;
    expect(await views()).toEqual([2, false]);
    world.now += 131 * MINUTE; // everyone has expired
    expect(await views()).toEqual([2, false]);
  });
});

test("the functions have the rights that they use, and rally-live-ws uses all of its own", async () => {
  const world = createRoomWorld();
  world.freezeCalendar();
  const { matchId } = await world.finish(world.guard({ script: 1, speed: 20, delay: 0, late: true }));
  const pages = [await world.enter(matchId, ANNA), await world.enter(matchId, ANNA)];
  await world.all(...pages.map((page) => page.pick("match", "home")));
  await world.all(pages[0].sync(), world.read({ view: "home" }));
  pages.push(await world.enter(matchId, { name: "Ben", token: uuid(9) })); // whom the leaderboard does not have yet
  await world.all(pages[2].sync(), world.read({ view: "match", slug: SLUG }));
  pages[1].leave({ isSilent: true });
  await world.finish(pages[0].leave());
  await world.run(world.now + 20 * MINUTE, () => world.listeners.every(({ isDone }) => isDone));

  const TABLES = { M: "MatchesTable", P: "PlaysTable", L: "LivePlayersTable", C: "LiveConnectionsTable", R: "RecordingsTable" };
  const KINDS = { Put: "PutItem", Update: "UpdateItem", Delete: "DeleteItem" };
  const usedBy = (by) => new Set(world.requests.filter((request) => request.by === by).flatMap(({ operation, input }) => (input.TransactItems
    ? input.TransactItems.flatMap((item) => Object.entries(item)).map(([kind, { TableName }]) => `${TABLES[TableName]} ${KINDS[kind]}`)
    : [`${TABLES[input.TableName]} ${operation}`])));
  const givenTo = (name) => new Set(template.Resources[name].Properties.Policies[0].Statement.flatMap(({ Action, Resource }) => Action
    .filter((action) => action.startsWith("dynamodb:")).map((action) => `${Resource["Fn::GetAtt"].replace(".Arn", "")} ${action.replace("dynamodb:", "")}`)));
  expect([...usedBy("ws")].sort()).toEqual([...givenTo("WsFunction")].sort());
  expect([...usedBy("listen")].filter((right) => !givenTo("ListenFunction").has(right))).toEqual([]);
  expect([...usedBy("listen")]).toContain("LiveConnectionsTable DeleteItem");
  expect([...usedBy("read")].filter((right) => !givenTo("ReadFunction").has(right))).toEqual([]);
  expect([...usedBy("read")]).toContain("LivePlayersTable GetItem");
  // The guard reads the score again, and finds another one.
  world.startGuards();
  await world.run(world.now + 10 * MINUTE);
  world.isStopped = true;
  expect(world.item(2000, `live#${matchId.slice(5)}`).frozenAt).toBeDefined();
  expect([...usedBy("guard")].filter((right) => !givenTo("GuardFunction").has(right))).toEqual([]);
  for (const right of ["PlaysTable PutItem", "LivePlayersTable Query", "LivePlayersTable PutItem"]) expect([...usedBy("guard")]).toContain(right);
});
