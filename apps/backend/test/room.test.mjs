import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ORIGIN, START, allMessages, createWorld, secrets } from "./world.mjs";

const TOKEN = "0b9f6a52-3c1d-4e8a-9f27-5d6c7b8a9e01";
const OTHER_TOKEN = "7d1e2f30-4a5b-4c6d-8e9f-a0b1c2d3e4f5";
const FIVE_MINUTES = 300_000;
const LEASE = 7_800_000; // 2 h 10

const roster = (...players) => ({ type: "roster", players, count: players.length });
const joined = (name) => ({ type: "joined", name, cycleIndex: 1, seq: 11, picks: {} }); // 15 s after the anchor

// ----- Logs and messages: checked after every test -----

let logs;
beforeEach(() => {
  logs = [];
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, method).mockImplementation((...args) => { logs.push(args.map(String).join(" ")); });
  }
});

const REASONS = [
  "origin", "full", "malformed", "length", "charset", "reserved", "unknown-connection", "already-joined", "taken",
  "closed-during-join", "replaced", "not-joined", "anchor-missing", "send-failed", "failed",
];

afterEach(() => {
  vi.restoreAllMocks();
  for (const line of logs) {
    const { route, reason, error, ...others } = JSON.parse(line);
    expect(others).toEqual({});
    expect(["$connect", "$disconnect", "join", "pick"]).toContain(route);
    expect(REASONS).toContain(reason);
    expect([undefined, "LimitExceededException", "TestError"]).toContain(error);
    for (const secret of [...secrets.tokens, ...secrets.playerIds]) expect(line).not.toContain(secret);
    for (const name of secrets.names) if (name.length > 2) expect(line.toLowerCase()).not.toContain(name.toLowerCase());
  }
  for (const message of allMessages) {
    expect(message).not.toContain("playerId");
    for (const secret of [...secrets.tokens, ...secrets.playerIds]) expect(message).not.toContain(secret);
  }
});

const logged = () => logs.map((line) => JSON.parse(line));

async function room(...ids) {
  const world = createWorld();
  for (const id of ids) await world.connect(id);
  return world;
}

const lease = (world, name) => {
  const item = world.tables.Names.get(name);
  return item && { connectionId: item.connectionId?.S, heldUntil: Number(item.heldUntil?.N) };
};
const nameOf = (world, id) => world.tables.Connections.get(id)?.name?.S;

describe("$connect", () => {
  test.each([
    { label: "no headers", headers: undefined },
    { label: "no origin", headers: { Host: "x" } },
    { label: "an unknown origin", headers: { Origin: "https://example.com" } },
    { label: "an origin that only starts like an allowed one", headers: { Origin: `${ORIGIN}.example.com` } },
  ])("refuses $label, and writes nothing", async ({ headers }) => {
    const world = createWorld();
    expect(await world.event("$connect", "c1", { headers })).toEqual({ statusCode: 403 });
    expect(world.tables.Connections.size).toBe(0);
    expect(logged()).toEqual([{ route: "$connect", reason: "origin" }]);
  });

  test.each(["Origin", "origin", "ORIGIN"])("accepts an allowed origin in the header %s", async (header) => {
    const world = createWorld();
    expect(await world.connect("c1", { [header]: ORIGIN })).toEqual({ statusCode: 200 });
    expect(world.tables.Connections.get("c1")).toEqual({
      connectionId: { S: "c1" }, joinedAt: { N: "1800000000000" }, expiresAt: { N: "1800007800" },
    });
  });

  test("refuses the 51st connection, and writes nothing", async () => {
    const world = createWorld();
    for (let i = 1; i <= 50; i++) expect(await world.connect(`c${i}`)).toEqual({ statusCode: 200 });
    expect(await world.connect("c51")).toEqual({ statusCode: 503 });
    expect(world.tables.Connections.size).toBe(50);
    expect(logged()).toEqual([{ route: "$connect", reason: "full" }]);
  });

  test("refuses the first connection when the maximum is 0", async () => {
    expect(await createWorld({ maxConnections: 0 }).connect("c1")).toEqual({ statusCode: 503 });
  });

  test("checks the origin before the room", async () => {
    expect(await createWorld({ maxConnections: 0 }).connect("c1", {})).toEqual({ statusCode: 403 });
  });

  test("does not count an expired connection", async () => {
    const world = createWorld({ maxConnections: 1 });
    await world.connect("c1");
    world.now = START + LEASE - 1;
    expect(await world.connect("c2")).toEqual({ statusCode: 503 });
    world.now = START + LEASE;
    expect(await world.connect("c2")).toEqual({ statusCode: 200 });
  });

  test("does not count a connection without expiry created more than 2 h 10 ago", async () => {
    const world = createWorld({ maxConnections: 1 });
    world.tables.Connections.set("old", { connectionId: { S: "old" }, joinedAt: { N: String(START - LEASE) } });
    expect(await world.connect("c1")).toEqual({ statusCode: 503 });
    world.now = START + 1;
    expect(await world.connect("c1")).toEqual({ statusCode: 200 });
  });
});

