// What the guard does once a match is over: when it reads the score again, what it does with each answer, and what a
// guard that stops on the way leaves to the next one.
import { describe, expect, test } from "vitest";
import { FOOTBALL_QUESTIONS, answersOf } from "../../../packages/engine/src/index.ts";
import { checkOf, FULL_CHECK } from "../src/live/guard/check.mjs";
import { finalStateOf } from "../src/live/made-up.mjs";
import { read } from "../src/ws/store.mjs";
import { DAY, EXPIRE_AT, HOUR, MINUTE, createCalendar, entry, gameUrl, utc, watchLiveLogs } from "./live-world.mjs";

const { logged } = watchLiveLogs();
const T = utc("2027-03-20T05:00:00");
const END = T + 160 * MINUTE;
const SCRIPT = { script: 3, speed: 1, corrections: 0 };
const toItem = (fields) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === "number" ? { N: String(value) } : { S: value }]));
const gameOf = ({ home, away }, fields) => entry(1, T, {
  hgoals: home.goal, hbehinds: home.behind, hscore: 6 * home.goal + home.behind, agoals: away.goal, abehinds: away.behind, ascore: 6 * away.goal + away.behind,
  complete: 100, timestr: "Full Time", is_final: 0, ...fields,
});
const { plays: PLAYS, ...STATE } = finalStateOf(SCRIPT);
const { totals: TOTALS } = STATE;
const added = (side, kind, count = 1) => ({ ...TOTALS, [side]: { ...TOTALS[side], [kind]: TOTALS[side][kind] + count } });
const becameBehind = { ...TOTALS, home: { goal: TOTALS.home.goal - 1, behind: TOTALS.home.behind + 1 } };

/** A match that its listener has finished, with two players. `state` and `live`: what differs. */
async function createSettled({ state = {}, live = {}, plays = PLAYS } = {}) {
  const world = createCalendar({ games: [entry(1, T)], now: T - 2 * HOUR });
  await world.guard();
  world.items.set("2027 live#1", toItem({
    season: 2027, sk: "live#1", runId: "listener", launchId: "listener", runUntil: 0, rev: 40, launchedAt: END, phase: state.phase ?? "full",
    state: JSON.stringify({ ...STATE, ...state }), closed: JSON.stringify(Object.fromEntries(FOOTBALL_QUESTIONS.map(({ id }) => [id, TOTALS]))),
    sourceAt: END, heardAt: END, clockAt: END, phaseAt: END, endedAt: END, ...live,
  }));
  if (live.endedAt === null) delete world.items.get("2027 live#1").endedAt;
  for (const { n, side, kind, from, to, receivedAt } of plays) {
    world.plays.set(`2027-1 ${n}`, toItem({ matchId: "2027-1", n, side, kind, from: JSON.stringify(from), to: JSON.stringify(to), receivedAt }));
  }
  const player = (n, name, picks) => {
    world.room.players.set(`2027-1 player#${n}`, toItem({ matchId: "2027-1", sk: `player#${n}`, name, writes: 1, expiresAt: EXPIRE_AT, ...picks }));
    world.room.players.set("2027-1 count", toItem({ matchId: "2027-1", sk: "count", players: n, expiresAt: EXPIRE_AT }));
  };
  player(1, "Anna", { match: "home", q1_win: "home", q2_goals: "mid" });
  player(2, "constructor", { match: "away" });
  world.now = END;
  const asked = () => world.calls.filter(({ url }) => url === gameUrl(1)).map(({ at }) => at);
  Object.assign(world, {
    player,
    /** `respond()`: what the source says of the match. The calendar no longer has it. */
    say(respond) { world.answer = (url) => (url === gameUrl(1) ? respond() : Response.json({ games: world.games })); },
    /** The guard, every minute. */
    async runFor(ms, { every = MINUTE, guard = world.guard } = {}) {
      for (const until = world.now + ms; world.now < until;) {
        world.now += every;
        const { now, calls: { length } } = world;
        await guard();
        for (const call of world.calls.slice(length)) call.at = now;
      }
    },
    minutes: () => asked().map((at) => Math.round((at - END) / MINUTE)),
    live: () => world.item("live#1"),
    state: () => ({ ...JSON.parse(world.live().state), plays: world.playsNow() }),
    playsNow: () => [...world.plays.values()].map(read).sort((a, b) => a.n - b.n).map(({ from, to, matchId, ...play }) => ({ ...play, from: JSON.parse(from), to: JSON.parse(to) })),
    standings: () => read(world.room.players.get("2027-1 standings")),
    result: () => JSON.parse(world.match(1).result ?? "null"),
    /** The match itself, without what the guard notes of its checks. */
    content: () => JSON.stringify([world.live().rev, world.live().state, world.live().closed, [...world.plays], [...world.room.players], world.match(1).result]),
  });
  world.games = [];
  world.items.get("2027 agenda").dueAt = { N: String(END + 40 * HOUR) };
  world.items.get("2027 agenda").readAt = { N: String(END) };
  return world;
}

