// The listener sends the match to its room: what each message holds, and that nothing there disturbs the match.
import { describe, expect, test } from "vitest";
import { createRoom } from "../src/live/listen/room.mjs";
import { messagesOf } from "../src/live/made-up.mjs";
import { MATCH, OTHER_MATCH, createRoomWorld, watchRoomLogs } from "./live-room-world.mjs";
import { NOW } from "./made-up-world.mjs";

const { logged } = watchRoomLogs();
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const point = (n, kind = "goal") => ({ n, side: "home", kind, from: { quarter: 1, clock: n }, to: { quarter: 1, clock: n }, receivedAt: NOW });
const draft = (clock, plays = []) => ({
  fields: { state: JSON.stringify({ phase: "playing", quarter: 1, clock }), closed: '{"q1_win":{}}', sourceAt: NOW, heardAt: NOW, clockAt: NOW, phase: "playing" }, plays,
});

/** The room as a listener has it, which starts from the revision 5. Each message takes `sendMs`. */
async function openRoom({ pages = 1, sendMs = 100 } = {}) {
  const world = createRoomWorld({ latency: () => 10 });
  world.addMatch(MATCH);
  world.addMatch(OTHER_MATCH);
  const inside = [];
  for (let i = 0; i < pages; i++) inside.push(Object.assign(await world.enter(MATCH), { rev: 5 }));
  const other = await world.enter(OTHER_MATCH);
  world.onPost = () => sendMs;
  const process = world.createProcess("listen");
  const logs = [];
  const room = createRoom({
    send: world.sendFor(process), table: "C", matchId: MATCH, post: (input, signal) => world.post(input, signal, process), now: () => world.now,
    wait: world.waitFor(process), log: (reason, fields) => logs.push([reason, fields]),
  });
  room.open(5);
  const after = (ms) => world.run(world.now + ms);
  const lives = (page = inside[0]) => page.of("live").map(({ from, rev, state, changed }) => [from, rev, state.clock, changed.map(({ n, play }) => [n, play?.kind ?? null])]);
  return { world, room, process, inside, other, logs, after, lives };
}

describe("what is sent", () => {
  test("the state, the closed questions and the changes, to the pages of the match only", async () => {
    const { world, room, inside, other, after } = await openRoom({ pages: 2 });
    room.written(6, draft(10, [[1, point(1)], [2, null]]));
    await after(SECOND);
    for (const page of inside) {
      expect(page.received).toEqual([{
        type: "live", from: 5, rev: 6, state: { phase: "playing", quarter: 1, clock: 10 }, closed: { q1_win: {} },
        changed: [{ n: 1, play: point(1) }, { n: 2, play: null }], sourceAt: NOW, heardAt: NOW, serverNow: expect.any(Number),
      }]);
    }
    expect([other.received, room.count]).toEqual([[], { sent: 2, failed: 0 }]);
    expect(world.posts.length).toBe(2);
  });

  test("one message at a time: what is written in the meantime goes together, from the last revision given", async () => {
    const { world, room, after, lives } = await openRoom({ sendMs: 2 * SECOND });
    room.written(6, draft(10, [[1, point(1)]]));
    await after(500);
    room.written(8, draft(20, [[2, point(2)]])); // 7 has failed: numbers are skipped
    room.written(9, draft(30, [[1, point(1, "behind")], [3, point(3)]]));
    room.written(11, draft(40, [[3, null]]));
    await after(5 * SECOND);
    expect(lives()).toEqual([[5, 6, 10, [[1, "goal"]]], [6, 11, 40, [[2, "goal"], [1, "behind"], [3, null]]]]);
    expect(world.requests.filter(({ by }) => by === "listen").length).toBe(2);
  });

  test("a room that cannot be read loses no change: they go with the next write", async () => {
    const { world, room, after, lives, logs } = await openRoom();
    world.onRequest = () => "fail";
    room.written(6, draft(10, [[1, point(1)], [2, point(2)]]));
    await after(SECOND);
    world.onRequest = undefined;
    expect([lives(), logs]).toEqual([[], [["room-failed", { error: "InternalServerError" }]]]);
    room.written(7, draft(20, [[2, null]]));
    await after(SECOND);
    expect(lives()).toEqual([[5, 7, 20, [[1, "goal"], [2, null]]]]);
  });

  test("nobody in the room: one reading, and no message", async () => {
    const { world, room, after } = await openRoom({ pages: 0 });
    room.written(6, draft(10));
    await after(SECOND);
    await world.finish(room.finish(world.now + MINUTE));
    expect(world.requests.filter(({ by }) => by === "listen").map(({ operation }) => operation)).toEqual(["Query"]);
    expect([world.posts, room.count]).toEqual([[], { sent: 0, failed: 0 }]);
  });
});