describe("join: the message", () => {
  test.each([
    { label: "unreadable JSON", body: "{" },
    { label: "no body", body: undefined },
    { label: "null", body: "null" },
    { label: "no name", body: JSON.stringify({ action: "join" }) },
    { label: "a name that is not a text", body: JSON.stringify({ action: "join", name: 12 }) },
    { label: "another version", body: JSON.stringify({ action: "join", v: 1, name: "Ada", token: TOKEN }) },
    { label: "a version that is a text", body: JSON.stringify({ action: "join", v: "2", name: "Ada", token: TOKEN }) },
    { label: "v 2 without a token", body: JSON.stringify({ action: "join", v: 2, name: "Ada" }) },
    { label: "v 2 with a token that is not a UUID", body: JSON.stringify({ action: "join", v: 2, name: "Ada", token: `${TOKEN}0` }) },
  ])("is ignored with $label", async ({ body }) => {
    const world = await room("c1");
    await world.event("join", "c1", { body });
    expect(world.sent).toEqual([]);
    expect(world.tables.Names.size).toBe(0);
    expect(logged()).toEqual([{ route: "join", reason: "malformed" }]);
  });

  test("is accepted at 512 bytes and ignored at 513, accents counting for two", async () => {
    // Each "é" of the padding is one character and two bytes.
    const body = (bytes) => {
      const empty = JSON.stringify({ action: "join", name: "Chloé", pad: "" });
      const missing = bytes - Buffer.byteLength(empty);
      return JSON.stringify({ action: "join", name: "Chloé", pad: "é".repeat(Math.floor(missing / 2)) + "a".repeat(missing % 2) });
    };
    expect([Buffer.byteLength(body(512)), Buffer.byteLength(body(513))]).toEqual([512, 513]);
    expect(body(513).length).toBeLessThan(512);

    const world = await room("c1");
    await world.event("join", "c1", { body: body(513) });
    expect(world.sent).toEqual([]);
    await world.event("join", "c1", { body: body(512) });
    expect(world.received("c1")).toEqual([joined("Chloé"), roster("Chloé")]);
  });

  test.each([
    { reason: "length", name: "a" },
    { reason: "charset", name: "a_b" },
    { reason: "reserved", name: "Chalk" },
    { reason: "reserved", name: "Ｃｈａｌｋ" },
  ])("is refused for the $reason of $name", async ({ reason, name }) => {
    const world = await room("c1");
    await world.join("c1", name, TOKEN);
    expect(world.sent).toEqual([{ to: "c1", message: { type: "name_invalid", reason } }]);
    world.clear();
    await world.legacyJoin("c1", name);
    expect(world.sent).toEqual([{ to: "c1", message: { type: "name_taken", name } }]);
    expect(world.tables.Names.size).toBe(0);
  });

  test("accepts « constructor »", async () => {
    const world = await room("c1");
    await world.join("c1", "constructor", TOKEN);
    expect(world.received("c1")).toEqual([joined("constructor"), roster("constructor")]);
  });

  test("is ignored from an unknown or expired connection", async () => {
    const world = await room("c1");
    await world.join("nobody", "Ada", TOKEN);
    world.now = START + LEASE;
    await world.join("c1", "Ada", TOKEN);
    expect(world.sent).toEqual([]);
    expect(world.tables.Names.size).toBe(0);
    expect(logged()).toEqual([
      { route: "join", reason: "unknown-connection" }, { route: "join", reason: "unknown-connection" },
    ]);
  });
});