const json = (...games) => () => Response.json({ games });
const EVERY_10 = Array.from({ length: 14 }, (_, i) => 10 * (i + 1)); // until 5 hours after the start
const FIVE_LAST = [1_440, 1_500, 1_560, 1_620, 1_680];
const ABSENT = [...EVERY_10, ...FIVE_LAST];

describe("each answer of the source, over 30 hours", () => {
  test.each([
    ["the same total", json(gameOf(TOTALS)), [10, 1_440], undefined],
    ["a goal more", json(gameOf(added("home", "goal"))), [10, 1_440], added("home", "goal")],
    ["a goal less", json(gameOf(added("home", "goal", -1))), [10, 1_440], added("home", "goal", -1)],
    ["a goal that was a behind", json(gameOf(becameBehind)), [10, 1_440], becameBehind],
    ["a total that the engine refuses", json(gameOf(added("home", "goal"), { hscore: 1 })), ABSENT, undefined],
    ["an empty list", json(), ABSENT, undefined],
    ["another match", json(gameOf(added("home", "goal"), { id: 2 })), ABSENT, undefined],
    ["two matches", json(gameOf(added("home", "goal")), gameOf(TOTALS)), ABSENT, undefined],
    ["403", () => new Response("", { status: 403 }), ABSENT, undefined],
    ["500", () => new Response("", { status: 500 }), ABSENT, undefined],
    ["no answer ever", () => new Promise(() => {}), ABSENT, undefined],
    ["a match that is not complete", json(gameOf(added("home", "goal"), { complete: 99 })), [...EVERY_10, 1_440], undefined],
  ])("%s", async (label, respond, minutes, totals) => {
    const world = await createSettled();
    await world.runFor(MINUTE); // the first result
    const before = world.content();
    world.say(respond);
    await world.runFor(30 * HOUR, { guard: world.guardWith({ calendarLimitMs: label === "no answer ever" ? 2 : 15_000 }) });
    expect(world.minutes()).toEqual(minutes);
    expect(world.live().frozenAt).toBeDefined();
    expect(world.live().abandonedAt).toBeUndefined();
    if (!totals) return expect(world.content()).toBe(before);
    expect(JSON.parse(world.live().state)).toMatchObject({ totals, isConfirmed: true, gapFrom: null });
    expect(world.live().rev).toBe(41);
    expect(world.result()).toMatchObject({ ...totals, isAbandoned: false, players: 2, picks: 4 });
    expect(world.standings()).toMatchObject({ rev: 41, players: 2 });
    expect(world.playsNow().length).toBe(["home", "away"].reduce((sum, side) => sum + totals[side].goal + totals[side].behind, 0));
  });

  test("nothing changes any more once the match is frozen", async () => {
    const world = await createSettled();
    world.say(json(gameOf(TOTALS)));
    await world.runFor(25 * HOUR);
    const before = [world.content(), world.calls.length];
    world.say(json(gameOf(added("home", "goal"))));
    await world.runFor(10 * HOUR);
    expect([world.content(), world.calls.length]).toEqual(before);
    // It leaves the list at the next reading of the calendar.
    world.items.get("2027 agenda").dueAt = { N: "0" };
    await world.runFor(MINUTE);
    const count = world.requests.length;
    await world.runFor(MINUTE);
    expect(world.requests.slice(count).map(({ sk }) => sk)).toEqual(["agenda"]);
    expect(world.agenda()).not.toHaveProperty("settling");
  });

  test("the last check still changes the score, and someone who joined after the end is counted", async () => {
    const world = await createSettled();
    world.say(json(gameOf(TOTALS)));
    await world.runFor(20 * HOUR);
    world.player(3, "Late", {});
    world.say(json(gameOf(added("away", "behind"))));
    await world.runFor(5 * HOUR);
    expect(world.minutes()).toEqual([10, 1_440]);
    expect(world.result()).toMatchObject({ ...added("away", "behind"), players: 3, picks: 4 });
    const same = await createSettled();
    same.say(json(gameOf(TOTALS)));
    await same.runFor(20 * HOUR);
    same.player(3, "Late", {});
    await same.runFor(5 * HOUR);
    expect([same.result().players, same.standings().players, same.live().rev]).toEqual([3, 3, 40]);
  });

  test("a match that was not confirmed: the total of the source confirms it, with a goal that its listener never had", async () => {
    const world = await createSettled({ state: { isConfirmed: false } });
    world.say(json(gameOf(TOTALS, { complete: 99 })));
    await world.runFor(35 * MINUTE);
    expect([world.minutes(), world.match(1).result]).toEqual([[10, 20, 30], undefined]);
    world.say(json(gameOf(added("home", "goal"))));
    await world.runFor(10 * HOUR);
    expect([world.minutes(), world.state().isConfirmed]).toEqual([[10, 20, 30, 40], true]);
    expect(world.result()).toMatchObject(added("home", "goal"));
  });
});

