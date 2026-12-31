// The score of a match at the public address: its status, what is published of it, and what is kept in memory.
import { describe, expect, test } from "vitest";
import { createFootballMatch } from "../../../packages/engine/src/index.ts";
import { DAY, HOUR, MINUTE, createCalendar, entry, utc, watchLiveLogs } from "./live-world.mjs";
import { NOW, SLUG, createMadeUpWorld } from "./made-up-world.mjs";

watchLiveLogs();
const SECOND = 1_000;
const T = utc("2027-03-20T05:00:00");
const slugOf = (id) => `2027-03-20-home-${id}-v-away-${id}`;
const INTERNAL = { runId: "run-1", launchId: "run-1", opens: 3, runUntil: T, runSince: T, launchedAt: T, script: '{"script":1}', clockAt: T, phaseAt: T, blockedUntil: 1 };
const TOTALS = { home: { goal: 2, behind: 1 }, away: { goal: 0, behind: 3 } };
const toItem = (fields) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, typeof value === "number" ? { N: String(value) } : { S: value }]));

/** A calendar read at `readAt`, then the public address at `now`. */
async function published({ now = T, readAt = T - 2 * HOUR, games = [entry(1, T)], ...options } = {}) {
  const world = createCalendar({ games, now: readAt });
  await world.guard();
  world.now = now;
  world.requests.length = 0;
  const handle = world.createReader(options);
  const ask = async (query) => {
    const { statusCode, body } = await handle({ method: "GET", query });
    expect(body).not.toMatch(/runId|launchId|opens|runUntil|runSince|launchedAt|script|clockAt|phaseAt|blockedUntil|endedAt/);
    return { statusCode, ...JSON.parse(body) };
  };
  /** What a listener wrote of a match. */
  const write = (id, { rev = 1, sourceAt = world.now, heardAt = world.now, season = 2027, ...state }) => {
    const { plays, ...rest } = { ...createFootballMatch(), phase: "playing", quarter: 2, clock: 61, totals: TOTALS, ...state };
    world.items.set(`${season} live#${id}`, toItem({
      season, sk: `live#${id}`, ...INTERNAL, rev, state: JSON.stringify(rest), closed: '{"q1_win":{}}', phase: rest.phase, sourceAt, ...(heardAt !== null && { heardAt }),
    }));
  };
  const addPlay = (id, n) => world.plays.set(`2027-${id} ${n}`, toItem({
    matchId: `2027-${id}`, n, side: "home", kind: "goal", from: '{"quarter":1,"clock":5}', to: '{"quarter":1,"clock":5}', receivedAt: T,
  }));
  return Object.assign(world, {
    ask, write, addPlay, match: (id = 1) => ask({ view: "match", slug: slugOf(id) }), home: () => ask({ view: "home" }), season: () => ask({ view: "season" }),
    keys: () => world.requests.map(({ operation, sk }) => sk ?? operation),
  });
}