describe("join: the identity", () => {
  test("answers the sender, then sends the roster to everyone, spectators included", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "  Ada ", TOKEN);
    expect(world.sent[0]).toEqual({ to: "c1", message: joined("Ada") });
    expect(world.received("c1")).toEqual([joined("Ada"), roster("Ada")]);
    expect(world.received("c2")).toEqual([roster("Ada")]);
  });

  test("stores the identity derived from the token, never the token", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ada", TOKEN);
    await world.join("c2", "Bob", TOKEN);
    // printf '<token>\nada' | shasum -a 256 | cut -c1-32
    expect(world.tables.Connections.get("c1")).toEqual({
      connectionId: { S: "c1" }, joinedAt: { N: "1800000000000" }, expiresAt: { N: "1800007800" },
      name: { S: "Ada" }, playerId: { S: "73be186472f0868207faffe2f4fcbe6d" },
    });
    expect(world.tables.Names.get("ada")).toEqual({
      name: { S: "ada" }, display: { S: "Ada" }, playerId: { S: "73be186472f0868207faffe2f4fcbe6d" },
      connectionId: { S: "c1" }, heldUntil: { N: "1800007800000" }, expiresAt: { N: "1800007800" },
    });
    // The same token under another name is another player.
    expect(world.tables.Names.get("bob").playerId).toEqual({ S: "396d6c35a678e1d45c04bc6a461b38ac" });
    expect(JSON.stringify([...world.tables.Connections, ...world.tables.Names])).not.toContain(TOKEN);
  });

  test("resumes the same name with the same token, not with another one", async () => {
    const world = await room("c1", "c2", "c3");
    await world.join("c1", "Ada", TOKEN);
    await world.disconnect("c1");
    world.clear();
    await world.join("c2", "ADA", OTHER_TOKEN);
    expect(world.sent).toEqual([{ to: "c2", message: { type: "name_taken", name: "ADA" } }]);
    world.clear();
    await world.join("c3", "ada", TOKEN);
    expect(world.received("c3")).toEqual([joined("ada"), roster("ada")]);
    expect(lease(world, "ada")).toEqual({ connectionId: "c3", heldUntil: START + LEASE });
  });

  test("treats full-width letters as the same name", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ｃｏｂｒａ", TOKEN);
    await world.join("c2", "cobra", OTHER_TOKEN);
    expect(world.received("c2").at(-1)).toEqual({ type: "name_taken", name: "cobra" });
  });

  test("lets a single one of two simultaneous joins take a name", async () => {
    const world = await room("c1", "c2");
    await Promise.all([world.join("c1", "Ada", TOKEN), world.join("c2", "ada", OTHER_TOKEN)]);
    const answers = world.sent.map((s) => s.message.type).filter((type) => type !== "roster").sort();
    expect(answers).toEqual(["joined", "name_taken"]);
    expect([nameOf(world, "c1"), nameOf(world, "c2")].filter(Boolean)).toHaveLength(1);
  });

  test("gives the position of the match at the time of the server", async () => {
    const world = await room("c1");
    world.now = START - 15_000 + 124_500 + 3_000; // the third event of loop 2
    await world.join("c1", "Ada", TOKEN);
    expect(world.received("c1")[0]).toEqual({ type: "joined", name: "Ada", cycleIndex: 2, seq: 3, picks: {} });
  });
});