describe("a point added after the end", () => {
  test("comes from any moment of the match: what it makes uncertain has no result", async () => {
    const world = await createSettled();
    const before = new Map(FOOTBALL_QUESTIONS.map((question) => [question.id, answersOf(question, { ...STATE, plays: PLAYS })]));
    world.say(json(gameOf(added("home", "goal"))));
    await world.runFor(11 * MINUTE);
    const point = world.playsNow().at(-1);
    expect([point.from, point.to]).toEqual([{ quarter: 1, clock: 0 }, { quarter: 4, clock: null }]);
    let uncertain = 0;
    for (const question of FOOTBALL_QUESTIONS.filter(({ id }) => id !== "match")) {
      const [was, is] = [before.get(question.id), answersOf(question, world.state())];
      if (is.length === 0) uncertain += 1;
      else expect(is).toEqual(was);
    }
    expect(uncertain).toBeGreaterThan(5);
    const rows = JSON.parse(world.standings().rows);
    expect(rows[0].total).toBe(FOOTBALL_QUESTIONS.filter((question) => answersOf(question, world.state()).length > 0).length);
  });

  test("when the end was not heard, it comes after the last known moment", async () => {
    const known = PLAYS.filter(({ to }) => to.quarter < 3);
    const totals = { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } };
    for (const { side, kind } of known) totals[side][kind] += 1;
    const world = await createSettled({ plays: known, state: { phase: "playing", quarter: 3, clock: 90, lengths: [...STATE.lengths.slice(0, 2), null, null], totals, isConfirmed: false } });
    world.say(json(gameOf(TOTALS)));
    await world.runFor(11 * MINUTE);
    const [first, ...others] = world.playsNow().slice(known.length);
    expect([first.from, first.to]).toEqual([{ quarter: 3, clock: 90 }, { quarter: 4, clock: null }]);
    expect(others.length).toBe(PLAYS.length - known.length - 1);
    expect(answersOf(FOOTBALL_QUESTIONS[0], world.state())).toEqual(answersOf(FOOTBALL_QUESTIONS[0], { ...STATE, plays: PLAYS }));
  });
});

