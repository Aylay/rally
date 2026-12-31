// A real match whose source falls silent: a break is silent too, but its lines still come. The guard, the listener,
// the room and the public address together, with a source that the test controls.
import { describe, expect, test } from "vitest";
import { MATCH, createRoomWorld, toItem, uuid, watchRoomLogs } from "./live-room-world.mjs";
import { NOW } from "./made-up-world.mjs";

const { logged } = watchRoomLogs();
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const START = NOW + 5 * MINUTE;
const SLUG = "2027-01-10-a-v-b";
const ID = MATCH.split("-")[1];
const TOTALS = { hscore: 0, hgoals: 0, hbehinds: 0, ascore: 0, agoals: 0, abehinds: 0 };
const encoder = new TextEncoder();

/** `source.isUp`: false, and not a byte comes, nor any answer. `source.signs`: when each byte or answer was sent. */
function createSource(world) {
  const streams = new Set();
  const source = { isUp: true, signs: [], timestr: null };
  const emit = (stream, text) => {
    source.signs.push(world.now);
    stream.chunks.push(encoder.encode(text));
    stream.ring?.();
  };
  const game = () => `event: game\ndata: ${JSON.stringify({ id: Number(ID), ...TOTALS, complete: 1, is_final: 0, timestr: source.timestr })}\n\n`;
  source.say = (timestr) => {
    source.timestr = timestr;
    if (source.isUp) for (const stream of streams) emit(stream, `event: timestr\ndata: ${JSON.stringify({ gameid: Number(ID), timestr })}\n\n`);
  };
  world.fetch = async (url, { signal }) => {
    if (!source.isUp) return new Promise((resolve, reject) => { signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true }); });
    const stream = { chunks: [], isOver: false };
    signal.addEventListener("abort", () => { stream.isOver = true; streams.delete(stream); stream.ring?.(); }, { once: true });
    streams.add(stream);
    source.signs.push(world.now);
    emit(stream, game());
    (function ping() {
      world.at(world.now + 10 * SECOND, () => {
        if (stream.isOver) return;
        if (source.isUp) emit(stream, ":\n");
        ping();
      });
    })();
    return { status: 200, ok: true, body: { async* [Symbol.asyncIterator]() {
      while (!stream.isOver) {
        if (stream.chunks.length > 0) yield stream.chunks.shift();
        else await new Promise((resolve) => { stream.ring = resolve; });
      }
    } } };
  };
  return source;
}

/** A match listened to from 5 minutes before its start, with a player in its room. `isListened`: false, and nobody listens. */
async function openMatch({ isListened = true } = {}) {
  const world = createRoomWorld({ seed: "deaf" });
  const source = createSource(world);
  world.addMatch(MATCH, { startAt: START, slug: SLUG });
  world.items.set(`2027 slug#${SLUG}`, toItem({ season: 2027, sk: `slug#${SLUG}`, matchId: MATCH }));
  world.freezeCalendar([{ id: Number(ID), startAt: START }]);
  if (isListened) world.startGuards();
  const page = await world.enter(MATCH, { name: "Anna", token: uuid(1) });
  /** What a pick gets now. */
  const pick = async (questionId = "q2_win") => {
    await world.finish(page.pick(questionId, "home"));
    const { type, reason } = page.received.findLast((message) => message.type.startsWith("pick_"));
    return reason ?? type;
  };
  const at = (time) => world.run(time);
  const after = (ms) => world.run(world.now + ms);
  const view = async () => {
    const { status, live } = await world.read({ view: "match", slug: SLUG });
    return [status, live?.heardAt ?? null];
  };
  /** The first quarter, then its end: the break lasts until someone says otherwise. */
  const goToBreak = async () => {
    await at(START);
    source.say("Q1  0:10");
    await after(MINUTE);
    source.say("Q1 25:00");
    await after(SECOND);
    source.say("Quarter Time");
    await after(SECOND);
  };
  return { world, source, page, pick, at, after, view, goToBreak, live: () => world.item(2027, `live#${ID}`) };
}

