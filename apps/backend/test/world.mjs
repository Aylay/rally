// A room without AWS: tables in memory, connections that record what they receive, a clock set by
// the test. The real store runs on it, so its write conditions are those that decide.
import { CAMPAIGN, deriveClock } from "../../../packages/engine/src/index.ts";
import { createLease } from "../src/feed/lease.mjs";
import { createChannel } from "../src/ws/channel.mjs";
import { createRoom } from "../src/ws/room.mjs";
import { createStore, read } from "../src/ws/store.mjs";
import { createWatch } from "../src/ws/watch.mjs";

export const START = 1_800_000_000_000;
export const LOOP_MS = 124_500; // 73 sequences of 1,500 ms, then a pause of 15,000 ms
export const LOOP_1 = START - 15_000; // the anchor
export const ORIGIN = "https://rally.lucas-attali.me";
export const LEASE_PK = "feed#test";
export const ANCHOR = {
  pk: { S: "match#test" }, status: { S: "running" },
  baseStartedAt: { N: "1799999985000" }, lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" },
};

const KEYS = {
  Connections: ["connectionId"], Names: ["name"], Picks: ["cycleIndex", "playerId"], State: ["pk"], Stats: ["campaignId", "day"],
  Feed: ["cycleIndex", "id"],
};
const keyValue = (keys, item) => keys.map((key) => item[key].S ?? item[key].N).join(" ");