describe("one call for each run of the guard", () => {
  test("two guards at the same moment make one check", async () => {
    const world = await createSettled();
    world.say(json(gameOf(added("home", "goal"))));
    world.now = END + 10 * MINUTE;
    await Promise.all([world.guard(), world.guardWith()()]);
    expect(world.calls.filter(({ url }) => url === gameUrl(1)).length).toBe(1);
    expect(world.live()).toMatchObject({ rev: 41, tries: 1 });
  });

  test("a check comes before a reading of the calendar, which waits for the next minute", async () => {
    const world = await createSettled();
    world.say(json(gameOf(TOTALS)));
    world.items.get("2027 agenda").dueAt = { N: String(END + 10 * MINUTE) };
    const urls = [];
    for (const minute of [10, 11, 12]) {
      const { length } = world.calls;
      world.now = END + minute * MINUTE;
      await world.guard();
      urls.push(world.calls.slice(length).map(({ url }) => (url === gameUrl(1) ? "game" : "calendar")));
    }
    expect(urls).toEqual([["game"], ["calendar"], []]);
  });

  test.each([["the check", true], ["the calendar", false]])("a refusal of %s stops both for 10 minutes", async (label, isCheck) => {
    const world = await createSettled();
    const refuse = () => new Response("", { status: 429 });
    world.answer = (url) => ((url === gameUrl(1)) === isCheck ? refuse() : Response.json({ games: url === gameUrl(1) ? [gameOf(TOTALS)] : [] }));
    world.items.get("2027 agenda").dueAt = { N: String(END + (isCheck ? 11 : 9) * MINUTE) };
    await world.runFor(25 * MINUTE);
    const calls = world.calls.filter(({ at }) => at).map(({ at, url }) => [(at - END) / MINUTE, url === gameUrl(1) ? "game" : "calendar"]);
    // The check comes first after the wait, and a second refusal starts another one.
    expect(calls).toEqual(isCheck ? [[10, "game"], [20, "game"]] : [[9, "calendar"], [19, "game"], [20, "calendar"], [30, "calendar"]].slice(0, calls.length));
    expect(calls.length).toBeGreaterThan(1);
  });

  test("without a contact, the source is not called", async () => {
    const world = await createSettled();
    const { length } = world.calls;
    await world.runFor(30 * MINUTE, { guard: world.guardWith({ readContact: async () => "" }) });
    expect(world.calls.length).toBe(length);
    expect(logged().filter(({ reason }) => reason === "check").map(({ answer, error }) => [answer, error])).toEqual(Array(3).fill(["none", "contact-missing"]));
  });
});

describe("a guard that stops", () => {
  /** Runs `prepare()`, then stops the guard after its nth write, for every n, and lets the next ones finish. */
  async function stopEverywhere(prepare, time, check) {
    for (let n = 1; ; n++) {
      const world = await prepare();
      let count = 0;
      let isDead = false;
      const send = world.before;
      world.before = async (operation) => {
        if (isDead) throw Object.assign(new Error("stopped"), { name: "Stopped" });
        if (operation === "GetItem" || operation === "Query") return;
        count += 1;
        if (count > n) { isDead = true; throw Object.assign(new Error("stopped"), { name: "Stopped" }); }
      };
      world.now = time;
      await world.guard().catch(() => {});
      world.before = send;
      if (!isDead) return n;
      await world.runFor(90 * MINUTE);
      check(world, n);
    }
  }

  test("after each write of a check, the next ones finish the work", async () => {
    const totals = added("home", "goal");
    const steps = await stopEverywhere(async () => {
      const world = await createSettled();
      world.say(json(gameOf(totals)));
      return world;
    }, END + 10 * MINUTE, (world, n) => {
      expect(world.state(), `stopped after ${n}`).toMatchObject({ totals, isConfirmed: true });
      expect(world.result()).toMatchObject({ ...totals, players: 2, picks: 4 });
      expect([world.standings().rev, world.match(1).resultRev]).toEqual([world.live().rev, world.live().rev]);
      expect(world.minutes().filter((minute) => minute > 10).length).toBeLessThanOrEqual(1);
    });
    expect(steps).toBeGreaterThan(3);
  });

  test("after each write of the last check, the match ends up frozen with its result", async () => {
    const steps = await stopEverywhere(async () => {
      const world = await createSettled({ live: { checkedAt: END + 10 * MINUTE } });
      world.say(json(gameOf(added("away", "goal"))));
      return world;
    }, END + DAY, (world) => {
      expect(world.live().frozenAt).toBeDefined();
      expect(world.result()).toMatchObject(added("away", "goal"));
    });
    expect(steps).toBeGreaterThan(3);
  });

  test("after each write of a match that is put off, from a check or from the calendar: it has its new time, and it is watched", async () => {
    const startAt = T + 9 * HOUR;
    for (const from of ["check", "calendar"]) {
      const steps = await stopEverywhere(async () => {
        const world = await createSettled({ plays: [], state: { phase: "before", quarter: 0, isConfirmed: false }, live: { endedAt: null } });
        const moved = { ...entry(1, startAt), complete: 0 };
        world.games = [moved];
        world.say(json(moved));
        if (from === "calendar") world.items.get("2027 agenda").dueAt = { N: "0" };
        return world;
      }, from === "check" ? T + 5 * HOUR : T + 4 * HOUR, (world, n) => {
        expect(world.match(1), `${from}, stopped after ${n}`).toMatchObject({ startAt, postponedAt: expect.any(Number), follow: "followed", slug: "2027-03-20-home-1-v-away-1" });
        expect(world.live().endedAt).toBeUndefined();
        expect(JSON.parse(world.agenda().watch)).toEqual([{ id: 1, startAt }]);
      });
      expect(steps, from).toBeGreaterThan(3);
    }
  });
});

