import { describe, expect, test } from "vitest";
import { deriveClock, loopStartOf, makeRng } from "../../../packages/engine/src/index.ts";
import { switchHalfTime } from "../scripts/half-time.mjs";
import { watchLogs } from "./logs.mjs";
import { ANCHOR, LOOP_1, START, createWorld } from "./world.mjs";

const OFF = { baseStartedAt: LOOP_1, lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 0 };
const ON = { ...OFF, halfTimeMs: 15_000 };
const BRONZE = "pred_bronze", H1 = "pred_h1_topscorer";
const { logged } = watchLogs();

const itemOf = ({ baseStartedAt, halfTimeMs }) =>
  ({ ...ANCHOR, baseStartedAt: { N: String(baseStartedAt) }, halfTimeMs: { N: String(halfTimeMs) } });
const store = (world, anchor) => world.tables.State.set("match#test", itemOf(anchor));

describe("with the half-time on", () => {
  test("the bronze prediction opens and locks to the millisecond", async () => {
    const world = createWorld({ anchor: itemOf(ON) });
    await world.connect("c1");
    await world.legacyJoin("c1", "Ada");
    const answerAt = async (ms) => {
      world.now = LOOP_1 + ms;
      world.clear();
      await world.pick("c1", { predictionId: BRONZE, choice: "team_fra" });
      const [{ type, reason }] = world.received("c1");
      return reason ?? type;
    };
    expect(await answerAt(56_999)).toBe("not_open");
    expect(await answerAt(57_000)).toBe("pick_ok");
    expect(await answerAt(103_499)).toBe("pick_ok");
    expect(await answerAt(103_500)).toBe("locked");
  });
});

describe("switching the half-time", () => {
  test("on, then off: the loop number goes up each time, and every loop is counted", async () => {
    const world = createWorld({ anchor: itemOf(OFF) });
    for (const id of ["c1", "c2", "c3"]) await world.connect(id);
    await world.legacyJoin("c1", "Ada");
    await world.legacyJoin("c2", "Bob");

    /** Plays the loop up to its first half: three views, two players, one right answer and one wrong. */
    async function play(anchor, cycleIndex) {
      const startedAt = loopStartOf(anchor, cycleIndex);
      world.now = startedAt + 24_000;
      for (const id of ["c1", "c2", "c3"]) await world.seen(id, cycleIndex);
      await world.pick("c1", { predictionId: H1, choice: "player_ingles", cycleIndex });
      await world.pick("c2", { predictionId: H1, choice: "player_mills", cycleIndex });
      world.now = startedAt + 45_000;
      await world.sync("c3");
      const { type, cycleIndex: told, seq } = world.received("c3").at(-1);
      expect({ type, told, seq }).toEqual({ type: "standings", told: cycleIndex, seq: 31 });
      const [counters, ...others] = world.tables.Stats.values();
      expect(others).toEqual([]);
      return ["views", "players", "entries", "correct", "lastLoop"].map((key) => Number(counters[key].N));
    }
    /** Switches during the final break. */
    function change(anchor, cycleIndex, halfTimeMs) {
      const now = loopStartOf(anchor, cycleIndex + 1) - 5_000;
      const changed = { ...anchor, ...switchHalfTime(anchor, halfTimeMs, now) };
      expect(deriveClock(anchor, now)).toEqual({ cycleIndex, seq: 73, paused: true });
      expect(deriveClock(changed, now)).toEqual({ cycleIndex: cycleIndex + 1, seq: 1, paused: false });
      store(world, changed);
      return changed;
    }

    expect(await play(OFF, 1)).toEqual([3, 2, 2, 1, 1]);
    const on = change(OFF, 1, 15_000);
    expect(await play(on, 2)).toEqual([6, 4, 4, 2, 2]);
    expect(await play(on, 3)).toEqual([9, 6, 6, 3, 3]);
    const off = change(on, 3, 0);
    expect(await play(off, 4)).toEqual([12, 8, 8, 4, 4]);
    expect(logged()).toEqual([]);
  });

  test("at 1,000 random moments: always the next loop, at sequence 1", () => {
    const rng = makeRng("half-time");
    for (let i = 0; i < 1000; i++) {
      const [from, to] = rng() < 0.5 ? [OFF, ON] : [ON, OFF];
      const now = LOOP_1 + Math.floor(rng() * 90 * 24 * 3_600_000); // over three months
      const { cycleIndex } = deriveClock(from, now);
      const change = switchHalfTime(from, to.halfTimeMs, now);
      expect(change.halfTimeMs).toBe(to.halfTimeMs);
      expect(deriveClock({ ...from, ...change }, now)).toEqual({ cycleIndex: cycleIndex + 1, seq: 1, paused: false });
      // One millisecond earlier is still the break of the loop before: the start is exact.
      expect(deriveClock({ ...from, ...change }, now - 1)).toEqual({ cycleIndex, seq: 73, paused: true });
    }
  });
});

describe("the anchor is read again", () => {
  /** An instance that read the anchor at START, in loop 1. The table then says loop 8. */
  async function running() {
    const world = createWorld();
    world.reads = 0;
    world.before = (operation, { TableName }) => { if (TableName === "State") world.reads++; };
    await world.connect("c1");
    const loopAt = async (ms) => {
      world.now = START + ms;
      world.clear();
      expect(await world.sync("c1")).toEqual({ statusCode: 200 });
      return world.received("c1")[0].cycleIndex;
    };
    expect(await loopAt(0)).toBe(1);
    store(world, { ...OFF, baseStartedAt: LOOP_1 - 7 * 124_500 });
    return { world, loopAt };
  }

  test("after one minute, not one millisecond earlier", async () => {
    const { loopAt } = await running();
    expect(await loopAt(59_999)).toBe(1);
    expect(await loopAt(60_000)).toBe(8);
  });

  test("once a minute", async () => {
    const { world, loopAt } = await running();
    const reads = [];
    for (const ms of [30_000, 59_999, 60_000, 60_001, 119_999, 120_000, 179_999]) {
      await loopAt(ms);
      reads.push(world.reads);
    }
    expect(reads).toEqual([1, 1, 2, 2, 2, 3, 3]);
  });

  test("a read that fails is logged, and the previous anchor serves for another minute", async () => {
    const { world, loopAt } = await running();
    const count = world.before;
    world.before = (operation, input) => {
      count(operation, input);
      if (input.TableName === "State") throw Object.assign(new Error("c1"), { name: "TestError" });
    };
    expect(await loopAt(60_000)).toBe(1);
    expect(await loopAt(90_000)).toBe(1);
    expect(world.reads).toBe(2);
    expect(logged()).toEqual([{ route: "sync", reason: "anchor-stale", error: "TestError" }]);
    world.before = count;
    expect(await loopAt(120_000)).toBe(9); // 135 s after the base: one loop later
  });

  test("a read that finds nothing keeps the previous anchor", async () => {
    const { world, loopAt } = await running();
    world.tables.State.clear();
    expect(await loopAt(60_000)).toBe(1);
    expect(world.reads).toBe(2);
    expect(logged()).toEqual([]);
  });
});