describe("the status of a match", () => {
  test.each([
    ["more than one hour before", { now: T - HOUR - 1 }, undefined, "scheduled"],
    ["one hour before", { now: T - HOUR }, undefined, "open"],
    ["listened to, before the game", { now: T - MINUTE }, { phase: "before" }, "open"],
    ["late", { now: T + 10 * MINUTE }, { phase: "before" }, "open"],
    ["late, and the source is no longer heard", { now: T + 10 * MINUTE }, { phase: "before", heardAt: T + 9 * MINUTE - 1 }, "hold"],
    ["at its start, never listened to", { now: T }, undefined, "open"],
    ["2 minutes late, never listened to", { now: T + 2 * MINUTE }, undefined, "hold"],
    ["before the game, no longer heard", { now: T - MINUTE }, { phase: "before", heardAt: T - 5 * MINUTE }, "open"],
    ["playing, 59 s without a sign", { now: T + HOUR }, { heardAt: T + HOUR - 59 * SECOND }, "live"],
    ["playing, 61 s without a sign", { now: T + HOUR }, { heardAt: T + HOUR - 61 * SECOND }, "hold"],
    ["a break, 59 s without a sign", { now: T + HOUR }, { phase: "break", heardAt: T + HOUR - 59 * SECOND }, "live"],
    ["a break, 61 s without a sign", { now: T + HOUR }, { phase: "break", heardAt: T + HOUR - 61 * SECOND }, "hold"],
    ["extra time, 61 s without a sign", { now: T + HOUR }, { phase: "extra", heardAt: T + HOUR - 61 * SECOND }, "hold"],
    ["extra time, 10 minutes without a message", { now: T + HOUR }, { phase: "extra", sourceAt: T + 50 * MINUTE }, "live"],
    ["a break, without any sign ever", { now: T + HOUR }, { phase: "break", heardAt: null }, "hold"],
    ["over, without a sign", { now: T + 4 * HOUR }, { phase: "full", heardAt: T }, "checking"],
    ["playing", { now: T + HOUR }, {}, "live"],
    ["playing, 119 s without the source", { now: T + HOUR }, { sourceAt: T + HOUR - 119 * SECOND }, "live"],
    ["playing, 120 s without the source", { now: T + HOUR }, { sourceAt: T + HOUR - 120 * SECOND }, "live"],
    ["playing, 121 s without the source", { now: T + HOUR }, { sourceAt: T + HOUR - 121 * SECOND }, "hold"],
    ["a break, 121 s without the source", { now: T + HOUR }, { phase: "break", sourceAt: T + HOUR - 121 * SECOND }, "live"],
    ["over", { now: T + 3 * HOUR }, { phase: "full", sourceAt: T }, "checking"],
    ["confirmed", { now: T + 3 * HOUR }, { phase: "full", isConfirmed: true }, "final"],
    ["confirmed long ago", { now: T + 30 * DAY }, { phase: "full", isConfirmed: true }, "final"],
  ])("%s", async (label, options, state, status) => {
    const world = await published(options);
    if (state) world.write(1, state);
    const answer = await world.match();
    expect(answer.status).toBe(status);
    expect(answer.live === null).toBe(!state || state.phase === "before");
    // The same words at home, as long as the match is the one shown there.
    if (options.now >= T && status !== "final") expect(await world.home()).toMatchObject({ status, match: { id: "2027-1" } });
  });

  test("a match that is not followed stays scheduled, and what may be written of it is not read", async () => {
    const world = await published({ games: [entry(1, T), entry(2, T + HOUR)], now: T + 2 * HOUR });
    expect(await world.match(2)).toMatchObject({ status: "scheduled", live: null, match: { follow: "skipped" } });
    expect(world.keys()).toEqual([`slug#${slugOf(2)}`, "match#2", "match#1"]);
  });
});

describe("the score of a match", () => {
  test("is published with its plays and its closed questions, and nothing else", async () => {
    const world = await published({ now: T + HOUR });
    world.write(1, { rev: 8 });
    [1, 2].forEach((n) => world.addPlay(1, n));
    world.addPlay(7, 1);
    const { plays, ...state } = { ...createFootballMatch(), phase: "playing", quarter: 2, clock: 61, totals: TOTALS };
    const play = { side: "home", kind: "goal", from: { quarter: 1, clock: 5 }, to: { quarter: 1, clock: 5 }, receivedAt: T };
    const answer = await world.match();
    expect(Object.keys(answer)).toEqual(["statusCode", "serverNow", "isLiveEnabled", "status", "match", "players", "isFull", "live", "standings", "result"]);
    expect(answer.live).toEqual({ rev: 8, state, closed: { q1_win: {} }, sourceAt: T + HOUR, heardAt: T + HOUR, plays: [{ n: 1, ...play }, { n: 2, ...play }] });
  });

  test("is given when the switch is off", async () => {
    const world = await published({ now: T + HOUR, isLiveEnabled: false });
    world.write(1, {});
    expect(await world.match()).toMatchObject({ isLiveEnabled: false, status: "live", live: { rev: 1 } });
    expect(await world.home()).toMatchObject({ status: "down", match: null });
  });

  test("the plays are read again when the match changes in the meantime", async () => {
    const world = await published({ now: T + HOUR });
    world.write(1, { rev: 1 });
    world.addPlay(1, 1);
    let count = 0;
    world.before = (operation, { TableName }) => {
      if (operation !== "Query" || TableName !== "P" || ++count > 2) return;
      Promise.resolve().then(() => { world.write(1, { rev: 1 + count, clock: 100 + count }); world.addPlay(1, 1 + count); }); // just after the plays are read
    };
    const { live } = await world.match();
    expect([live.rev, live.state.clock, live.plays.length, count]).toEqual([3, 102, 3, 3]);
  });

  test("three tries at most, and nothing is kept of a failure", async () => {
    const world = await published({ now: T + HOUR });
    world.write(1, { rev: 1 });
    let count = 0;
    world.before = (operation) => {
      if (operation === "Query") Promise.resolve().then(() => { count += 1; world.write(1, { rev: 1 + count }); });
    };
    await expect(world.match()).rejects.toThrow("match-changing");
    expect(count).toBe(3);
    world.before = () => { throw new Error("table"); };
    await expect(world.match()).rejects.toThrow("table");
    world.before = undefined;
    expect((await world.match()).live.rev).toBe(4);
  });
});

