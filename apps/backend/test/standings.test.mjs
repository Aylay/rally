// The standings and the campaign on the feed: rally-ws, rally-feed and rally-ingest on the same tables, with a
// simulated clock. With the switch off, they are compared with the calculation made before the feed.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  BOTS, PREDICTIONS, SEED_EVENTS, botPick, computeStandings, deriveState, feedIdOf, feedOf, isWinningChoice, lifecycle,
  loopMsOf, loopStartOf, makeRng, sequenceStartOf, tallyOf,
} from "../../../packages/engine/src/index.ts";
import { read } from "../src/ws/store.mjs";
import { HALF_TIME_ANCHOR, createFeedWorld } from "./feed-world.mjs";
import { LOOP_1, LOOP_MS as SHORT_LOOP_MS, allMessages, createWorld } from "./world.mjs";

const TIMING = { baseStartedAt: LOOP_1, lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 15_000 };
const LOOP_MS = loopMsOf(TIMING);
const [Q1, H1, BRONZE] = PREDICTIONS;
const INGLES = "player_ingles", MILLS = "player_mills";
const TOKEN = "3b241101-e2bb-4255-8caf-4136c566a962";
// ms after the start of the loop
const RESULT = sequenceStartOf(TIMING, 31), KNOWN = RESULT + 601, CORRECTED = RESULT + 5_250, OFFICIAL = RESULT + 9_000;
const startOf = (loop) => loopStartOf(TIMING, loop);
const testError = () => Object.assign(new Error("Ada"), { name: "TestError" });

let lines;
const logged = (route = "sync") => lines.map((line) => JSON.parse(line)).filter((line) => line.route === route);
beforeEach(() => {
  lines = [];
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, method).mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  for (const line of lines) expect(line).not.toMatch(/ada|bob|player_|visitor/i);
});

// ----- What is expected, from the real match -----

const realTally = (p) => tallyOf(deriveState(SEED_EVENTS, p.lockAtSequence), p.resolveOn);
const botChoice = (loop, p, bot) => botPick(loop, p.id, bot, p.options, realTally(p));
/** The points of the bots, when the right answers are these: `{ predictionId: winner }`. */
const botPoints = (loop, winners) => Object.fromEntries(BOTS.map((bot) =>
  [bot.name, 10 * PREDICTIONS.filter((p) => winners[p.id] === botChoice(loop, p, bot)).length]));
const pointsOf = ({ rows }, isBot) => Object.fromEntries(rows.filter((row) => row.isBot === isBot).map((row) => [row.name, row.points]));
const humanPoints = (message) => pointsOf(message, false);
/** The rows once the whole real match is known. */
const realRows = (loop, humanPicks, seq = 73) =>
  computeStandings({ cycleIndex: loop, seq, events: SEED_EVENTS, predictions: PREDICTIONS, humanPicks });

// ----- Rooms -----

const ANSWERS = { Ada: { [H1.id]: MILLS }, Bob: { [H1.id]: INGLES } };
const ALL_ANSWERS = {
  Ada: { [Q1.id]: "team_aus", [H1.id]: MILLS, [BRONZE.id]: "team_fra" },
  Bob: { [Q1.id]: "team_fra", [H1.id]: INGLES, [BRONZE.id]: "team_aus" },
};

/**
 * Plays a loop with these answers. `syncs`: ms after the start of the loop. `isSent`: whether
 * rally-feed runs. `prepare(world, at)` can plan anything else. Gives the world, and `standings`: ms → message.
 */
async function play({ loop = 1, answers = ANSWERS, syncs, isSent = true, prepare }) {
  const world = createFeedWorld({ now: startOf(loop) });
  const at = (ms, action) => world.at(startOf(loop) + ms, action);
  world.feedReads = 0;
  world.before = (operation, { TableName }) => { if (TableName === "Feed") world.feedReads++; };
  for (const name of Object.keys(answers)) {
    await world.connect(name);
    await world.legacyJoin(name, name);
  }
  await world.connect("viewer");
  for (const [name, choices] of Object.entries(answers)) {
    for (const [predictionId, choice] of Object.entries(choices)) {
      const { openAtSequence } = PREDICTIONS.find((p) => p.id === predictionId);
      at(sequenceStartOf(TIMING, openAtSequence), () => world.pick(name, { predictionId, choice, cycleIndex: loop }));
    }
  }
  prepare?.(world, at);
  const standings = new Map();
  for (const ms of syncs) {
    at(ms, async () => {
      expect(await world.sync("viewer")).toEqual({ statusCode: 200 });
      const message = world.received("viewer").filter(({ type }) => type === "standings").at(-1);
      expect(message.cycleIndex).toBe(loop);
      standings.set(ms, message);
    });
  }
  const { run } = isSent ? await world.start() : {};
  // Without its anchor, the run ends with the loop.
  const ended = new Promise((resolve) => { at(LOOP_MS - 1, () => { world.tables.State.delete("match#test"); resolve(); }); });
  await world.until(ended);
  if (run) await world.until(run);
  expect([...standings.keys()]).toEqual([...syncs].sort((a, b) => a - b));
  return { world, standings };
}

