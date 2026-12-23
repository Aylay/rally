import { describe, expect, test } from "vitest";
import { PREDICTIONS, SEED_EVENTS, computeStandings } from "../../../packages/engine/src/index.ts";
import { watchLogs } from "./logs.mjs";
import { START, createWorld } from "./world.mjs";

const TOKEN = "0b9f6a52-3c1d-4e8a-9f27-5d6c7b8a9e01";
const OTHER_TOKEN = "7d1e2f30-4a5b-4c6d-8e9f-a0b1c2d3e4f5";
const Q1 = "pred_q1_leader", H1 = "pred_h1_topscorer", BRONZE = "pred_bronze";
const { logged } = watchLogs();

// ms after the start of the loop
const WINDOWS = [
  { predictionId: Q1, open: 3_000, lock: 15_000, resolve: 22_500, right: "team_aus", wrong: "team_fra" },
  { predictionId: H1, open: 24_000, lock: 34_500, resolve: 45_000, right: "player_ingles", wrong: "player_mills" },
  { predictionId: BRONZE, open: 46_500, lock: 88_500, resolve: 106_500, right: "team_fra", wrong: "team_aus" },
];
const LAST_SEQUENCE = 108_000;

/** A room at the start of loop 1. `players`: connection → nickname, or null for a spectator. */
async function room(players) {
  const world = createWorld();
  world.goTo(0);
  for (const [id, name] of Object.entries(players)) {
    await world.connect(id);
    if (name) await world.legacyJoin(id, name);
  }
  world.clear();
  return world;
}

const rejected = (reason, { predictionId = Q1, cycleIndex = 1, kept = null } = {}) =>
  ({ type: "pick_rejected", predictionId, cycleIndex, reason, kept });
const accepted = (predictionId, choice, cycleIndex = 1) => ({ type: "pick_ok", predictionId, choice, cycleIndex });
const picked = (name, predictionId, cycleIndex = 1) => ({ type: "picked", name, predictionId, cycleIndex });

/** The last message that a connection received. */
const last = (world, id) => world.received(id).at(-1);
async function standings(world, id) {
  await world.sync(id);
  return last(world, id);
}
/** Rows as "rank name points". */
const table = ({ rows }) => rows.map((row) => `${row.rank} ${row.name} ${row.points}`);
const storedItem = (world, cycleIndex = 1) => [...world.tables.Picks.values()].find((item) => item.cycleIndex.N === String(cycleIndex));

describe("pick: the window", () => {
  test.each(WINDOWS)("$predictionId opens and locks to the millisecond", async ({ predictionId, open, lock, right }) => {
    const world = await room({ c1: "Ada" });
    const answerAt = async (ms) => {
      world.goTo(ms);
      world.clear();
      await world.pick("c1", { predictionId, choice: right });
      return world.received("c1")[0];
    };
    expect(await answerAt(open - 1)).toEqual(rejected("not_open", { predictionId }));
    expect(world.tables.Picks.size).toBe(0);
    expect(await answerAt(open)).toEqual(accepted(predictionId, right));
    expect(await answerAt(lock - 1)).toEqual(accepted(predictionId, right));
    expect(await answerAt(lock)).toEqual(rejected("locked", { predictionId, kept: right }));
    expect(await answerAt(LAST_SEQUENCE)).toEqual(rejected("locked", { predictionId, kept: right }));
    expect(storedItem(world).writes).toEqual({ N: "2" });
  });

  test("a pick received 1 ms before the lock is accepted, even if the tables answer after it", async () => {
    const world = await room({ c1: "Ada" });
    world.goTo(14_999);
    world.before = () => { world.now += 1_000; };
    await world.pick("c1");
    expect(world.received("c1")[0]).toEqual(accepted(Q1, "team_aus"));
    expect(storedItem(world)).toMatchObject({ [Q1]: { S: "team_aus" }, expiresAt: { N: String(START / 1000 + 3_600) } });
  });
});