describe("join: the lease", () => {
  test("holds the name 5 minutes after a disconnection, to the millisecond", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ada", TOKEN);
    world.now = START + 1_000;
    await world.disconnect("c1");
    expect(world.tables.Names.get("ada")).toMatchObject({ heldUntil: { N: "1800000301000" }, expiresAt: { N: "1800000301" } });

    world.now = START + 1_000 + FIVE_MINUTES - 1;
    await world.join("c2", "Ada", OTHER_TOKEN);
    expect(world.received("c2").at(-1)).toEqual({ type: "name_taken", name: "Ada" });

    world.now = START + 1_000 + FIVE_MINUTES + 1;
    await world.join("c2", "Ada", OTHER_TOKEN);
    expect(world.received("c2").at(-1)).toEqual(roster("Ada"));
    expect(lease(world, "ada").connectionId).toBe("c2");
  });

  test("is free without an end: a name stored before leases existed", async () => {
    const world = await room("c1");
    world.tables.Names.set("ada", { name: { S: "ada" }, connectionId: { S: "old" } });
    await world.join("c1", "Ada", TOKEN);
    expect(world.received("c1")).toEqual([joined("Ada"), roster("Ada")]);
  });

  test("does not move when an older connection of the same player closes", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ada", TOKEN);
    world.before = (operation, { TableName }) => { // c1 keeps its name: its closing is already on its way
      if (operation === "UpdateItem" && TableName === "Names") {
        world.before = undefined;
        world.tables.Names.set("ada", { ...world.tables.Names.get("ada"), connectionId: { S: "c2" } });
      }
    };
    await world.disconnect("c1");
    expect(lease(world, "ada")).toEqual({ connectionId: "c2", heldUntil: START + LEASE });
  });
});

describe("join: two tabs", () => {
  test("the older connection is told, leaves the roster, and its picks are ignored", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ada", TOKEN);
    world.clear();
    await world.join("c2", "Ada", TOKEN);
    expect(world.received("c1")).toEqual([{ type: "replaced" }, roster("Ada")]);
    expect(world.received("c2")).toEqual([joined("Ada"), roster("Ada")]);
    expect(world.tables.Connections.get("c1")).toEqual({
      connectionId: { S: "c1" }, joinedAt: { N: "1800000000000" }, expiresAt: { N: "1800007800" },
    });

    world.clear();
    await world.pick("c1");
    expect(world.sent).toEqual([]);
    await world.disconnect("c1");
    expect(world.sent).toEqual([]);
    expect(lease(world, "ada")).toEqual({ connectionId: "c2", heldUntil: START + LEASE });
  });

  test("nothing is sent to an older connection that no longer exists", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ada", TOKEN);
    await world.disconnect("c1");
    world.clear();
    await world.join("c2", "Ada", TOKEN);
    expect(world.received("c1")).toEqual([]);
    expect(world.tables.Connections.has("c1")).toBe(false);
  });
});