/** Loses these messages, whatever the number of tries. */
const lose = (world, ...ids) => {
  world.feed.onIngestRequest = (_operation, { Key }) => { if (ids.includes(Key?.id?.S)) throw testError(); };
};
const messageOf = (loop, id) => feedOf(loop, TIMING).map(({ message }) => message).find((m) => feedIdOf(m) === id);
const stats = (world) => [...world.tables.Stats.values()].map(read)
  .map(({ campaignId: _campaignId, day: _day, ...counters }) => counters);

// ----- Switch off -----

describe("with the switch off", () => {
  /** The message as it was built before the feed. */
  function formerStandings({ cycleIndex, seq, items, connections, sender }) {
    const choicesOf = (item, predictions = PREDICTIONS) =>
      Object.fromEntries(predictions.filter((p) => item?.[p.id] !== undefined).map((p) => [p.id, item[p.id]]));
    const players = new Map(items.filter((item) => Object.keys(choicesOf(item)).length > 0)
      .map((item) => [item.playerId, { name: item.name, item }]));
    for (const { playerId, name } of [...connections, sender]) {
      if (playerId) players.set(playerId, { name, item: players.get(playerId)?.item });
    }
    const humanPicks = Object.create(null);
    for (const { name, item } of players.values()) humanPicks[name] = choicesOf(item);
    let humans = 0;
    const rows = computeStandings({ cycleIndex, seq, events: SEED_EVENTS, predictions: PREDICTIONS, humanPicks })
      .filter((row) => row.isBot || ++humans <= 100 || row.name === sender.name);
    const isPhase = (...phases) => (p) => phases.includes(lifecycle(p, seq));
    const revealed = PREDICTIONS.filter(isPhase("locked", "resolved"));
    const listed = new Set(rows.filter((row) => !row.isBot).map((row) => row.name));
    const picks = Object.create(null);
    for (const { name, item } of players.values()) {
      const choices = choicesOf(item, revealed);
      if (listed.has(name) && Object.keys(choices).length > 0) picks[name] = choices;
    }
    const open = PREDICTIONS.find(isPhase("open"));
    const picked = open ? {
      predictionId: open.id,
      names: [...players.values()].filter(({ item }) => item?.[open.id] !== undefined).map(({ name }) => name).sort(),
    } : null;
    return { type: "standings", cycleIndex, seq, rows, picks, picked };
  }

  test("the standings are those of before, byte for byte, and the feed is never read", async () => {
    const NAMES = ["Ada", "Bob", "constructor", "42", "Éloïse", "Zed"];
    const rng = makeRng("off");
    const world = createWorld();
    const tables = new Set();
    world.before = (_operation, { TableName }) => { tables.add(TableName); };
    world.goTo(0);
    await world.connect("viewer");
    for (const [i, name] of NAMES.entries()) {
      await world.connect(`c${i}`);
      await world.join(`c${i}`, name, TOKEN);
    }
    let compared = 0;
    for (let loop = 1; loop <= 4; loop++) {
      const answered = new Set(); // connections that answered the prediction of the campaign
      const right = new Set();
      for (let seq = 1; seq <= 73; seq++) {
        world.goTo((seq - 1) * 1_500, loop);
        const opened = PREDICTIONS.find((p) => p.openAtSequence === seq);
        for (const i of opened ? NAMES.keys() : []) {
          if (rng() < 0.3) continue;
          const choice = opened.options[Math.floor(rng() * opened.options.length)];
          await world.pick(`c${i}`, { predictionId: opened.id, choice, cycleIndex: loop });
          if (opened !== H1) continue;
          answered.add(i);
          if (isWinningChoice(H1, deriveState(SEED_EVENTS, H1.resolveAtSequence), choice)) right.add(i);
        }
        if (seq === 40) await world.disconnect("c1"); // answered, then left
        if (seq === 50) { await world.connect("c1"); await world.join("c1", "Bob2", TOKEN); }
        if (seq === 73) await world.disconnect("c1");
        const id = seq % 2 ? "viewer" : "c0";
        const before = stats(world)[0];
        await world.sync(id);
        const connections = [...world.tables.Connections.values()].map(read);
        const items = [...world.tables.Picks.values()].map(read).filter((item) => item.cycleIndex === loop);
        expect(allMessages.at(-1), `loop ${loop}, sequence ${seq}`).toBe(JSON.stringify(formerStandings({
          cycleIndex: loop, seq, items, connections, sender: connections.find(({ connectionId }) => connectionId === id),
        })));
        compared++;
        // The campaign: counted once, at the result.
        const after = stats(world)[0];
        if (seq !== H1.resolveAtSequence) expect(after).toEqual(before);
        else {
          expect(after).toEqual({
            players: (before?.players ?? 0) + answered.size, entries: (before?.entries ?? 0) + answered.size,
            correct: (before?.correct ?? 0) + right.size, lastLoop: loop,
          });
        }
      }
      world.goTo(SHORT_LOOP_MS - 1, loop);
      await world.connect("c1");
      await world.join("c1", "Bob", TOKEN);
    }
    expect(compared).toBe(292);
    expect([...tables]).not.toContain("Feed");
    expect(lines).toEqual([]);
  });
});