describe("pick: the refusals", () => {
  test("follow the order of the contract", async () => {
    const world = await room({ c1: "Ada", c2: null });
    const answer = async (id, message) => {
      world.clear();
      await world.pick(id, message);
      expect(world.sent).toHaveLength(1); // to the sender only
      return last(world, id);
    };
    const wrong = { predictionId: "pred_x", choice: "x", cycleIndex: 9 };
    world.goTo(2_999);
    expect(await answer("c2", wrong)).toEqual(rejected("not_joined", wrong));
    expect(await answer("c1", wrong)).toEqual(rejected("wrong_cycle", wrong));
    expect(await answer("c1", { ...wrong, cycleIndex: 1 })).toEqual(rejected("unknown_prediction", { predictionId: "pred_x" }));
    expect(await answer("c1", { choice: "player_mills" })).toEqual(rejected("unknown_choice"));
    expect(await answer("c1")).toEqual(rejected("not_open"));
    world.goTo(15_000);
    expect(await answer("c1", { choice: "x" })).toEqual(rejected("unknown_choice"));
    expect(await answer("c1")).toEqual(rejected("locked"));
    expect(world.tables.Picks.size).toBe(0);
    expect(logged().map((line) => line.reason)).toEqual([
      "not_joined", "wrong_cycle", "unknown_prediction", "unknown_choice", "not_open", "unknown_choice", "locked",
    ]);
  });

  test.each(["constructor", "__proto__", "name", "writes"])("« %s » is not a prediction", async (predictionId) => {
    const world = await room({ c1: "Ada" });
    world.goTo(3_000);
    await world.pick("c1");
    await world.pick("c1", { predictionId });
    expect(last(world, "c1")).toEqual(rejected("unknown_prediction", { predictionId }));
  });

  test("the previous and the next loop are refused, without telling the choice made in them", async () => {
    const world = await room({ c1: "Ada" });
    world.goTo(3_000);
    await world.pick("c1");
    world.goTo(3_000, 2);
    for (const cycleIndex of [1, 3]) {
      await world.pick("c1", { cycleIndex });
      expect(last(world, "c1")).toEqual(rejected("wrong_cycle", { cycleIndex }));
    }
    await world.pick("c1", { cycleIndex: 2 });
    expect(world.received("c1").slice(-2)).toEqual([accepted(Q1, "team_aus", 2), picked("Ada", Q1, 2)]);
  });

  test("tell the choice that is kept, only when the prediction is known in this loop", async () => {
    const world = await room({ c1: "Ada" });
    world.goTo(3_000);
    await world.pick("c1", { choice: "team_fra" });
    const answer = async (message) => { await world.pick("c1", message); return last(world, "c1"); };
    expect(await answer({ choice: "x" })).toEqual(rejected("unknown_choice", { kept: "team_fra" }));
    expect(await answer({ cycleIndex: 2 })).toEqual(rejected("wrong_cycle", { cycleIndex: 2 }));
    expect(await answer({ predictionId: "x" })).toEqual(rejected("unknown_prediction", { predictionId: "x" }));
    world.goTo(15_000);
    expect(await answer({})).toEqual(rejected("locked", { kept: "team_fra" }));
    expect(await answer({ predictionId: H1, choice: "player_mills" })).toEqual(rejected("not_open", { predictionId: H1 }));
  });

  test("the 10th write passes, the 11th is refused, and the next loop starts again", async () => {
    const world = await room({ c1: "Ada" });
    world.goTo(3_000);
    for (let i = 1; i <= 9; i++) await world.pick("c1", { choice: "team_fra" });
    await world.pick("c1", { choice: "team_aus" });
    expect(last(world, "c1")).toEqual(accepted(Q1, "team_aus"));
    await world.pick("c1", { choice: "team_fra" });
    expect(last(world, "c1")).toEqual(rejected("rate_limited", { kept: "team_aus" }));
    expect(storedItem(world)).toMatchObject({ [Q1]: { S: "team_aus" }, writes: { N: "10" } });

    world.goTo(24_000); // the limit is for the loop, not for a prediction
    await world.pick("c1", { predictionId: H1, choice: "player_mills" });
    expect(last(world, "c1")).toEqual(rejected("rate_limited", { predictionId: H1 }));
    world.goTo(34_500);
    await world.pick("c1", { predictionId: H1, choice: "player_mills" });
    expect(last(world, "c1")).toEqual(rejected("locked", { predictionId: H1 }));

    world.goTo(3_000, 2);
    await world.pick("c1", { cycleIndex: 2 });
    expect(world.received("c1").slice(-2)[0]).toEqual(accepted(Q1, "team_aus", 2));
  });

  test.each([
    { label: "unreadable", body: "{" },
    { label: "without a choice", body: JSON.stringify({ predictionId: Q1, cycleIndex: 1 }) },
    { label: "with a prediction that is not a text", body: JSON.stringify({ predictionId: 1, choice: "team_aus", cycleIndex: 1 }) },
    { label: "with a loop that is a text", body: JSON.stringify({ predictionId: Q1, choice: "team_aus", cycleIndex: "1" }) },
    { label: "with a loop that is not whole", body: JSON.stringify({ predictionId: Q1, choice: "team_aus", cycleIndex: 1.5 }) },
    { label: "over 512 bytes", body: JSON.stringify({ predictionId: Q1, choice: "team_aus", cycleIndex: 1, pad: "é".repeat(250) }) },
  ])("a message $label is ignored", async ({ body }) => {
    const world = await room({ c1: "Ada" });
    world.goTo(3_000);
    await world.event("pick", "c1", { body });
    expect(world.sent).toEqual([]);
    expect(logged()).toEqual([{ route: "pick", reason: "malformed" }]);
  });

  test("an unknown or expired connection is ignored, for a pick and for a sync", async () => {
    const world = await room({ c1: "Ada" });
    await world.pick("nobody");
    await world.sync("nobody");
    world.now += 7_800_000;
    await world.pick("c1");
    await world.sync("c1");
    expect(world.sent).toEqual([]);
    expect(logged().map((line) => line.reason)).toEqual(Array(4).fill("unknown-connection"));
  });

  test("without an anchor, a spectator is refused and a player gets no answer", async () => {
    const world = createWorld({ anchor: null });
    await world.connect("c1");
    await world.connect("c2");
    Object.assign(world.tables.Connections.get("c1"), { name: { S: "Ada" }, playerId: { S: "f".repeat(32) } });
    await world.pick("c2");
    expect(world.sent).toEqual([{ to: "c2", message: rejected("not_joined") }]);
    world.clear();
    await world.pick("c1");
    await world.sync("c2");
    expect(world.sent).toEqual([]);
    expect(world.tables.Picks.size).toBe(0);
    expect(logged().slice(1)).toEqual([
      { route: "pick", reason: "anchor-missing" }, { route: "sync", reason: "anchor-missing" },
    ]);
  });
});