describe("the connections", () => {
  test("3 seconds for a message, a dead connection leaves, and an error does not stop the others", async () => {
    const { world, room, inside, after, logs } = await openRoom({ pages: 5 });
    const [mute, wrong, dead, late, good] = inside;
    dead.leave({ isSilent: true });
    world.onPost = (id) => ({ [mute.id]: "never", [wrong.id]: "error", [late.id]: 2_900 }[id]);
    const from = world.now;
    room.written(6, draft(10));
    room.written(7, draft(20));
    await world.finish(room.finish(world.now + MINUTE));
    expect(world.now - from).toBeLessThan(6_500);
    expect([good, late].map((page) => page.of("live").map(({ rev }) => rev))).toEqual([[6, 7], [6, 7]]);
    expect(room.count).toEqual({ sent: 4, failed: 4 });
    expect(logs).toEqual(Array(2).fill(["send-failed", { failed: 2, error: "InternalServerErrorException" }]));
    expect(world.connectionsOf(MATCH).sort()).toEqual([mute, wrong, late, good].map(({ id }) => id).sort());
    expect(world.room.connections.has(`connection#${dead.id} match`)).toBe(false);
    await after(SECOND);
  });

  test("an expired connection receives nothing", async () => {
    const { world, room, after, lives } = await openRoom();
    world.now += 131 * MINUTE;
    room.written(6, draft(10));
    await after(SECOND);
    expect([lives(), world.posts]).toEqual([[], []]);
  });
});

describe("the end", () => {
  test("a listener that was replaced sends nothing more, not even what it was about to send", async () => {
    const { world, room, after } = await openRoom();
    world.onRequest = () => 500;
    room.written(6, draft(10));
    await after(100);
    room.close();
    room.written(7, draft(20));
    await world.finish(room.finish(world.now + MINUTE));
    expect(world.posts).toEqual([]);
  });

  test("the last state is tried three times, and nothing starts after the limit", async () => {
    const { world, room } = await openRoom();
    world.onRequest = () => "fail";
    room.written(6, draft(10));
    const from = world.now;
    await world.finish(room.finish(from + MINUTE));
    expect(world.now - from).toBeLessThan(3 * SECOND);
    expect(world.requests.filter(({ by }) => by === "listen").length).toBe(3);
    const count = world.requests.length;
    room.written(7, draft(20));
    await world.finish(room.finish(world.now));
    expect(world.requests.length).toBe(count + 1); // the one that `written` had started
  });
});