// ----- Switch on -----

describe("provisional points", () => {
  test.each([1, 3, 5])("odd loop %i: Mills has them after the result, then Ingles after the corrections", async (loop) => {
    const syncs = [];
    for (let ms = KNOWN; ms < LOOP_MS - 1; ms += 487) syncs.push(ms);
    const { standings } = await play({ loop, syncs: [RESULT - 1, ...syncs, CORRECTED - 1, CORRECTED + 1] });
    expect(humanPoints(standings.get(RESULT - 1))).toEqual({ Ada: 0, Bob: 0 });
    expect([CORRECTED - 1, CORRECTED + 1].every((ms) => standings.has(ms))).toBe(true);
    for (const [ms, message] of standings) {
      if (ms < KNOWN) continue;
      expect(humanPoints(message), `${ms} ms`).toEqual(ms <= CORRECTED ? { Ada: 10, Bob: 0 } : { Ada: 0, Bob: 10 });
    }
  });

  test.each([2, 4])("even loop %i: nothing moves between the result and the official one", async (loop) => {
    const { standings } = await play({ loop, syncs: [KNOWN, CORRECTED - 1, CORRECTED + 1, OFFICIAL - 1, OFFICIAL + 1] });
    const all = [...standings.values()];
    expect(humanPoints(all[0])).toEqual({ Ada: 0, Bob: 10 });
    for (const { rows } of all) expect(rows).toEqual(all[0].rows);
  });

  test("the bots keep their choices during the correction, and their points follow", async () => {
    const { standings } = await play({ syncs: [KNOWN, CORRECTED - 1, CORRECTED + 1, OFFICIAL + 1] });
    const winners = (h1) => ({ [Q1.id]: "team_aus", [H1.id]: h1 });
    const before = botPoints(1, winners(MILLS)), after = botPoints(1, winners(INGLES));
    expect(before).not.toEqual(after);
    expect([...standings.values()].map((message) => pointsOf(message, true))).toEqual([before, before, after, after]);
  });

  test("a correction that comes after the lock does not change the choice of a bot", async () => {
    // Sequence 18 goes from Ingles to Fournier, who wins. At the lock, Ingles would then be the last one:
    // the bots that pick the last option would leave Fournier for Ingles.
    const FOURNIER = "player_fournier";
    const lateAt = sequenceStartOf(TIMING, H1.lockAtSequence + 1) + 2_000;
    const { event } = messageOf(2, "event#018#1");
    const correction = { kind: "event", rev: 2, at: lateAt, event: { ...event, teamId: "team_fra", playerId: FOURNIER } };
    const { standings } = await play({
      loop: 2, syncs: [KNOWN],
      prepare: (world, at) => at(lateAt, async () => {
        expect(await world.feed.ingest({ cycleIndex: 2, messages: [correction] })).toMatchObject({ accepted: 1 });
      }),
    });
    expect(humanPoints(standings.get(KNOWN))).toEqual({ Ada: 0, Bob: 0 });
    const expected = botPoints(2, { [Q1.id]: "team_aus", [H1.id]: FOURNIER });
    expect(BOTS.some((bot) => botChoice(2, H1, bot) === FOURNIER)).toBe(true);
    expect(pointsOf(standings.get(KNOWN), true)).toEqual(expected);
  });
});