describe("pick: what is kept and sent", () => {
  test("stores the choice, and nothing that can be derived", async () => {
    const world = await room({ c1: "Ada" });
    world.goTo(3_000);
    await world.pick("c1", { name: "Someone" });
    const { playerId } = world.tables.Names.get("ada");
    expect([...world.tables.Picks.values()]).toEqual([{
      cycleIndex: { N: "1" }, playerId, name: { S: "Ada" }, [Q1]: { S: "team_aus" }, writes: { N: "1" },
      expiresAt: { N: String(START / 1000 - 12 + 3_600) },
    }]);
  });

  test("keeps the second choice, and announces only the first pick of each prediction", async () => {
    const world = await room({ c1: "Ada", c2: null });
    world.goTo(3_000);
    await world.pick("c1", { choice: "team_fra" });
    await world.pick("c1", { choice: "team_aus" });
    expect(storedItem(world)[Q1]).toEqual({ S: "team_aus" });
    expect(world.received("c1")).toEqual([accepted(Q1, "team_fra"), picked("Ada", Q1), accepted(Q1, "team_aus")]);
    expect(world.received("c2")).toEqual([picked("Ada", Q1)]);
    world.goTo(24_000);
    await world.pick("c1", { predictionId: H1, choice: "player_mills" });
    expect(world.received("c2")).toEqual([picked("Ada", Q1), picked("Ada", H1)]);
  });

  test("a choice stays between its author and the server until the lock", async () => {
    const world = await room({ c1: "Ada", c2: "Bob", c3: null });
    for (const { predictionId, open, lock, right, wrong } of WINDOWS) {
      world.clear();
      for (const ms of [open, lock - 1]) {
        world.goTo(ms);
        await world.pick("c1", { predictionId, choice: ms === open ? wrong : right });
        for (const id of ["c1", "c2", "c3"]) await world.sync(id);
      }
      await world.pick("c1", { predictionId, choice: "x" });
      const toOthers = world.sent.filter(({ to, message }) =>
        to !== "c1" || !["pick_ok", "joined", "pick_rejected"].includes(message.type));
      expect(toOthers.filter(({ message }) => message.type === "standings")).toHaveLength(6);
      for (const { message } of toOthers) {
        expect(message.picks?.Ada?.[predictionId]).toBeUndefined();
        // Earlier predictions are public. Nothing else of the message may hold the choice.
        const others = JSON.stringify({ ...message, picks: undefined });
        for (const choice of [right, wrong]) expect(others).not.toContain(choice);
      }
      world.goTo(lock);
      for (const id of ["c1", "c2", "c3"]) expect((await standings(world, id)).picks.Ada[predictionId]).toBe(right);
    }
  });

  test("a sender found dead leaves the roster, sent once", async () => {
    const world = await room({ c1: "Ada", c2: "Bob" });
    world.goTo(3_000);
    world.dead.add("c1");
    await world.pick("c1");
    expect(world.received("c2")).toEqual([picked("Ada", Q1), { type: "roster", players: ["Bob"], count: 1 }]);
    expect(storedItem(world)[Q1]).toEqual({ S: "team_aus" });
  });

  test("a sender found dead by a change of choice leaves the roster too", async () => {
    const world = await room({ c1: "Ada", c2: "Bob" });
    world.goTo(3_000);
    await world.pick("c1");
    world.clear();
    world.dead.add("c1");
    await world.pick("c1", { choice: "team_fra" });
    expect(world.received("c2")).toEqual([{ type: "roster", players: ["Bob"], count: 1 }]);
  });

  test("an expired connection receives nothing", async () => {
    const world = await room({ c1: null });
    world.now += 1_000;
    await world.connect("c2");
    await world.legacyJoin("c2", "Bob");
    world.clear();
    // 2 h 10 after the first connection, in loop 63.
    world.now += 7_799_000;
    const cycleIndex = 63;
    world.goTo(81_000, cycleIndex);
    await world.pick("c2", { predictionId: BRONZE, cycleIndex });
    expect(world.sent.map(({ to, message }) => [to, message.type])).toEqual([["c2", "pick_ok"], ["c2", "picked"]]);
  });
});

