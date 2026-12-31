// RallyMatches and RallyPlays in memory, beside the tables of the room. Interprets the few DynamoDB expressions of the live scores, and
// throws on anything else. Like DynamoDB, it refuses a name or a value that is unknown or not used.
import { expect } from "vitest";
import { createRoomTables } from "./live-room-table.mjs";

const failure = (name, fields) => Object.assign(new Error(name), { name }, fields);
const compare = {
  "=": (a, b) => a === b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
};
const valueOf = ({ S, N }) => (N === undefined ? S : Number(N));

/** Whether `item` meets a condition made of comparisons, attribute_not_exists, AND, OR and parentheses. */
function meets(condition, item, field, values) {
  const tokens = condition.match(/attribute_not_exists\([^)]+\)|\(|\)|<=|<|=|[#:]?\w+/g);
  expect(tokens.join("")).toBe(condition.replaceAll(" ", "")); // nothing was left out
  function term() {
    const token = tokens.shift();
    if (token === "(") {
      const isMet = either();
      expect(tokens.shift()).toBe(")");
      return isMet;
    }
    const [, missing] = /^attribute_not_exists\((.+)\)$/.exec(token) ?? [];
    if (missing) return item?.[field(missing)] === undefined;
    const attribute = item?.[field(token)];
    const test = compare[tokens.shift()];
    const value = values[tokens.shift()];
    return attribute !== undefined && test(valueOf(attribute), valueOf(value));
  }
  function both() {
    let isMet = term();
    while (tokens[0] === "AND") { tokens.shift(); isMet = term() && isMet; }
    return isMet;
  }
  function either() {
    let isMet = both();
    while (tokens[0] === "OR") { tokens.shift(); isMet = both() || isMet; }
    return isMet;
  }
  const isMet = either();
  expect(tokens).toEqual([]);
  return isMet;
}

export function createTable() {
  const items = new Map(); // the matches
  const plays = new Map();
  const storeOf = ({ sk }) => (sk ? items : plays); // an address also has a `matchId`
  const idOf = ({ season, sk, matchId, n }) => (sk ? `${season.N} ${sk.S}` : `${matchId.S} ${n.N}`);

  /** The item after an update, or an error. Nothing is written yet. */
  function updated({ Key, UpdateExpression, ConditionExpression = "", ExpressionAttributeNames: names = {}, ExpressionAttributeValues: values, ReturnValuesOnConditionCheckFailure }) {
    const used = `${UpdateExpression} ${ConditionExpression}`;
    expect([...new Set(used.match(/#\w+/g) ?? [])].sort()).toEqual(Object.keys(names).sort());
    expect([...new Set(used.match(/:\w+/g) ?? [])].sort()).toEqual(Object.keys(values).sort());
    for (const value of Object.values(values)) expect(value.S ?? value.N).not.toMatch(/^(undefined|NaN|Infinity)$/);
    const field = (name) => (name.startsWith("#") ? names[name] : name);

    const item = items.get(idOf(Key));
    if (ConditionExpression && !meets(ConditionExpression, item, field, values)) {
      throw failure("ConditionalCheckFailedException", ReturnValuesOnConditionCheckFailure === "ALL_OLD" && item ? { Item: item } : {});
    }
    const next = { ...(item ?? Key) }; // attributes are replaced, never changed
    const added = /^ADD (#\w+) (:\w+)$/.exec(UpdateExpression);
    if (added) {
      next[field(added[1])] = { N: String(Number(next[field(added[1])]?.N ?? 0) + Number(values[added[2]].N)) };
      return next;
    }
    const [, set, removed] = /^SET (.+?)(?: REMOVE (.+))?$/.exec(UpdateExpression);
    for (const part of set.split(", ")) {
      const [name, value] = part.split(" = ");
      next[field(name)] = values[value];
    }
    for (const name of removed?.split(", ") ?? []) delete next[field(name)];
    return next;
  }
  const put = (item) => storeOf(item).set(idOf(item), { ...item });

  const operations = {
    GetItem: ({ Key }) => ({ Item: structuredClone(items.get(idOf(Key))) }),
    PutItem: ({ Item, ...others }) => {
      expect(Object.keys(others)).toEqual(["TableName"]);
      put(Item);
      return {};
    },
    Query: ({ KeyConditionExpression, ExpressionAttributeValues: values }) => {
      if (KeyConditionExpression === "matchId = :matchId") {
        const found = [...plays.values()].filter(({ matchId }) => matchId.S === values[":matchId"].S);
        return { Items: structuredClone(found.sort((a, b) => a.n.N - b.n.N)) };
      }
      expect(KeyConditionExpression).toBe("season = :season AND begins_with(sk, :matches)");
      const found = [...items.values()].filter(({ season, sk }) => season.N === values[":season"].N && sk.S.startsWith(values[":matches"].S));
      return { Items: structuredClone(found.sort((a, b) => (a.sk.S < b.sk.S ? -1 : 1))) };
    },
    UpdateItem: (input) => {
      const next = updated(input);
      put(next);
      return input.ReturnValues === "ALL_NEW" ? { Attributes: structuredClone(next) } : {};
    },
    TransactWriteItems: ({ TransactItems }) => {
      expect(TransactItems.length).toBeLessThanOrEqual(100);
      const [{ Update }, ...others] = TransactItems;
      let next;
      try {
        next = updated(Update);
      } catch (error) {
        if (error.name !== "ConditionalCheckFailedException") throw error;
        throw failure("TransactionCanceledException", {
          CancellationReasons: [{ Code: "ConditionalCheckFailed" }, ...others.map(() => ({ Code: "None" }))],
        });
      }
      put(next);
      for (const { Put, Delete } of others) {
        if (Put) put(Put.Item);
        else plays.delete(idOf(Delete.Key));
      }
      return {};
    },
  };
  const room = createRoomTables();
  /** Starts a request, and gives the function that ends it. */
  const begin = (operation, input) => (room.isOurs(operation, input) ? room.begin(operation, input) : () => operations[operation](input));
  return { items, plays, room, begin, perform: (operation, input) => begin(operation, input)() };
}