describe("the end of the loop", () => {
  const END = LOOP_MS - 2;

  test.each([1, 2, 3, 4])("loop %i ends on the standings of the switch off", async (loop) => {
    const { standings, world } = await play({ loop, answers: ALL_ANSWERS, syncs: [END] });
    expect(standings.get(END)).toMatchObject({ seq: 73, rows: realRows(loop, ALL_ANSWERS), picks: ALL_ANSWERS, picked: null });
    expect(world.feedReads).toBe(2); // the answer to `watch`, then a single one for the standings
    expect(logged()).toEqual([]);
  });

  test.each([1, 2])("loop %i ends right when the sender stops in the middle", async (loop) => {
    const { standings, world } = await play({
      loop, answers: ALL_ANSWERS, syncs: [END],
      prepare: (w, at) => at(48_000, () => { w.feed.isIngestOn = false; }), // between the result and its corrections
    });
    expect(logged("feed")).toEqual([{ route: "feed", reason: "refused", count: expect.any(Number) }]);
    expect(world.items(loop).length).toBeGreaterThan(20);
    expect(world.items(loop).length).toBeLessThan(40);
    expect(standings.get(END).rows).toEqual(realRows(loop, ALL_ANSWERS));
  });
});

describe("a result whose last event is missing", () => {
  const LAST = "event#031#1";
  const plannedAt = messageOf(2, LAST).at;
  const NONE = { Ada: 0, Bob: 0 }, POINTS = { Ada: 0, Bob: 10 };

  test("gives no points, then gives them as soon as it comes", async () => {
    const { standings } = await play({
      loop: 2, syncs: [plannedAt + 1, plannedAt + 1_499, plannedAt + 1_501],
      prepare: (world, at) => {
        lose(world, LAST);
        at(plannedAt + 1_500, async () => {
          world.feed.onIngestRequest = undefined;
          expect(await world.feed.ingest({ cycleIndex: 2, messages: [messageOf(2, LAST)] })).toMatchObject({ accepted: 1 });
        });
      },
    });
    expect([...standings.values()].map(humanPoints)).toEqual([NONE, NONE, POINTS]);
  });

  test("gives them 3 seconds after its time when it is lost", async () => {
    const { standings, world } = await play({
      loop: 2, syncs: [plannedAt + 1, plannedAt + 2_999, plannedAt + 3_000], prepare: (w) => lose(w, LAST),
    });
    expect(world.items(2).map((item) => item.id.S)).not.toContain(LAST);
    expect([...standings.values()].map(humanPoints)).toEqual([NONE, NONE, POINTS]);
  });
});

describe("without a readable feed", () => {
  const SYNCS = [1_000, 22_600, RESULT, ...[1, 2].map((loop) => messageOf(loop, "event#031#1").at), KNOWN, CORRECTED - 1, CORRECTED, OFFICIAL, 110_000, LOOP_MS - 2];
  /** The standings of the script, played without any delay. */
  const scriptRows = (loop, ms, seq) => computeStandings({
    cycleIndex: loop, seq, predictions: PREDICTIONS, humanPicks: ALL_ANSWERS, timing: TIMING,
    messages: feedOf(loop, TIMING).map(({ message }) => message).filter((m) => m.at <= ms),
  });
  function expectScript(loop, standings) {
    for (const [ms, { rows, seq }] of standings) expect(rows, `${ms} ms`).toEqual(scriptRows(loop, ms, seq));
    expect(humanPoints(standings.get(LOOP_MS - 2))).toEqual({ Ada: 20, Bob: 10 });
  }

  test.each([1, 2])("loop %i: no message received gives the standings of the script, without delay", async (loop) => {
    const { standings, world } = await play({ loop, answers: ALL_ANSWERS, syncs: SYNCS, isSent: false });
    expect(world.items()).toEqual([]);
    expect(world.feedReads).toBe(SYNCS.length);
    expectScript(loop, standings);
    expect(lines).toEqual([]);
  });

  test("a table that fails: the standings are sent, the loop is counted, and each failure is logged", async () => {
    const { standings, world } = await play({
      answers: ALL_ANSWERS, syncs: SYNCS,
      prepare: (w) => {
        w.before = (operation, { TableName }) => { if (operation === "Query" && TableName === "Feed") throw testError(); };
      },
    });
    expect(world.items(1).length).toBeGreaterThan(70);
    expectScript(1, standings);
    expect(stats(world)).toEqual([{ players: 2, entries: 2, correct: 1, lastLoop: 1 }]);
    expect(logged()).toEqual(SYNCS.map(() => ({ route: "sync", reason: "feed-failed", error: "TestError" })));
  });

  test.each([{ body: "{", error: "SyntaxError" }, { body: "null", error: "TypeError" }])("a message that is $body does not stop the standings either", async ({ body, error }) => {
    const { standings } = await play({
      answers: ALL_ANSWERS, syncs: [KNOWN], isSent: false,
      prepare: (world) => world.tables.Feed.set("1 x", { cycleIndex: { N: "1" }, id: { S: "x" }, body: { S: body } }),
    });
    expect(standings.get(KNOWN).rows).toEqual(scriptRows(1, KNOWN, 31));
    expect(logged()).toEqual([{ route: "sync", reason: "feed-failed", error }]);
  });

  test("the feed is read in a consistent way, together with the picks and the connections", async () => {
    const requests = [];
    await play({
      syncs: [KNOWN], isSent: false,
      prepare: (world, at) => at(KNOWN - 1, () => {
        world.before = (operation, input) => { requests.push([operation, input.TableName, input.ConsistentRead]); };
        world.after = (operation, { TableName }) => { requests.push(`${TableName} read`); };
      }),
    });
    expect(requests.slice(2, 5)).toEqual([["Query", "Picks", true], ["Scan", "Connections", false], ["Query", "Feed", true]]);
  });
});

