// A room without AWS: tables in memory, connections that record what they receive, a clock set by
// the test. The real store runs on it, so its write conditions are those that decide.
import { createChannel } from "../src/ws/channel.mjs";
import { createRoom } from "../src/ws/room.mjs";
import { createStore } from "../src/ws/store.mjs";

export const START = 1_800_000_000_000;
export const ORIGIN = "https://rally.lucas-attali.me";
export const ANCHOR = {
  pk: { S: "match#test" }, status: { S: "running" },
  baseStartedAt: { N: "1799999985000" }, lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" },
};

const KEYS = { Connections: "connectionId", Names: "name", State: "pk" };

/** Interprets the few DynamoDB expressions of the store, and throws on anything else. */
export function createTables() {
  const tables = { Connections: new Map(), Names: new Map(), State: new Map() };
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
    const [, verb, list] = /^(SET|REMOVE) (.+)$/.exec(input.UpdateExpression);
    for (const part of list.split(", ")) {
      const [name, value] = part.split(" = ");
      if (verb === "SET") item[field(name)] = input.ExpressionAttributeValues[value];
      else delete item[field(name)];
    }
  }

  const operations = {
    GetItem: (table, key, id) => ({ Item: clone(table.get(id)) }),
    PutItem: (table, key, id, input) => { table.set(input.Item[key].S, clone(input.Item)); return {}; },
    DeleteItem: (table, key, id, input) => {
      const old = table.get(id);
      table.delete(id);
      return input.ReturnValues === "ALL_OLD" ? { Attributes: old } : {};
    },
    UpdateItem: (table, key, id, input) => {
      const old = clone(table.get(id));
      if (input.ConditionExpression && !meets(input.ConditionExpression, old, input)) {
        throw Object.assign(new Error("The conditional request failed"), {
          name: "ConditionalCheckFailedException",
          ...(input.ReturnValuesOnConditionCheckFailure === "ALL_OLD" && old && { Item: old }),
        });
      }
      const item = clone(old) ?? { [key]: { S: id } };
      update(item, input);
      table.set(id, item);
      return input.ReturnValues === "ALL_OLD" ? { Attributes: old } : {};
    },
    Scan: (table) => ({ Items: [...table.values()].map(clone) }),
  };

  return {
    tables,
    async send(operation, input) {
      await null; // lets simultaneous events interleave
      const key = KEYS[input.TableName];
      return operations[operation](tables[input.TableName], key, input.Key?.[key].S, input);
    },
  };
}

/** Everything that the tests must never find in a log or in a message. */
export const secrets = { tokens: new Set(), names: new Set(), playerIds: new Set() };
export const allMessages = [];

export function createWorld({ maxConnections = 50, anchor = ANCHOR } = {}) {
  const { tables, send } = createTables();
  if (anchor) tables.State.set("match#test", anchor);
  const world = {
    tables, now: START,
    sent: [],            // { to, message }, in order
    dead: new Set(),     // connections that answer 410
    broken: new Set(),   // connections that fail in another way
    before: undefined,   // called before each request with (operation, input)
    after: undefined,    // the same, after each request
  };

  const store = createStore({
    connectionsTable: "Connections", namesTable: "Names", stateTable: "State", matchPk: "match#test",
    send: async (operation, input) => {
      await world.before?.(operation, input);
      const result = await send(operation, input);
      for (const table of [tables.Connections, tables.Names]) {
        for (const { playerId } of table.values()) if (playerId) secrets.playerIds.add(playerId.S);
      }
      await world.after?.(operation, input);
      return result;
    },
  });
  const channel = createChannel(async ({ ConnectionId, Data }) => {
    if (world.dead.has(ConnectionId)) throw Object.assign(new Error(`${ConnectionId} ${Data}`), { name: "GoneException" });
    if (world.broken.has(ConnectionId)) throw Object.assign(new Error(`${ConnectionId} ${Data}`), { name: "LimitExceededException" });
    allMessages.push(Data);
    world.sent.push({ to: ConnectionId, message: JSON.parse(Data) });
  });
  const handle = createRoom({ store, now: () => world.now, config: { allowedOrigins: [ORIGIN], maxConnections } });

  const event = (route, connectionId, rest) => handle({ route, connectionId, ...rest }, channel);
  const post = (route) => (connectionId, message) => {
    if (typeof message.name === "string") secrets.names.add(message.name);
    if (typeof message.token === "string") secrets.tokens.add(message.token);
    return event(route, connectionId, { body: JSON.stringify(message) });
  };
  return Object.assign(world, {
    event,
    connect: (id, headers = { Origin: ORIGIN }) => event("$connect", id, { headers }),
    disconnect: (id) => event("$disconnect", id),
    rawJoin: post("join"),
    join: (id, name, token) => post("join")(id, { action: "join", v: 2, name, token }),
    legacyJoin: (id, name) => post("join")(id, { action: "join", name }),
    pick: (id, extra) => post("pick")(id, { action: "pick", predictionId: "p1", choice: "a", cycleIndex: 3, ...extra }),
    received: (id) => world.sent.filter((s) => s.to === id).map((s) => s.message),
    /** Forgets the messages sent so far. */
    clear: () => { world.sent.length = 0; },
  });
}