describe("sync: the standings", () => {
  const ADA = { [Q1]: "team_aus", [H1]: "player_ingles", [BRONZE]: "team_fra" };
  const BOB = { [Q1]: "team_fra" };

  async function playLoop(world, loop) {
    for (const { predictionId, open } of WINDOWS) {
      world.goTo(open, loop);
      await world.pick("c1", { predictionId, choice: ADA[predictionId], cycleIndex: loop });
      if (BOB[predictionId]) await world.pick("c2", { predictionId, choice: BOB[predictionId], cycleIndex: loop });
    }
  }

  test.each([
    { loop: 1, seq: 15, expected: ["1 Ada 0", "1 Bob 0", "1 Chalk 0", "1 Flip 0", "1 Rebel 0"] },
    { loop: 1, seq: 16, expected: ["1 Ada 10", "1 Rebel 10", "3 Bob 0", "3 Chalk 0", "3 Flip 0"] },
    { loop: 1, seq: 73, expected: ["1 Ada 30", "2 Rebel 20", "3 Bob 0", "3 Chalk 0", "3 Flip 0"] },
    { loop: 2, seq: 73, expected: ["1 Ada 30", "2 Chalk 10", "2 Flip 10", "2 Rebel 10", "5 Bob 0"] },
  ])("are those of the engine in loop $loop at sequence $seq", async ({ loop, seq, expected }) => {
    const world = await room({ c1: "Ada", c2: "Bob" });
    for (let i = 1; i <= loop; i++) await playLoop(world, i);
    world.goTo((seq - 1) * 1_500, loop);
    await world.connect("late");
    const message = await standings(world, "late");
    expect(message).toMatchObject({ type: "standings", cycleIndex: loop, seq });
    expect(Object.keys(message)).toEqual(["type", "cycleIndex", "seq", "rows", "picks", "picked"]);
    expect(table(message)).toEqual(expected);
    expect(JSON.stringify(message.rows)).toBe(JSON.stringify(computeStandings({
      cycleIndex: loop, seq, events: SEED_EVENTS, predictions: PREDICTIONS, humanPicks: { Ada: ADA, Bob: BOB },
    })));
    // A player who was there from the start gets the same answer, and nobody else gets any.
    world.clear();
    expect(await standings(world, "c1")).toEqual(message);
    expect(world.sent).toHaveLength(1);
  });

  test("reveal a prediction when it locks, and tell who answered the open one", async () => {
    const world = await room({ c1: "Bob", c2: "ada", c3: "Zoe", c4: "Idle", c5: null });
    world.goTo(2_999);
    const { seq, picks, picked: none } = await standings(world, "c5");
    expect({ seq, picks, none }).toEqual({ seq: 2, picks: {}, none: null });
    world.goTo(3_000);
    expect((await standings(world, "c5")).picked).toEqual({ predictionId: Q1, names: [] });
    for (const id of ["c2", "c3", "c1"]) await world.pick(id);
    expect(await standings(world, "c5")).toMatchObject({ picked: { predictionId: Q1, names: ["Bob", "Zoe", "ada"] } });
    expect((await standings(world, "c1")).picks).toEqual({});
    world.goTo(15_000);
    const all = { Bob: { [Q1]: "team_aus" }, Zoe: { [Q1]: "team_aus" }, ada: { [Q1]: "team_aus" } };
    expect(await standings(world, "c5")).toMatchObject({ picks: all, picked: null });
    expect((await standings(world, "c5")).picks).toEqual(all); // not "Idle"
    world.goTo(24_000);
    await world.pick("c1", { predictionId: H1, choice: "player_mills" });
    expect(await standings(world, "c5")).toMatchObject({ picks: all, picked: { predictionId: H1, names: ["Bob"] } });
    expect((await standings(world, "c5")).picks).toEqual(all);
  });

  test("forget the previous loop, in the rows, in the picks and in `joined`", async () => {
    const world = await room({ c1: null, c2: null });
    await world.join("c1", "Ada", TOKEN);
    world.goTo(3_000);
    await world.pick("c1");
    await world.disconnect("c1");
    world.goTo(22_500, 2);
    const message = await standings(world, "c2");
    expect(message.rows.map((row) => row.name)).not.toContain("Ada");
    expect(message.picks).toEqual({});
    await world.join("c2", "Ada", TOKEN);
    expect(world.received("c2").find((m) => m.type === "joined"))
      .toEqual({ type: "joined", name: "Ada", cycleIndex: 2, seq: 16, picks: {} });
  });

  test("keep the points of a player who left", async () => {
    const world = await room({ c1: "Ada", c2: null });
    world.goTo(3_000);
    await world.pick("c1");
    await world.disconnect("c1");
    world.goTo(22_500);
    const message = await standings(world, "c2");
    expect(table(message)[0]).toBe("1 Ada 10");
    expect(message.picks).toEqual({ Ada: { [Q1]: "team_aus" } });
  });

  test("give a single row to a player who came back with another case, under the new name", async () => {
    const world = await room({ c1: null, c2: null });
    await world.join("c1", "Ada", TOKEN);
    world.goTo(3_000);
    await world.pick("c1");
    await world.disconnect("c1");
    await world.join("c2", "ADA", TOKEN);
    expect((await standings(world, "c2")).picked.names).toEqual(["ADA"]);
    world.goTo(22_500);
    const message = await standings(world, "c2");
    expect(message.rows.filter((row) => !row.isBot)).toEqual([{ rank: 1, id: "ADA", name: "ADA", isBot: false, points: 10 }]);
    expect(message.picks).toEqual({ ADA: { [Q1]: "team_aus" } });
  });

  test("include the sender even when the list of connections is late", async () => {
    const world = await room({ c1: "Ada" });
    const connection = world.tables.Connections.get("c1");
    world.before = (operation) => { if (operation === "Scan") world.tables.Connections.delete("c1"); };
    world.after = (operation) => { if (operation === "Scan") world.tables.Connections.set("c1", connection); };
    expect((await standings(world, "c1")).rows.map((row) => row.name)).toContain("Ada");
  });

  test("count « constructor » and a nickname made of digits like any other", async () => {
    const world = await room({ c1: "constructor", c2: "2024", c3: "Idle" });
    world.goTo(3_000);
    await world.pick("c1");
    await world.pick("c2");
    expect((await standings(world, "c3")).picked.names).toEqual(["2024", "constructor"]);
    world.goTo(22_500);
    const message = await standings(world, "c3");
    expect(table(message)).toEqual(["1 2024 10", "1 Rebel 10", "1 constructor 10", "4 Chalk 0", "4 Flip 0", "4 Idle 0"]);
    expect(JSON.stringify(message.picks)).toBe(`{"2024":{"${Q1}":"team_aus"},"constructor":{"${Q1}":"team_aus"}}`);
  });

  describe("beyond 100 humans", () => {
    /** 104 players with 10 points who left, P001 to P104, and the connected players, at 0 point. */
    async function crowd(players) {
      const world = await room(players);
      for (let i = 1; i <= 104; i++) {
        const playerId = `x${i}`, name = `P${String(i).padStart(3, "0")}`;
        world.tables.Picks.set(`1 ${playerId}`, {
          cycleIndex: { N: "1" }, playerId: { S: playerId }, name: { S: name }, [Q1]: { S: "team_aus" }, writes: { N: "1" },
        });
      }
      world.goTo(22_500);
      return world;
    }
    const humansOf = (message) => message.rows.filter((row) => !row.isBot).map((row) => row.name);
    const first100 = Array.from({ length: 100 }, (_, i) => `P${String(i + 1).padStart(3, "0")}`);

    test("keep the first 100, every bot, and the sender with their real rank", async () => {
      const world = await crowd({ c1: "Zed", c2: null, c3: "Abe" });
      const message = await standings(world, "c1");
      expect(humansOf(message)).toEqual([...first100, "Zed"]);
      expect(message.rows.filter((row) => row.isBot).map((row) => row.name)).toEqual(["Rebel", "Chalk", "Flip"]);
      expect(message.rows.at(-1)).toEqual({ rank: 106, id: "Zed", name: "Zed", isBot: false, points: 0 });
      expect(Object.keys(message.picks)).toEqual(first100); // only the humans of the rows
      expect(humansOf(await standings(world, "c2"))).toEqual(first100);
    });

    test("do not repeat a sender who is among them", async () => {
      const world = await crowd({ c1: "Ada" });
      world.goTo(3_000);
      await world.pick("c1");
      world.goTo(22_500);
      expect(humansOf(await standings(world, "c1"))).toEqual(["Ada", ...first100.slice(0, 99)]);
    });
  });
});