describe("the campaign", () => {
  const COUNTED = [{ players: 2, entries: 2, correct: 1, lastLoop: 1 }];

  /** Counts right after each of these syncs, as `[ms, counters]`. `writes`: those of the counters. */
  async function countsAt(options) {
    const seen = [];
    let writes = 0;
    await play({
      ...options,
      prepare: (world, at) => {
        options.prepare?.(world, at);
        const { before } = world;
        world.before = (operation, input) => {
          if (input.TableName === "Stats") writes++;
          return before?.(operation, input);
        };
        for (const ms of options.syncs) at(ms + 0.5, () => { seen.push([ms, stats(world), writes]); });
      },
    });
    return seen;
  }

  // Ada chose Mills and Cat chose Ingles, like Bob: a loop counted at the provisional result would have 1 right answer.
  test.each([
    { loop: 1, label: "odd" }, { loop: 2, label: "even" },
  ])("$label loop: nothing between the result and the official one, then a single count, for Ingles", async ({ loop }) => {
    const answers = { ...ANSWERS, Cat: { [H1.id]: INGLES } };
    const seen = await countsAt({ loop, answers, syncs: [KNOWN, CORRECTED - 1, CORRECTED + 1, OFFICIAL - 1, OFFICIAL + 1, 100_000] });
    const counted = [{ players: 3, entries: 3, correct: 2, lastLoop: loop }];
    expect(seen).toEqual([
      [KNOWN, [], 0], [CORRECTED - 1, [], 0], [CORRECTED + 1, [], 0], [OFFICIAL - 1, [], 0], [OFFICIAL + 1, counted, 1], [100_000, counted, 1],
    ]);
  });

  test("twenty requests at the same instant count once", async () => {
    let counted;
    await play({
      syncs: [],
      prepare: (world, at) => at(OFFICIAL + 1, async () => {
        const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => world.sync(["viewer", "Ada", "Bob"][i % 3])));
        expect(answers).toEqual(Array(20).fill({ statusCode: 200 }));
        counted = stats(world);
      }),
    });
    expect(counted).toEqual(COUNTED);
  });

  test("an official message known before one of its corrections is not enough", async () => {
    const [LOST, OFFICIAL_ID] = ["event#030#2", "official#031"];
    const seen = await countsAt({
      // The official message comes 1 second early, the most that rally-ingest accepts.
      syncs: [OFFICIAL - 999, CORRECTED + 2_999, CORRECTED + 3_000],
      prepare: (world, at) => {
        lose(world, LOST);
        at(OFFICIAL - 1_000, async () => {
          expect(await world.feed.ingest({ cycleIndex: 1, messages: [messageOf(1, OFFICIAL_ID)] })).toMatchObject({ accepted: 1 });
        });
      },
    });
    expect(seen).toEqual([[OFFICIAL - 999, [], 0], [CORRECTED + 2_999, [], 0], [CORRECTED + 3_000, COUNTED, 1]]);
  });
});