describe("a match that never ended", () => {
  const during = { phase: "playing", quarter: 3, clock: 90, isConfirmed: false };
  const running = { runId: "r", launchId: "r", runSince: T + 5 * HOUR - MINUTE, runUntil: T + 5 * HOUR + MINUTE, launchedAt: T + 5 * HOUR - 2 * MINUTE, endedAt: null };

  test.each([
    ["complete", gameOf(TOTALS), during, { isConfirmed: true, abandonedAt: false }],
    ["not complete, and its end was never heard", gameOf(TOTALS, { complete: 60 }), during, { isConfirmed: false, abandonedAt: true }],
    ["not complete, although its end was heard", gameOf(TOTALS, { complete: 99 }), { isConfirmed: false }, { isConfirmed: false, abandonedAt: false }],
    ["never started, without another time", entry(1, T, { complete: 0 }), { ...during, phase: "before" }, { isConfirmed: false, abandonedAt: true }],
  ])("%s: its listener is stopped 5 hours after the start, not a minute earlier", async (label, game, state, expected) => {
    const world = await createSettled({ state, live: running });
    world.say(json(game));
    world.now = T + 5 * HOUR - MINUTE;
    await world.guard();
    expect([world.minutes(), world.live().runId]).toEqual([[], "r"]);
    world.now += MINUTE;
    await world.guard();
    const { runId, launchId, endedAt, abandonedAt, runUntil } = world.live();
    expect(runId).not.toBe("r");
    expect([launchId, endedAt, runUntil, abandonedAt !== undefined]).toEqual([runId, T + 5 * HOUR, 0, expected.abandonedAt]);
    expect(world.state().isConfirmed).toBe(expected.isConfirmed);
    if (!expected.isConfirmed) expect(JSON.parse(world.live().state).totals).toEqual(TOTALS);
    expect(world.result()?.isAbandoned).toBe(expected.isConfirmed || expected.abandonedAt ? expected.abandonedAt : undefined);
    await world.runFor(3 * HOUR);
    expect([world.calls.filter(({ url }) => url === gameUrl(1)).length, world.launches.length]).toEqual([1, 0]);
  });

  test("no answer: it stays on hold, is asked once more 10 minutes later, then after 24 hours, which confirms it", async () => {
    const world = await createSettled({ state: during, live: running });
    world.say(() => new Response("", { status: 500 }));
    world.now = T + 5 * HOUR - MINUTE;
    await world.runFor(20 * HOUR);
    const at = (minutes) => (T + 5 * HOUR - END) / MINUTE + minutes;
    expect(world.minutes()).toEqual([at(0), at(10)]);
    expect([world.live().abandonedAt, world.match(1).result]).toEqual([undefined, undefined]);
    world.say(json(gameOf(TOTALS)));
    await world.runFor(6 * HOUR);
    expect(world.minutes().at(-1)).toBe(at(1_440));
    expect([world.state().isConfirmed, world.result().isAbandoned]).toEqual([true, false]);
  });

  test("an abandoned match keeps its known results, and the last check can still confirm it", async () => {
    const world = await createSettled({ state: during, live: running });
    world.say(json(gameOf(TOTALS, { complete: 60 })));
    world.now = T + 5 * HOUR - MINUTE;
    await world.runFor(2 * HOUR);
    expect(world.result()).toMatchObject({ isAbandoned: true, players: 2, picks: 4 });
    const [{ total }] = JSON.parse(world.standings().rows);
    expect(total).toBeGreaterThan(5);
    world.say(json(gameOf(TOTALS)));
    await world.runFor(23 * HOUR);
    expect([world.live().abandonedAt, world.result().isAbandoned, world.live().frozenAt !== undefined]).toEqual([undefined, false, true]);
  });

  test("two guards take it once", async () => {
    const world = await createSettled({ state: during, live: running });
    world.say(json(gameOf(TOTALS, { complete: 60 })));
    world.now = T + 5 * HOUR;
    await Promise.all([world.guard(), world.guardWith()()]);
    expect([world.calls.filter(({ url }) => url === gameUrl(1)).length, world.live().rev]).toEqual([1, 41]);
  });

  test("a match that nobody ever listened to is confirmed from nothing, and nobody played", async () => {
    const world = await createSettled({ plays: [] });
    world.items.delete("2027 live#1");
    world.room.players.clear();
    world.say(json(gameOf(TOTALS)));
    world.now = T + 5 * HOUR;
    await world.guard();
    expect(world.state()).toMatchObject({ totals: TOTALS, isConfirmed: true });
    expect(world.result()).toEqual({ ...TOTALS, isAbandoned: false, players: 0, picks: 0, correct: 0 });
  });
});