describe("joined: the picks", () => {
  test("come back with the token, the open prediction included, and only to their player", async () => {
    const world = await room({ c1: null, c2: null, c3: null });
    await world.join("c1", "Ada", TOKEN);
    world.goTo(3_000);
    await world.pick("c1", { choice: "team_fra" });
    world.goTo(24_000);
    await world.pick("c1", { predictionId: H1, choice: "player_mills" });
    const picks = { [Q1]: "team_fra", [H1]: "player_mills" };

    await world.join("c1", "Ada", TOKEN); // a second join
    expect(last(world, "c1")).toEqual({ type: "joined", name: "Ada", cycleIndex: 1, seq: 17, picks });
    await world.disconnect("c1");
    await world.join("c2", "Ada", TOKEN);
    expect(world.received("c2").find((m) => m.type === "joined").picks).toEqual(picks);
    await world.join("c3", "Bob", OTHER_TOKEN);
    expect(world.received("c3").find((m) => m.type === "joined").picks).toEqual({});
  });

  test("come back to simultaneous joins of the same connection", async () => {
    for (const join of ["join", "legacyJoin"]) {
      const world = await room({ c1: null });
      const playerId = "73be186472f0868207faffe2f4fcbe6d"; // of Ada, with TOKEN
      world.tables.Picks.set(`1 ${playerId}`, { cycleIndex: { N: "1" }, playerId: { S: playerId }, name: { S: "Ada" }, [Q1]: { S: "team_fra" } });
      await Promise.all([world[join]("c1", "Ada", TOKEN), world[join]("c1", "Ada", TOKEN)]);
      const expected = join === "join" ? { [Q1]: "team_fra" } : {}; // without a token, the player is a new one
      expect(world.received("c1").filter((m) => m.type === "joined").map((m) => m.picks)).toEqual([expected, expected]);
    }
  });
});
