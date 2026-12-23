import { describe, expect, test } from "vitest";
import { createChannel } from "../src/ws/channel.mjs";
import { createStore } from "../src/ws/store.mjs";

/** A store whose requests are recorded, and answered in turn by `results` (an Error is thrown). */
function recorded(...results) {
  const requests = [];
  const store = createStore({
    connectionsTable: "C", namesTable: "N", picksTable: "P", stateTable: "S", matchPk: "match#x",
    send: async (...request) => {
      requests.push(request);
      const result = results.shift() ?? {};
      if (result instanceof Error) throw result;
      return result;
    },
  });
  return { store, requests };
}
const conditionFailed = (Item) => Object.assign(new Error("x"), { name: "ConditionalCheckFailedException", Item });

describe("store requests", () => {
  test("getAnchor", async () => {
    const { store, requests } = recorded({ Item: { pk: { S: "match#x" }, tickMs: { N: "1500" } } });
    expect(await store.getAnchor()).toEqual({ pk: "match#x", tickMs: 1500 });
    expect(requests).toEqual([["GetItem", { TableName: "S", Key: { pk: { S: "match#x" } } }]]);
    expect(await store.getAnchor()).toBeUndefined();
  });

  test("addConnection, with its expiry in seconds, rounded up", async () => {
    const { store, requests } = recorded();
    await store.addConnection("c1", 1001, 7_801_001);
    expect(requests).toEqual([["PutItem", {
      TableName: "C", Item: { connectionId: { S: "c1" }, joinedAt: { N: "1001" }, expiresAt: { N: "7802" } },
    }]]);
  });

  test("getConnection", async () => {
    const { store, requests } = recorded();
    expect(await store.getConnection("c1")).toBeUndefined();
    expect(requests).toEqual([["GetItem", { TableName: "C", Key: { connectionId: { S: "c1" } }, ConsistentRead: true }]]);
  });

  test("listConnections, page after page", async () => {
    const { store, requests } = recorded(
      { Items: [{ connectionId: { S: "c1" } }], LastEvaluatedKey: { connectionId: { S: "c1" } } },
      { Items: [{ connectionId: { S: "c2" } }] },
    );
    expect(await store.listConnections({ consistent: true })).toEqual([{ connectionId: "c1" }, { connectionId: "c2" }]);
    expect(requests).toEqual([
      ["Scan", { TableName: "C", ConsistentRead: true }],
      ["Scan", { TableName: "C", ConsistentRead: true, ExclusiveStartKey: { connectionId: { S: "c1" } } }],
    ]);
  });

  test("removeConnection", async () => {
    const { store, requests } = recorded({ Attributes: { connectionId: { S: "c1" }, name: { S: "Ada" } } });
    expect(await store.removeConnection("c1")).toEqual({ connectionId: "c1", name: "Ada" });
    expect(requests).toEqual([["DeleteItem", { TableName: "C", Key: { connectionId: { S: "c1" } }, ReturnValues: "ALL_OLD" }]]);
  });

  test("nameConnection", async () => {
    const { store, requests } = recorded({}, conditionFailed({ name: { S: "Bob" } }), conditionFailed());
    expect(await store.nameConnection("c1", "Ada", "p1")).toMatchObject({ ok: true });
    expect(await store.nameConnection("c1", "Ada", "p1")).toEqual({ ok: false, current: { name: "Bob" } });
    expect(await store.nameConnection("c1", "Ada", "p1")).toEqual({ ok: false, current: undefined });
    expect(requests[0]).toEqual(["UpdateItem", {
      TableName: "C",
      Key: { connectionId: { S: "c1" } },
      UpdateExpression: "SET #name = :name, playerId = :playerId",
      ConditionExpression: "attribute_exists(connectionId) AND attribute_not_exists(#name)",
      ExpressionAttributeNames: { "#name": "name" },
      ExpressionAttributeValues: { ":name": { S: "Ada" }, ":playerId": { S: "p1" } },
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    }]);
  });

  test("unnameConnection", async () => {
    const { store, requests } = recorded();
    await store.unnameConnection("c1", "p1");
    expect(requests).toEqual([["UpdateItem", {
      TableName: "C",
      Key: { connectionId: { S: "c1" } },
      UpdateExpression: "REMOVE #name, playerId",
      ConditionExpression: "attribute_exists(connectionId) AND playerId = :playerId",
      ExpressionAttributeNames: { "#name": "name" },
      ExpressionAttributeValues: { ":playerId": { S: "p1" } },
    }]]);
  });

  test("reserveName, in a single write", async () => {
    const { store, requests } = recorded({ Attributes: { connectionId: { S: "c0" }, heldUntil: { N: "5" } } });
    expect(await store.reserveName({
      canonical: "ada", display: "Ada", playerId: "p1", connectionId: "c1", now: 1000, heldUntil: 2001,
    })).toEqual({ ok: true, previous: { connectionId: "c0", heldUntil: 5 } });
    expect(requests).toEqual([["UpdateItem", {
      TableName: "N",
      Key: { name: { S: "ada" } },
      UpdateExpression:
        "SET #display = :display, playerId = :playerId, connectionId = :connectionId, heldUntil = :heldUntil, expiresAt = :expiresAt",
      ConditionExpression:
        "attribute_not_exists(#name) OR attribute_not_exists(heldUntil) OR heldUntil < :now OR playerId = :playerId",
      ExpressionAttributeNames: { "#name": "name", "#display": "display" },
      ExpressionAttributeValues: {
        ":display": { S: "Ada" }, ":playerId": { S: "p1" }, ":connectionId": { S: "c1" },
        ":heldUntil": { N: "2001" }, ":expiresAt": { N: "3" }, ":now": { N: "1000" },
      },
      ReturnValues: "ALL_OLD",
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    }]]);
  });

  test("confirmLease, without moving its end", async () => {
    const { store, requests } = recorded({}, conditionFailed());
    expect(await store.confirmLease("ada", "c1")).toMatchObject({ ok: true });
    expect(await store.confirmLease("ada", "c1")).toMatchObject({ ok: false });
    expect(requests[0]).toEqual(["UpdateItem", {
      TableName: "N",
      Key: { name: { S: "ada" } },
      UpdateExpression: "SET connectionId = :connectionId",
      ConditionExpression: "connectionId = :connectionId",
      ExpressionAttributeValues: { ":connectionId": { S: "c1" } },
    }]);
  });

  test("shortenLease", async () => {
    const { store, requests } = recorded();
    await store.shortenLease("ada", "c1", 2001);
    expect(requests).toEqual([["UpdateItem", {
      TableName: "N",
      Key: { name: { S: "ada" } },
      UpdateExpression: "SET heldUntil = :heldUntil, expiresAt = :expiresAt",
      ConditionExpression: "connectionId = :connectionId",
      ExpressionAttributeValues: { ":connectionId": { S: "c1" }, ":heldUntil": { N: "2001" }, ":expiresAt": { N: "3" } },
    }]]);
  });

  test("getPicks", async () => {
    const { store, requests } = recorded({ Item: { playerId: { S: "p1" }, writes: { N: "2" } } });
    expect(await store.getPicks(7, "p1")).toEqual({ playerId: "p1", writes: 2 });
    expect(await store.getPicks(7, "p1")).toBeUndefined();
    expect(requests[0]).toEqual(["GetItem", {
      TableName: "P", Key: { cycleIndex: { N: "7" }, playerId: { S: "p1" } }, ConsistentRead: true,
    }]);
  });

  test("listPicks, page after page", async () => {
    const last = { cycleIndex: { N: "7" }, playerId: { S: "p1" } };
    const { store, requests } = recorded(
      { Items: [{ playerId: { S: "p1" } }], LastEvaluatedKey: last }, { Items: [{ playerId: { S: "p2" } }] },
    );
    expect(await store.listPicks(7)).toEqual([{ playerId: "p1" }, { playerId: "p2" }]);
    const query = {
      TableName: "P", KeyConditionExpression: "cycleIndex = :cycleIndex",
      ExpressionAttributeValues: { ":cycleIndex": { N: "7" } }, ConsistentRead: true,
    };
    expect(requests).toEqual([["Query", query], ["Query", { ...query, ExclusiveStartKey: last }]]);
  });

  test("writePick, in a single write", async () => {
    const { store, requests } = recorded({ Attributes: { pred_q1_leader: { S: "team_fra" } } }, conditionFailed({ writes: { N: "10" } }));
    const pick = {
      cycleIndex: 7, playerId: "p1", name: "Ada", predictionId: "pred_q1_leader", choice: "team_aus", maxWrites: 10, expiresAt: 2001,
    };
    expect(await store.writePick(pick)).toEqual({ ok: true, previous: { pred_q1_leader: "team_fra" } });
    expect(await store.writePick(pick)).toEqual({ ok: false, current: { writes: 10 } });
    expect(requests[0]).toEqual(["UpdateItem", {
      TableName: "P",
      Key: { cycleIndex: { N: "7" }, playerId: { S: "p1" } },
      UpdateExpression: "SET #prediction = :choice, #name = :name, expiresAt = :expiresAt ADD writes :one",
      ConditionExpression: "attribute_not_exists(writes) OR writes < :maxWrites",
      ExpressionAttributeNames: { "#prediction": "pred_q1_leader", "#name": "name" },
      ExpressionAttributeValues: {
        ":choice": { S: "team_aus" }, ":name": { S: "Ada" }, ":expiresAt": { N: "3" }, ":one": { N: "1" }, ":maxWrites": { N: "10" },
      },
      ReturnValues: "ALL_OLD",
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    }]);
  });

  test("another failure than a condition is thrown", async () => {
    const failure = Object.assign(new Error("x"), { name: "ThrottlingException" });
    await expect(recorded(failure).store.shortenLease("ada", "c1", 1)).rejects.toBe(failure);
  });
});

describe("channel", () => {
  test("posts the message as JSON", async () => {
    const posts = [];
    expect(await createChannel(async (input) => { posts.push(input); }).send("c1", { type: "replaced" })).toBe(true);
    expect(posts).toEqual([{ ConnectionId: "c1", Data: '{"type":"replaced"}' }]);
  });

  test.each([{ name: "GoneException" }, { name: "Error", $metadata: { httpStatusCode: 410 } }])("tells a dead connection from %o", async (fields) => {
    expect(await createChannel(async () => { throw Object.assign(new Error("x"), fields); }).send("c1", {})).toBe(false);
  });

  test("throws any other failure", async () => {
    await expect(createChannel(async () => { throw new Error("x"); }).send("c1", {})).rejects.toThrow("x");
  });
});