test("the last tries are over: the match is frozen without another call", () => {
  const live = { endedAt: END, triedAt: END + DAY + 4 * HOUR, lastTries: 5 };
  expect(checkOf(live, T, live.triedAt + MINUTE, FULL_CHECK)).toBeUndefined();
  expect(checkOf(live, T, live.triedAt + 2 * MINUTE, FULL_CHECK)).toBe("freeze");
  expect(checkOf({ ...live, frozenAt: 1 }, T, live.triedAt + DAY, FULL_CHECK)).toBeUndefined();
});

describe("the result", () => {
  test("is written on the first run after the confirmation, before the end, and again when the match changes", async () => {
    const world = await createSettled({ live: { endedAt: null, runUntil: END + HOUR, runSince: END, launchedAt: END } });
    world.say(json(gameOf(TOTALS)));
    await world.runFor(MINUTE);
    expect([world.result().players, world.match(1).resultRev]).toEqual([2, 40]);
    world.player(3, "Third", { match: "home" });
    world.items.get("2027 live#1").rev = { N: "42" };
    await world.runFor(MINUTE);
    expect([world.result().players, world.result().picks, world.match(1).resultRev]).toEqual([3, 5, 42]);
  });

  test("a write that fails is made at the next run", async () => {
    const world = await createSettled();
    world.before = (operation, input) => { if (input.UpdateExpression?.includes("#result")) throw Object.assign(new Error("x"), { name: "InternalServerError" }); };
    await world.runFor(3 * MINUTE);
    expect(world.match(1).result).toBeUndefined();
    world.before = undefined;
    await world.runFor(MINUTE);
    expect(world.result()).toMatchObject({ players: 2, picks: 4 });
    expect(logged().filter(({ reason }) => reason === "settle-failed")).toEqual(Array(3).fill({ route: "live-guard", reason: "settle-failed", matchId: "2027-1", error: "InternalServerError" }));
  });

  test("tells nobody's name or identifier", async () => {
    const world = await createSettled();
    await world.runFor(MINUTE);
    expect(Object.keys(world.result()).sort()).toEqual(["away", "correct", "home", "isAbandoned", "picks", "players"]);
    expect(JSON.stringify(logged())).not.toMatch(/Anna|constructor/);
  });

  test("is never counted again once the players are gone", async () => {
    const world = await createSettled();
    await world.runFor(MINUTE);
    const { result } = world.match(1);
    world.items.get("2027 live#1").rev = { N: "50" };
    world.now = EXPIRE_AT * 1000 - MINUTE;
    await world.runFor(MINUTE);
    expect(world.match(1).result).toBe(result);
  });
});