describe("join: two tabs at the same moment", () => {
  const naming = (operation, { TableName }) => operation === "UpdateItem" && TableName === "Connections";
  const confirming = (operation, { TableName, UpdateExpression }) =>
    operation === "UpdateItem" && TableName === "Names" && UpdateExpression === "SET connectionId = :connectionId";

  /** Runs `action` once, during the next request that matches. */
  const interrupt = (world, when, isRequest, action) => {
    world[when] = async (...request) => {
      if (!isRequest(...request)) return;
      world[when] = undefined;
      await action();
    };
  };

  test.each([
    { moment: "before the first one has its name", when: "before", request: naming, first: ["replaced"] },
    { moment: "after the first one has its name", when: "after", request: naming, first: ["replaced"] },
    { moment: "after the first one confirmed its lease", when: "after", request: confirming, first: ["replaced", "joined"] },
  ])("the second one keeps the name when it joins just $moment", async ({ when, request, first }) => {
    const world = await room("c1", "c2");
    let interrupted = false;
    interrupt(world, when, request, async () => { interrupted = true; await world.join("c2", "Ada", TOKEN); });
    await world.join("c1", "Ada", TOKEN);

    expect(interrupted).toBe(true);
    expect([nameOf(world, "c1"), nameOf(world, "c2")]).toEqual([undefined, "Ada"]);
    expect(world.tables.Connections.get("c1").playerId).toBeUndefined();
    expect(world.received("c1").map((m) => m.type).filter((type) => type !== "roster")).toEqual(first);
    expect(world.received("c2").filter((m) => m.type !== "roster")).toEqual([joined("Ada")]);
    // The roster comes last: it is sent again after the first one has lost its name.
    for (const id of ["c1", "c2"]) expect(world.received(id).at(-1)).toEqual(roster("Ada"));
    expect(lease(world, "ada")).toEqual({ connectionId: "c2", heldUntil: START + LEASE });
  });

  test("a third, older tab also leaves the roster", async () => {
    const world = await room("c0", "c1", "c2");
    await world.join("c0", "Ada", TOKEN);
    interrupt(world, "after", naming, () => world.join("c2", "Ada", TOKEN));
    await world.join("c1", "Ada", TOKEN);
    expect(["c0", "c1", "c2"].map((id) => nameOf(world, id))).toEqual([undefined, undefined, "Ada"]);
    for (const id of ["c0", "c1"]) expect(world.received(id).filter((m) => m.type === "replaced")).toHaveLength(1);
    expect(world.received("c2").at(-1)).toEqual(roster("Ada"));
  });

  test("a connection closed just before it confirms keeps its 5 minutes, not more", async () => {
    const world = await room("c1");
    interrupt(world, "after", naming, () => world.disconnect("c1"));
    world.dead.add("c1");
    await world.join("c1", "Ada", TOKEN);
    expect(world.tables.Connections.size).toBe(0);
    expect(lease(world, "ada")).toEqual({ connectionId: "c1", heldUntil: START + FIVE_MINUTES });
  });
});

describe("join: twice on a connection", () => {
  test("the same name is answered again, without a broadcast", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ada", TOKEN);
    world.clear();
    await world.join("c1", "ADA", TOKEN);
    expect(world.sent).toEqual([{ to: "c1", message: joined("Ada") }]);
  });

  test("another name is ignored", async () => {
    const world = await room("c1");
    await world.join("c1", "Ada", TOKEN);
    world.clear();
    await world.join("c1", "Bob", TOKEN);
    expect(world.sent).toEqual([]);
    expect(nameOf(world, "c1")).toBe("Ada");
    expect(world.tables.Names.has("bob")).toBe(false);
  });

  test.each([
    { label: "with a token", join: "join" },
    { label: "without a token", join: "legacyJoin" },
  ])("simultaneously, the same name $label is joined once and keeps its lease", async ({ join }) => {
    const world = await room("c1", "c2");
    await Promise.all([world[join]("c1", "Ada", TOKEN), world[join]("c1", "Ada", TOKEN)]);
    expect(world.received("c1").filter((m) => m.type === "joined")).toEqual([joined("Ada"), joined("Ada")]);
    expect(world.received("c1").filter((m) => m.type === "name_taken")).toEqual([]);
    expect(world.received("c2")).toEqual([roster("Ada")]);
    expect(lease(world, "ada")).toEqual({ connectionId: "c1", heldUntil: START + LEASE });
  });

  test("simultaneously, another name is ignored and only its own lease is shortened", async () => {
    const world = await room("c1");
    await Promise.all([world.join("c1", "Ada", TOKEN), world.join("c1", "Bob", TOKEN)]);
    const kept = nameOf(world, "c1");
    const ignored = kept === "Ada" ? "bob" : "ada";
    expect(world.received("c1")).toEqual([joined(kept), roster(kept)]);
    expect(lease(world, kept.toLowerCase()).heldUntil).toBe(START + LEASE);
    expect(lease(world, ignored).heldUntil).toBe(START + FIVE_MINUTES);
  });
});