describe("what is kept of a match", () => {
  test("a match being played for 15 seconds, but never its status", async () => {
    const world = await published({ now: T + HOUR });
    world.write(1, { sourceAt: T + HOUR - 110 * SECOND });
    expect((await world.match()).status).toBe("live");
    world.write(1, { rev: 2 });
    const count = world.requests.length;
    world.now += 14 * SECOND;
    expect(await world.match()).toMatchObject({ serverNow: T + HOUR + 14 * SECOND, status: "hold", live: { rev: 1 } });
    expect(world.requests.length).toBe(count);
    world.now += SECOND;
    expect(await world.match()).toMatchObject({ status: "live", live: { rev: 2 } });
  });

  test("a confirmed match for 60 seconds, and a match to come not at all", async () => {
    const world = await published({ now: T - MINUTE });
    await world.match();
    await world.match();
    expect(world.requests.length).toBe(9); // three for the match each time, and three for its room and its leaderboard, which are kept
    world.now = T + 3 * HOUR;
    world.write(1, { phase: "full", isConfirmed: true });
    await world.match();
    const countOfMatch = () => world.requests.filter(({ table }) => table === "T" || table === "P").length; // its room is read more often
    const count = countOfMatch();
    world.now += 59 * SECOND;
    await world.match();
    expect(countOfMatch()).toBe(count);
    world.now += SECOND;
    await world.match();
    expect(countOfMatch()).toBeGreaterThan(count);
  });

  test("twenty matches at most: the oldest leaves first", async () => {
    const world = await published({ readAt: T - 30 * DAY, now: T - 30 * DAY, games: Array.from({ length: 21 }, (_, i) => entry(i + 1, T + 3 * HOUR * i, { round: i, home: `Home ${i + 1}` })) });
    world.now = T + 100 * HOUR;
    const slugs = Array.from({ length: 21 }, (_, i) => world.item(`match#${i + 1}`).slug);
    for (let i = 0; i < 21; i++) world.write(i + 1, { phase: "full", isConfirmed: true });
    for (const slug of slugs) await world.ask({ view: "match", slug });
    const countOf = async (i) => {
      const before = world.requests.length;
      await world.ask({ view: "match", slug: slugs[i] });
      return world.requests.length - before;
    };
    expect([await countOf(1), await countOf(20), await countOf(0)]).toEqual([0, 0, 8]); // the room and the leaderboard leave with their match
  });
});