/** Interprets the few DynamoDB expressions of the store, and throws on anything else. */
export function createTables() {
  const tables = { Connections: new Map(), Names: new Map(), Picks: new Map(), State: new Map(), Stats: new Map(), Feed: new Map() };
  const clone = (item) => item && structuredClone(item);

  function meets(condition, item, input) {
    const field = (name) => (name.startsWith("#") ? input.ExpressionAttributeNames[name] : name);
    return condition.split(" OR ").some((any) => any.split(" AND ").every((term) => {
      const exists = /^attribute_(not_)?exists\((#?\w+)\)$/.exec(term);
      if (exists) return (item?.[field(exists[2])] !== undefined) === !exists[1];
      const comparison = /^(#?\w+) (=|<|<=) (:\w+)$/.exec(term);
      if (!comparison) throw new Error("unknown condition");
      const left = item?.[field(comparison[1])], right = input.ExpressionAttributeValues[comparison[3]];
      if (left === undefined) return false;
      if (comparison[2] === "=") return JSON.stringify(left) === JSON.stringify(right);
      return comparison[2] === "<" ? Number(left.N) < Number(right.N) : Number(left.N) <= Number(right.N);
    }));
  }

  function update(item, input) {
    const field = (name) => (name.startsWith("#") ? input.ExpressionAttributeNames[name] : name);
    // SET or REMOVE, then ADD, or one of the two alone.
    const [, verb, list, added, addedAlone] =
      /^(?:(SET|REMOVE) (.+?)(?: ADD (#?\w+ :\w+(?:, #?\w+ :\w+)*))?|ADD (#?\w+ :\w+(?:, #?\w+ :\w+)*))$/.exec(input.UpdateExpression);
    for (const part of (added ?? addedAlone)?.split(", ") ?? []) {
      const [name, step] = part.split(" ");
      item[field(name)] = { N: String(Number(item[field(name)]?.N ?? 0) + Number(input.ExpressionAttributeValues[step].N)) };
    }
    for (const part of list?.split(/, (?![^(]*\))/) ?? []) { // not the comma inside if_not_exists(…)
      const [name, value] = part.split(" = ");
      const first = /^if_not_exists\((#?\w+), (:\w+)\)$/.exec(value);
      if (first) item[field(name)] = item[field(first[1])] ?? input.ExpressionAttributeValues[first[2]];
      else if (value?.includes("(")) throw new Error("unknown function");
      else if (verb === "SET") item[field(name)] = input.ExpressionAttributeValues[value];
      else delete item[field(name)];
    }
  }

  const operations = {
    GetItem: (table, keys, id) => ({ Item: clone(table.get(id)) }),
    PutItem: (table, keys, id, input) => { table.set(keyValue(keys, input.Item), clone(input.Item)); return {}; },
    DeleteItem: (table, keys, id, input) => {
      const old = table.get(id);
      table.delete(id);
      return input.ReturnValues === "ALL_OLD" ? { Attributes: old } : {};
    },
    UpdateItem: (table, keys, id, input) => {
      const old = clone(table.get(id));
      if (input.ConditionExpression && !meets(input.ConditionExpression, old, input)) {
        throw Object.assign(new Error("The conditional request failed"), {
          name: "ConditionalCheckFailedException",
          ...(input.ReturnValuesOnConditionCheckFailure === "ALL_OLD" && old && { Item: old }),
        });
      }
      const item = clone(old) ?? clone(input.Key);
      update(item, input);
      table.set(id, item);
      return input.ReturnValues === "ALL_OLD" ? { Attributes: old } : {};
    },
    Scan: (table) => ({ Items: [...table.values()].map(clone) }),
    Query: (table, keys, id, input) => {
      if (input.KeyConditionExpression === "campaignId = :campaignId") {
        const { S } = input.ExpressionAttributeValues[":campaignId"];
        return {
          Items: [...table.values()].filter((item) => item.campaignId.S === S)
            .sort((a, b) => (a.day.S < b.day.S ? -1 : 1)).map(clone), // in the order of the sort key
        };
      }
      if (input.KeyConditionExpression !== "cycleIndex = :cycleIndex") throw new Error("unknown condition");
      const wanted = input.ExpressionAttributeValues[":cycleIndex"].N;
      return { Items: [...table.values()].filter((item) => item.cycleIndex.N === wanted).map(clone) };
    },
  };

  return {
    tables,
    async send(operation, input) {
      await null; // lets simultaneous events interleave
      const keys = KEYS[input.TableName];
      return operations[operation](tables[input.TableName], keys, input.Key && keyValue(keys, input.Key), input);
    },
  };
}

/** Everything that the tests must never find in a log or in a message. */
export const secrets = { tokens: new Set(), names: new Set(), playerIds: new Set() };
export const allMessages = [];

export function createWorld({ maxConnections = 50, anchor = ANCHOR, campaign = CAMPAIGN, isFeedOn = false } = {}) {
  const { tables, send } = createTables();
  if (anchor) tables.State.set("match#test", anchor);
  const world = {
    tables, now: START,
    send,                // performs a request directly on the tables
    sent: [],            // { to, message }, in order
    dead: new Set(),     // connections that answer 410
    broken: new Set(),   // connections that fail in another way
    before: undefined,   // called before each request with (operation, input)
    after: undefined,    // the same, after each request
    beforePost: undefined, // called before each message with (connectionId, message)
    started: [],         // the ids given to rally-feed, in order
    startFeed: undefined, // called with each of them: it can run the feed, or fail
  };

  const request = async (operation, input) => {
    await world.before?.(operation, input);
    const result = await send(operation, input);
    for (const table of [tables.Connections, tables.Names, tables.Picks]) {
      for (const { playerId } of table.values()) if (playerId) secrets.playerIds.add(playerId.S);
    }
    await world.after?.(operation, input);
    return result;
  };
  const store = createStore({
    connectionsTable: "Connections", namesTable: "Names", picksTable: "Picks", stateTable: "State", statsTable: "Stats", feedTable: "Feed", matchPk: "match#test",
    send: request,
  });
  let runs = 0;
  const watch = createWatch({
    isFeedOn,
    lease: createLease({ send: request, stateTable: "State", leasePk: LEASE_PK }),
    startFeed: async (runId) => {
      world.started.push(runId);
      await world.startFeed?.(runId);
    },
    newRunId: () => `taken-${++runs}`,
  });
  const channel = createChannel(async ({ ConnectionId, Data }) => {
    await world.beforePost?.(ConnectionId, JSON.parse(Data));
    if (world.dead.has(ConnectionId)) throw Object.assign(new Error(`${ConnectionId} ${Data}`), { name: "GoneException" });
    if (world.broken.has(ConnectionId)) throw Object.assign(new Error(`${ConnectionId} ${Data}`), { name: "LimitExceededException" });
    allMessages.push(Data);
    world.sent.push({ to: ConnectionId, message: JSON.parse(Data) });
  });
  const handle = createRoom({ store, now: () => world.now, campaign, watch, config: { allowedOrigins: [ORIGIN], maxConnections } });

  const event = (route, connectionId, rest) => handle({ route, connectionId, ...rest }, channel);
  const post = (route) => (connectionId, message) => {
    if (typeof message.name === "string") secrets.names.add(message.name);
    if (typeof message.token === "string") secrets.tokens.add(message.token);
    return event(route, connectionId, { body: JSON.stringify(message) });
  };
  /** The current loop: the one that a page on time asks for. */
  const currentLoop = () => {
    const item = tables.State.get("match#test");
    return item ? deriveClock(read(item), world.now).cycleIndex : 1;
  };
  return Object.assign(world, {
    event, channel,
    connect: (id, headers = { Origin: ORIGIN }) => event("$connect", id, { headers }),
    disconnect: (id) => event("$disconnect", id),
    rawJoin: post("join"),
    join: (id, name, token) => post("join")(id, { action: "join", v: 2, name, token }),
    legacyJoin: (id, name) => post("join")(id, { action: "join", name }),
    pick: (id, extra) => post("pick")(id, { action: "pick", predictionId: "pred_q1_leader", choice: "team_aus", cycleIndex: 1, ...extra }),
    sync: (id) => event("sync", id, { body: JSON.stringify({ action: "sync" }) }),
    rawSeen: (id, body) => event("seen", id, { body }),
    seen: (id, cycleIndex = 1) => event("seen", id, { body: JSON.stringify({ action: "seen", cycleIndex }) }),
    rawWatch: (id, body) => event("watch", id, { body }),
    watch: (id, isActive = true, cycleIndex = currentLoop()) => event("watch", id, { body: JSON.stringify({ action: "watch", cycleIndex, isActive }) }),
    /** Moves the clock to `ms` after the start of a loop. */
    goTo: (ms, loop = 1) => { world.now = LOOP_1 + (loop - 1) * LOOP_MS + ms; },
    received: (id) => world.sent.filter((s) => s.to === id).map((s) => s.message),
    /** Forgets the messages sent so far. */
    clear: () => { world.sent.length = 0; },
  });
}