test("a connection closed during its join is not created again, and its lease falls to 5 minutes", async () => {
  const world = await room("c1", "c2");
  world.before = async (operation, { TableName }) => {
    if (operation !== "UpdateItem" || TableName !== "Connections") return;
    world.before = undefined;
    await world.disconnect("c1");
  };
  await world.join("c1", "Ada", TOKEN);
  expect(world.sent).toEqual([]);
  expect([...world.tables.Connections.keys()]).toEqual(["c2"]);
  expect(lease(world, "ada")).toEqual({ connectionId: "c1", heldUntil: START + FIVE_MINUTES });
});

describe("the anchor", () => {
  test("is needed to join: without it, no answer and no reservation", async () => {
    const world = createWorld({ anchor: null });
    await world.connect("c1");
    await world.join("c1", "Ada", TOKEN);
    expect(world.sent).toEqual([]);
    expect(world.tables.Names.size).toBe(0);
    expect(logged()).toEqual([{ route: "join", reason: "anchor-missing" }]);

    world.tables.State.set("match#test", {
      pk: { S: "match#test" }, baseStartedAt: { N: "1799999985000" }, lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" },
    });
    await world.join("c1", "Ada", TOKEN);
    expect(world.received("c1")).toEqual([joined("Ada"), roster("Ada")]);
  });

  test("is read once", async () => {
    const world = await room("c1", "c2");
    let reads = 0;
    world.before = (operation, { TableName }) => { if (TableName === "State") reads++; };
    await world.join("c1", "Ada", TOKEN);
    await world.join("c2", "Bob", OTHER_TOKEN);
    expect(reads).toBe(1);
  });
});

