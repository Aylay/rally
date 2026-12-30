// RallyLiveConnections ("C") and RallyLivePlayers ("L") in memory, with their transactions. Interprets the
// DynamoDB expressions of the room, and throws on anything else. A transaction holds its items from its start to
// its end: another write on one of them is refused in the meantime, as DynamoDB does.
import { expect } from "vitest";

export const ROOM_TABLES = ["C", "L"];
const KEYS = { C: ["pk", "sk"], L: ["matchId", "sk"] };
const RIGHTS = { Put: "PutItem", Update: "UpdateItem", Delete: "DeleteItem" };
const failure = (name, fields) => Object.assign(new Error(name), { name }, fields);
const valueOf = ({ S, N }) => (N === undefined ? S : Number(N));

/** Whether an item meets a condition: comparisons and functions joined by AND, or by OR. */
function meets(condition, item, field, values) {
  if (!condition) return true;
  const isMet = (term) => {
    const [, name, attribute] = /^(attribute_not_exists|attribute_exists)\((#\w+)\)$/.exec(term) ?? [];
    if (name) return (item?.[field(attribute)] !== undefined) === (name === "attribute_exists");
    const [, left, sign, right] = /^(#\w+) (<|<=|=|>) (:\w+)$/.exec(term) ?? [];
    if (!left) throw new Error(`unknown condition: ${term}`);
    const known = item?.[field(left)];
    if (known === undefined) return false;
    const [a, b] = [valueOf(known), valueOf(values[right])];
    return { "<": a < b, "<=": a <= b, "=": a === b, ">": a > b }[sign];
  };
  // Parentheses, only around a whole group: `a OR b OR (c AND d)`.
  const [, before, group] = /^([^(]*(?:\(#\w+\)[^(]*)*)\(([^()]+ AND [^()]+)\)$/.exec(condition) ?? [];
  if (group) return meets(before.replace(/ OR $/, ""), item, field, values) || meets(group, item, field, values);
  expect(condition.includes(" AND ") && condition.includes(" OR ")).toBe(false);
  return condition.includes(" OR ") ? condition.split(" OR ").some(isMet) : condition.split(" AND ").every(isMet);
}

export function createRoomTables() {
  const tables = { C: new Map(), L: new Map() };
  const held = new Set();
  const used = new Set(); // "C PutItem": the rights that were needed
  const idOf = (table, item) => {
    const id = KEYS[table].map((key) => item[key].S);
    expect(id.every((part) => typeof part === "string" && part.length > 0 && !part.includes("undefined"))).toBe(true);
    return id.join(" ");
  };
  const placeOf = ([kind, input]) => `${input.TableName} ${idOf(input.TableName, kind === "Put" ? input.Item : input.Key)}`;

  /** What a write does, without doing it: `{ isMet, item, apply }`. */
  function prepare([kind, input]) {
    const { TableName, ConditionExpression = "", UpdateExpression = "", ExpressionAttributeNames: names = {}, ExpressionAttributeValues: values = {} } = input;
    used.add(`${TableName} ${RIGHTS[kind]}`);
    const expressions = `${UpdateExpression} ${ConditionExpression}`;
    expect([...new Set(expressions.match(/#\w+/g) ?? [])].sort()).toEqual(Object.keys(names).sort());
    expect([...new Set(expressions.match(/:\w+/g) ?? [])].sort()).toEqual(Object.keys(values).sort());
    for (const value of Object.values(kind === "Put" ? input.Item : values)) expect(value.S ?? value.N).not.toMatch(/^(undefined|NaN|Infinity)$/);
    const field = (name) => names[name];
    const table = tables[TableName];
    const id = idOf(TableName, kind === "Put" ? input.Item : input.Key);
    const item = table.get(id);
    return {
      item, isMet: meets(ConditionExpression, item, field, values),
      apply() {
        if (kind === "Delete") return table.delete(id);
        if (kind === "Put") return table.set(id, structuredClone(input.Item));
        const next = { ...(item ?? input.Key) };
        const [, set, added] = /^SET (.+?)(?: ADD (.+))?$/.exec(UpdateExpression);
        for (const part of set.split(", ")) {
          const [name, value] = part.split(" = ");
          next[field(name)] = values[value];
        }
        if (added) {
          const [name, value] = added.split(" ");
          next[field(name)] = { N: String(Number(next[field(name)]?.N ?? 0) + Number(values[value].N)) };
        }
        return table.set(id, next);
      },
    };
  }

  function transact(writes, taken) {
    const prepared = writes.map(prepare);
    const reasons = prepared.map(({ isMet, item }, i) => {
      if (taken[i]) return { Code: "TransactionConflict" };
      if (isMet) return { Code: "None" };
      return { Code: "ConditionalCheckFailed", ...(writes[i][1].ReturnValuesOnConditionCheckFailure && item && { Item: structuredClone(item) }) };
    });
    if (reasons.some(({ Code }) => Code !== "None")) throw failure("TransactionCanceledException", { CancellationReasons: reasons });
    for (const { apply } of prepared) apply();
    return {};
  }

  function perform(operation, input) {
    const table = tables[input.TableName];
    if (operation === "GetItem") {
      if (input.Key.sk.S !== "standings") expect(input.ConsistentRead).toBe(true);
      used.add(`${input.TableName} GetItem`);
      return { Item: structuredClone(table.get(idOf(input.TableName, input.Key))) };
    }
    if (operation === "Query" && input.TableName === "L") {
      expect([input.KeyConditionExpression, input.ConsistentRead]).toEqual(["matchId = :matchId AND begins_with(sk, :players)", true]);
      used.add("L Query");
      const { ":matchId": matchId, ":players": start } = input.ExpressionAttributeValues;
      return { Items: structuredClone([...table.values()].filter((item) => item.matchId.S === matchId.S && item.sk.S.startsWith(start.S))) };
    }
    if (operation === "Query") {
      expect([input.TableName, input.KeyConditionExpression, Object.keys(input.ExpressionAttributeValues)]).toEqual(["C", "pk = :match", [":match"]]);
      used.add("C Query");
      const found = [...table.values()].filter(({ pk }) => pk.S === input.ExpressionAttributeValues[":match"].S);
      return { Items: structuredClone(found) };
    }
    const write = [operation.replace("Item", ""), input];
    if (held.has(placeOf(write))) throw failure("TransactionConflictException");
    const { isMet, item, apply } = prepare(write);
    if (!isMet) throw failure("ConditionalCheckFailedException", input.ReturnValuesOnConditionCheckFailure && item ? { Item: structuredClone(item) } : {});
    apply();
    return {};
  }

  /** Starts a request, and gives the function that ends it. */
  function begin(operation, input) {
    if (operation !== "TransactWriteItems") return () => perform(operation, input);
    const writes = input.TransactItems.map((item) => Object.entries(item)[0]);
    const places = writes.map(placeOf);
    expect(new Set(places).size).toBe(places.length);
    const taken = places.map((place) => held.has(place));
    const isHolder = !taken.includes(true);
    if (isHolder) for (const place of places) held.add(place);
    return () => {
      if (isHolder) for (const place of places) held.delete(place);
      return transact(writes, taken);
    };
  }

  const isOurs = (operation, input) => ROOM_TABLES.includes(input.TableName
    ?? Object.values(input.TransactItems[0])[0].TableName);
  return { connections: tables.C, players: tables.L, used, begin, isOurs };
}