describe("a break", () => {
  test("20 minutes with nothing but the lines of the source: the picks stay open, and no write is added", async () => {
    const { world, after, pick, view, goToBreak, live } = await openMatch();
    await goToBreak();
    const { sourceAt, rev } = live();
    const from = world.now;
    for (let i = 0; i < 20; i++) {
      await after(MINUTE);
      expect(await pick()).toBe("pick_ok");
      expect(world.now - live().heardAt).toBeLessThan(27 * SECOND);
    }
    expect((await view())[0]).toBe("live");
    expect(live().rev - rev).toBeLessThanOrEqual((world.now - from) / (15 * SECOND) + 4); // every 15 seconds, and once more for a relay
    expect(world.now - sourceAt).toBeGreaterThan(5 * MINUTE);
    world.isStopped = true;
  });

  test("the same without a byte: refused after 60 seconds, then open again at most 15 seconds after the source is back", async () => {
    const { world, source, page, at, pick, view, goToBreak, live } = await openMatch();
    await goToBreak();
    source.isUp = false;
    const known = Math.max(...source.signs);
    await at(known + 30 * SECOND);
    const { heardAt } = live();
    expect(heardAt).toBeLessThanOrEqual(known + 1);
    expect(known - heardAt).toBeLessThan(2 * SECOND); // it was written with the last write
    await at(heardAt + 59 * SECOND);
    expect(await pick()).toBe("pick_ok");
    await at(heardAt + 61 * SECOND);
    expect(await pick()).toBe("on_hold");
    expect((await view())[0]).toBe("hold");
    await at(heardAt + 20 * MINUTE);
    expect([await pick(), live().heardAt, live().runUntil > world.now]).toEqual(["on_hold", heardAt, true]);

    source.isUp = true;
    const count = source.signs.length;
    await world.run(world.now + 3 * MINUTE, () => source.signs.length > count);
    const backAt = world.now;
    await at(backAt + 15 * SECOND + 200);
    expect(await pick()).toBe("pick_ok");
    expect(page.of("live").at(-1).heardAt).toBeGreaterThanOrEqual(backAt);
    expect(live().heardAt).toBeGreaterThanOrEqual(backAt);
    world.isStopped = true;
  });

  test("the listener dies just before the quarter starts: no pick 61 seconds after its last sign", async () => {
    const { world, source, at, pick, view, goToBreak, live } = await openMatch();
    await goToBreak();
    world.isStopped = true; // and nobody starts another one
    await at(world.now + 5 * MINUTE);
    for (const listener of world.listeners) listener.isDead = true;
    source.say("Q2  0:08");
    const { heardAt, phase } = live();
    expect([phase, world.now - heardAt < 27 * SECOND]).toEqual(["break", true]);
    await at(heardAt + 59 * SECOND);
    expect(await pick()).toBe("pick_ok");
    await at(heardAt + 61 * SECOND);
    expect(await pick()).toBe("on_hold");
    expect(await view()).toEqual(["hold", heardAt]);
  });
});

describe("before the match", () => {
  test("it should have started 2 minutes ago and nobody listens: on hold, without a score", async () => {
    const { at, pick, view, page, world } = await openMatch({ isListened: false });
    await at(START - SECOND);
    expect(await pick("q1_win")).toBe("pick_ok");
    await at(START + 2 * MINUTE);
    expect(await pick("q1_win")).toBe("on_hold");
    expect(await view()).toEqual(["hold", null]);
    expect(await world.read({ view: "home" })).toMatchObject({ status: "hold", match: { score: null } });
    await world.finish(page.sync());
    expect(page.of("match").at(-1)).toMatchObject({ rev: 0, heardAt: null });
  });

  test("it is late, but the source is there: open", async () => {
    const { world, at, pick, view, page } = await openMatch();
    await at(START + 10 * MINUTE);
    expect(await pick("q1_win")).toBe("pick_ok");
    expect((await view())[0]).toBe("open");
    await world.finish(page.sync());
    expect(world.now - page.of("match").at(-1).heardAt).toBeLessThan(27 * SECOND);
    expect(logged().some(({ reason }) => reason === "connection-lost")).toBe(false);
    world.isStopped = true;
  });
});