describe("departures", () => {
  test("a player leaves the roster, once", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ada", TOKEN);
    world.clear();
    await world.disconnect("c1");
    expect(world.sent).toEqual([{ to: "c2", message: roster() }]);
    const after = lease(world, "ada");
    world.clear();
    world.now = START + 60_000;
    await world.disconnect("c1");
    expect(world.sent).toEqual([]);
    expect(lease(world, "ada")).toEqual(after);
  });

  test("a spectator leaves without a broadcast", async () => {
    const world = await room("c1", "c2");
    await world.disconnect("c1");
    expect(world.sent).toEqual([]);
    expect(world.tables.Connections.has("c1")).toBe(false);
  });

  test("a dead player found by a broadcast is removed, and the roster is sent once more", async () => {
    const world = await room("c1", "c2", "c3");
    await world.join("c1", "Ada", TOKEN);
    await world.join("c2", "Bob", OTHER_TOKEN);
    world.clear();
    world.dead.add("c1");
    world.now = START + 1_000;
    await world.pick("c2");
    const pick = { type: "pick", name: "Bob", predictionId: "p1", choice: "a", cycleIndex: 3 };
    expect(world.received("c2")).toEqual([pick, roster("Bob")]);
    expect(world.received("c3")).toEqual([pick, roster("Bob")]);
    expect(world.tables.Connections.has("c1")).toBe(false);
    expect(lease(world, "ada")).toEqual({ connectionId: "c1", heldUntil: START + 1_000 + FIVE_MINUTES });
  });

  test("a dead spectator is removed without another roster", async () => {
    const world = await room("c1", "c2");
    world.dead.add("c2");
    await world.join("c1", "Ada", TOKEN);
    expect(world.received("c1")).toEqual([joined("Ada"), roster("Ada")]);
    expect(world.tables.Connections.has("c2")).toBe(false);
  });

  test("the roster is never sent again in cascade", async () => {
    const world = await room("c1", "c2", "c3", "c4");
    await world.join("c1", "Ada", TOKEN);
    await world.join("c2", "Bob", TOKEN);
    await world.join("c3", "Cleo", TOKEN);
    world.clear();
    world.dead.add("c1");
    let scans = 0;
    world.before = (operation) => { if (operation === "Scan" && ++scans === 2) world.dead.add("c2"); };
    await world.join("c4", "Dan", TOKEN); // the first roster finds c1 dead, the second one finds c2
    expect(world.received("c3")).toEqual([roster("Ada", "Bob", "Cleo", "Dan"), roster("Bob", "Cleo", "Dan")]);
    expect(world.tables.Connections.has("c2")).toBe(false);
  });

  test("another failure is logged, removes nobody, and does not stop the broadcast", async () => {
    const world = await room("c1", "c2");
    world.broken.add("c1");
    await world.join("c2", "Ada", TOKEN);
    expect(world.received("c2")).toEqual([joined("Ada"), roster("Ada")]);
    expect(world.tables.Connections.has("c1")).toBe(true);
    expect(logged()).toEqual([{ route: "join", reason: "send-failed", error: "LimitExceededException" }]);
  });

  test("a failing table answers 500, with only the name of the error in the log", async () => {
    const world = await room("c1");
    world.before = () => { throw Object.assign(new Error(`Ada ${TOKEN}`), { name: "TestError" }); };
    expect(await world.join("c1", "Ada", TOKEN)).toEqual({ statusCode: 500 });
    expect(logged()).toEqual([{ route: "join", reason: "failed", error: "TestError" }]);
  });
});

describe("pick", () => {
  test("is relayed to everyone with the name of the table, for a client without version or token", async () => {
    const world = await room("c1", "c2");
    await world.legacyJoin("c1", "Ada");
    expect(world.received("c1")).toEqual([joined("Ada"), roster("Ada")]);
    expect(world.tables.Names.get("ada").playerId.S).toMatch(/^[0-9a-f]{32}$/);
    world.clear();
    await world.pick("c1", { name: "Someone" });
    const pick = { type: "pick", name: "Ada", predictionId: "p1", choice: "a", cycleIndex: 3 };
    expect(world.sent).toEqual([{ to: "c1", message: pick }, { to: "c2", message: pick }]);
  });

  test("a token without a version is ignored: the identity is random", async () => {
    const world = await room("c1");
    await world.rawJoin("c1", { action: "join", name: "Ada", token: TOKEN });
    expect(world.tables.Names.get("ada").playerId.S).not.toBe("73be186472f0868207faffe2f4fcbe6d");
  });

  test("is ignored from a spectator, when malformed, or over 512 bytes", async () => {
    const world = await room("c1", "c2");
    await world.join("c1", "Ada", TOKEN);
    world.clear();
    logs.length = 0;
    await world.pick("c2");
    await world.pick("c1", { cycleIndex: "3" });
    await world.pick("c1", { pad: "é".repeat(250) });
    expect(world.sent).toEqual([]);
    expect(logged()).toEqual([
      { route: "pick", reason: "not-joined" }, { route: "pick", reason: "malformed" }, { route: "pick", reason: "malformed" },
    ]);
  });

  test("neither comes from an expired connection, nor reaches one", async () => {
    const world = await room("c1");
    await world.join("c1", "Ada", TOKEN);
    world.now = START + 1_000;
    await world.connect("c2");
    await world.join("c2", "Bob", TOKEN);
    world.clear();
    world.now = START + LEASE;
    await world.pick("c1");
    expect(world.sent).toEqual([]);
    await world.pick("c2");
    expect(world.sent.map((s) => s.to)).toEqual(["c2"]);
  });
});