describe("in a whole match", () => {
  const isSave = ({ operation, input, by }) => by === "listen" && input.TableName !== "L" && (input.TransactItems?.[0].Update ?? input).ExpressionAttributeValues?.[":rev"] !== undefined;

  /** A made-up match at speed 20, with pages from the start. */
  async function play(prepare) {
    const world = createRoomWorld({ seed: "push" });
    world.freezeCalendar();
    const script = { script: 3, speed: 20 };
    const { matchId, startAt } = await world.finish(world.guard({ ...script, delay: 5 }));
    const pages = [await world.enter(matchId), await world.enter(matchId)];
    await world.all(...pages.map((page) => page.sync()));
    prepare?.(world, pages);
    await world.run(world.now + 20 * MINUTE, () => world.listeners.length > 0 && world.listeners.every(({ isDone }) => isDone));
    return { world, pages, matchId, startAt: Date.parse(startAt), script };
  }

  test("a message that never gets an answer: every point is still written at once, and the lease on time", async () => {
    const { world, pages, matchId, startAt, script } = await play((theWorld, [mute]) => {
      theWorld.onPost = (id) => (id === mute.id ? "never" : undefined);
    });
    const saves = world.requests.filter(isSave).map(({ at }) => at);
    const scores = messagesOf(script).filter(({ event }) => event === "score").map(({ at }) => startAt + at / script.speed);
    // A write lasts 100 ms at most, and there may be one in progress.
    for (const at of scores) expect(saves.some((save) => save >= at && save <= at + 250), `${at}`).toBe(true);
    saves.slice(1).forEach((at, i) => expect(at - saves[i]).toBeLessThan(15_400));
    expect(pages[1].state).toEqual((({ plays, ...state }) => state)(world.stateOf(matchId)));
    const [stopped] = logged().filter(({ reason }) => reason === "stopped");
    expect(stopped).toMatchObject({ why: "ended", failed: expect.any(Number), sent: pages[1].lives });
    expect(stopped.failed).toBeGreaterThan(50);
  });

  test("the match is written, then the last message is sent, then the recording is written", async () => {
    // The recording cannot be written before the match is over: all of it is left for the end.
    const { world, pages, matchId } = await play((theWorld) => {
      const isOver = () => [...theWorld.items.values()].some(({ endedAt }) => endedAt);
      theWorld.onRequest = (operation, input) => (input.TableName === "R" && !isOver() ? "fail" : undefined);
    });
    const last = world.item(2000, `live#${matchId.slice(5)}`);
    expect(pages.map((page) => page.last().rev)).toEqual([last.rev, last.rev]);
    const savedAt = world.requests.filter(isSave).at(-1).at;
    const sentAt = world.posts.at(-1).at;
    const recordedAt = world.requests.filter(({ operation, input }) => operation === "PutItem" && input.TableName === "R").at(-1).at;
    expect(savedAt).toBeLessThan(sentAt);
    expect(sentAt).toBeLessThan(recordedAt);
  });

  test("a listener that dies between its write and its message: the next one starts from this write, and the pages ask for the match", async () => {
    const world = createRoomWorld({ seed: "dies" });
    world.freezeCalendar();
    const { matchId } = await world.finish(world.guard({ script: 3, speed: 5, delay: 5 }));
    const page = await world.enter(matchId);
    await world.all(page.sync());
    await world.run(world.now + MINUTE);
    let lostRev;
    world.onRequest = (operation, input, process) => {
      if (lostRev !== undefined || process.by !== "listen" || input.TableName !== "C") return undefined;
      lostRev = world.item(2000, `live#${matchId.slice(5)}`).rev;
      return "killed";
    };
    await world.run(world.now + MINUTE);
    expect(page.rev).toBe(lostRev - 1);
    world.startGuards();
    await world.run(world.now + 3 * MINUTE);
    const next = page.of("live").find(({ rev }) => rev > lostRev);
    expect([next.from, page.gaps]).toEqual([lostRev, 1]);
    const { plays, ...state } = world.stateOf(matchId);
    expect([page.state, page.plays.size]).toEqual([state, plays.length]);
    world.isStopped = true;
  });

  test("a room whose table is down does not stop the match", async () => {
    const { world, matchId } = await play((theWorld) => {
      theWorld.onRequest = (operation, input) => (input.TableName === "C" ? "fail" : undefined);
    });
    expect(logged().find(({ reason }) => reason === "script-checked")).toMatchObject({ isRight: true, same: 21, unknownPlays: 0 });
    expect(world.item(2000, `live#${matchId.slice(5)}`).endedAt).toBeDefined();
    expect(logged().filter(({ reason }) => reason === "stopped")).toMatchObject([{ why: "ended", sent: 0, failed: 0 }]);
  });
});