describe("home during a match", () => {
  test("shows it with its score but not its plays, before the next match", async () => {
    const world = await published({ games: [entry(1, T), entry(2, T + DAY)], now: T + HOUR });
    world.write(1, {});
    world.addPlay(1, 1);
    const { match, ...others } = await world.season();
    expect(match).toMatchObject({ id: "2027-1", score: { phase: "playing", quarter: 2, clock: 61, totals: TOTALS } });
    expect(Object.keys(match.score)).toEqual(["phase", "quarter", "clock", "totals"]);
    expect(others).toMatchObject({ status: "live", upcoming: [{ id: "2027-2" }] });
    expect(JSON.stringify(others)).not.toContain("score");
    expect(await world.home()).toMatchObject({ status: "live", match });
  });

  test("the next match takes its place once it is confirmed", async () => {
    const world = await published({ games: [entry(1, T), entry(2, T + DAY)], now: T + 3 * HOUR });
    world.write(1, { phase: "full" });
    expect(await world.home()).toMatchObject({ status: "checking", match: { id: "2027-1", score: { phase: "full" } } });
    world.write(1, { phase: "full", isConfirmed: true });
    world.now += 15 * SECOND;
    expect(await world.season()).toMatchObject({ status: "next", match: { id: "2027-2", score: null }, upcoming: [] });
  });

  test("of two matches that have started, the first one, then the second one", async () => {
    const world = await published({ games: [entry(1, T), entry(2, T + 3 * HOUR)], now: T + 3 * HOUR + MINUTE });
    world.write(1, { quarter: 4 });
    world.write(2, { quarter: 1 });
    expect((await world.home()).match.id).toBe("2027-1");
    world.write(1, { phase: "full", isConfirmed: true });
    world.now += 15 * SECOND;
    expect(await world.home()).toMatchObject({ status: "live", match: { id: "2027-2", score: { quarter: 1 } } });
  });

  test("a calendar that is too old is down, except during a match", async () => {
    const world = await published({ readAt: T - DAY, now: T + HOUR, games: [entry(1, T), entry(2, T + DAY)] });
    world.write(1, {});
    expect(await world.season()).toMatchObject({ status: "live", match: { id: "2027-1" }, upcoming: [] });
    world.write(1, { phase: "full", isConfirmed: true });
    world.now += MINUTE;
    expect(await world.season()).toMatchObject({ status: "down", match: null, upcoming: [] });
  });
});

describe("a made-up match", () => {
  const view = (world) => world.read({ view: "match", slug: SLUG });

  test("is published on the preview as one more match, outside of `upcoming`, and leaves its place at the end", async () => {
    const world = createMadeUpWorld();
    world.freezeCalendar();
    world.items.set("2027 match#1", toItem({ season: 2027, sk: "match#1", round: 1, home: "A", away: "B", venue: "C", roundName: "R", localTime: "x", slug: "y", startAt: NOW + 5 * HOUR, follow: "followed" }));
    const { matchId, expected } = await world.finish(world.guard({ script: 1, speed: 20 }));
    expect(await world.read({ view: "season" })).toMatchObject({ status: "open", match: { id: matchId, score: null }, upcoming: [{ id: "2027-1" }] });
    expect(await view(world)).toMatchObject({ status: "open", live: null, match: { id: matchId, home: "Test Home" } });
    world.startGuards();
    await world.run(NOW + 5 * MINUTE);
    const during = await world.read({ view: "season" });
    expect(during).toMatchObject({ status: "live", match: { id: matchId, score: { phase: expect.stringMatching(/playing|break/) } }, upcoming: [{ id: "2027-1" }] });
    const { live } = await view(world);
    expect(Object.keys(live)).toEqual(["rev", "state", "closed", "sourceAt", "heardAt", "plays"]);
    expect(live.plays.length).toBe(["home", "away"].reduce((sum, side) => sum + live.state.totals[side].goal + live.state.totals[side].behind, 0));
    await world.run(NOW + 13 * MINUTE);
    expect(await view(world)).toMatchObject({ status: "final", live: { state: { totals: expected, isConfirmed: true } } });
    const after = await world.read({ view: "season" });
    expect(after).toMatchObject({ status: "next", match: { id: "2027-1" }, upcoming: [] });
    world.isStopped = true;
  });

  test("only the last one counts, and its address leads to it", async () => {
    const world = createMadeUpWorld();
    world.freezeCalendar();
    const first = await world.finish(world.guard({ script: 1, delay: 0 }));
    await world.run(world.now + MINUTE);
    expect((await view(world)).match.id).toBe(first.matchId);
    const second = await world.finish(world.guard({ script: 2, delay: 0 }));
    await world.run(world.now + MINUTE);
    expect((await world.read({ view: "home" })).match.id).toBe(second.matchId);
    expect((await view(world)).match.id).toBe(second.matchId);
  });

  test("does not exist in production, and its season is never read", async () => {
    const preview = createMadeUpWorld();
    await preview.finish(preview.guard({ script: 1, delay: 0 }));
    const world = createMadeUpWorld({ isPreview: false });
    for (const [key, item] of preview.items) world.items.set(key, item);
    world.freezeCalendar();
    expect(await view(world)).toEqual({ statusCode: 404, error: "unknown-match" });
    expect(await world.read({ view: "home" })).toMatchObject({ status: "none", match: null });
    expect(world.requests.length).toBe(2);
    expect(JSON.stringify(world.requests)).not.toContain('"2000"');
  });
});
