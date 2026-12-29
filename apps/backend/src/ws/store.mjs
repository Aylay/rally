// The DynamoDB requests of the room. `send(operation, input)` performs them, so that they can be
// tested without AWS. Items come back as plain objects.
export const read = (item) => item && Object.fromEntries(Object.entries(item).map(([key, value]) =>
  [key, value.N === undefined ? value.S : Number(value.N)]));
export const text = (value) => ({ S: value });
export const number = (value) => ({ N: String(value) });
export const ttl = (ms) => number(Math.ceil(ms / 1000)); // DynamoDB expects seconds

/** Runs a conditional write. When its condition fails, gives the item that made it fail, if any. */
export async function attempt(write) {
  try {
    return { ok: true, previous: read((await write).Attributes) };
  } catch (e) {
    if (e.name !== "ConditionalCheckFailedException") throw e;
    return { ok: false, current: read(e.Item) };
  }
}

/** Reads every page of a Scan or of a Query. */
export async function readAll(send, operation, input) {
  const items = [];
  let start;
  do {
    const page = await send(operation, { ...input, ...(start && { ExclusiveStartKey: start }) });
    items.push(...(page.Items ?? []).map(read));
    start = page.LastEvaluatedKey;
  } while (start);
  return items;
}

export function createStore({ send, connectionsTable, namesTable, picksTable, stateTable, statsTable, feedTable, matchPk }) {
  return {
    /** The shared anchor, or undefined if it has not been seeded yet. */
    async getAnchor() {
      const { Item } = await send("GetItem", { TableName: stateTable, Key: { pk: text(matchPk) } });
      return read(Item);
    },

    async addConnection(connectionId, joinedAt, expiresAtMs) {
      await send("PutItem", {
        TableName: connectionsTable,
        Item: { connectionId: text(connectionId), joinedAt: number(joinedAt), expiresAt: ttl(expiresAtMs) },
      });
    },

    // Consistent: a pick can follow the join that named the connection by a few milliseconds.
    async getConnection(connectionId) {
      const { Item } = await send("GetItem", {
        TableName: connectionsTable, Key: { connectionId: text(connectionId) }, ConsistentRead: true,
      });
      return read(Item);
    },

    /** Every item of the table, expired ones included. */
    listConnections: ({ consistent }) =>
      readAll(send, "Scan", { TableName: connectionsTable, ConsistentRead: consistent }),

    /** Deletes a connection and gives what it was, or undefined if it was already gone. */
    async removeConnection(connectionId) {
      const { Attributes } = await send("DeleteItem", {
        TableName: connectionsTable, Key: { connectionId: text(connectionId) }, ReturnValues: "ALL_OLD",
      });
      return read(Attributes);
    },

    /** Names a connection, only if it still exists and has no name. Never creates it again. */
    nameConnection: (connectionId, name, playerId) => attempt(send("UpdateItem", {
      TableName: connectionsTable,
      Key: { connectionId: text(connectionId) },
      UpdateExpression: "SET #name = :name, playerId = :playerId",
      ConditionExpression: "attribute_exists(connectionId) AND attribute_not_exists(#name)",
      ExpressionAttributeNames: { "#name": "name" },
      ExpressionAttributeValues: { ":name": text(name), ":playerId": text(playerId) },
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    })),

    /** Turns a connection back into a spectator, only if it still belongs to this player. */
    unnameConnection: (connectionId, playerId) => attempt(send("UpdateItem", {
      TableName: connectionsTable,
      Key: { connectionId: text(connectionId) },
      UpdateExpression: "REMOVE #name, playerId",
      ConditionExpression: "attribute_exists(connectionId) AND playerId = :playerId",
      ExpressionAttributeNames: { "#name": "name" },
      ExpressionAttributeValues: { ":playerId": text(playerId) },
    })),

    /**
     * Takes the lease of a nickname in a single write: free, expired, or already mine.
     * Gives the previous lease, which tells whether another connection held it.
     */
    reserveName: ({ canonical, display, playerId, connectionId, now, heldUntil }) => attempt(send("UpdateItem", {
      TableName: namesTable,
      Key: { name: text(canonical) },
      UpdateExpression:
        "SET #display = :display, playerId = :playerId, connectionId = :connectionId, heldUntil = :heldUntil, expiresAt = :expiresAt",
      ConditionExpression:
        "attribute_not_exists(#name) OR attribute_not_exists(heldUntil) OR heldUntil < :now OR playerId = :playerId",
      ExpressionAttributeNames: { "#name": "name", "#display": "display" },
      ExpressionAttributeValues: {
        ":display": text(display),
        ":playerId": text(playerId),
        ":connectionId": text(connectionId),
        ":heldUntil": number(heldUntil),
        ":expiresAt": ttl(heldUntil),
        ":now": number(now),
      },
      ReturnValues: "ALL_OLD",
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    })),

    /** Checks that this connection still holds a lease. Its end does not move: a departure may have just shortened it. */
    confirmLease: (canonical, connectionId) => attempt(send("UpdateItem", {
      TableName: namesTable,
      Key: { name: text(canonical) },
      UpdateExpression: "SET connectionId = :connectionId",
      ConditionExpression: "connectionId = :connectionId",
      ExpressionAttributeValues: { ":connectionId": text(connectionId) },
    })),

    /** Moves the end of a lease, only if this connection still holds it. */
    shortenLease: (canonical, connectionId, heldUntil) => attempt(send("UpdateItem", {
      TableName: namesTable,
      Key: { name: text(canonical) },
      UpdateExpression: "SET heldUntil = :heldUntil, expiresAt = :expiresAt",
      ConditionExpression: "connectionId = :connectionId",
      ExpressionAttributeValues: {
        ":connectionId": text(connectionId), ":heldUntil": number(heldUntil), ":expiresAt": ttl(heldUntil),
      },
    })),

    /** The picks of a player in a loop: an attribute per prediction. Undefined before the first one. */
    async getPicks(cycleIndex, playerId) {
      const { Item } = await send("GetItem", {
        TableName: picksTable, Key: { cycleIndex: number(cycleIndex), playerId: text(playerId) }, ConsistentRead: true,
      });
      return read(Item);
    },

    /** The picks of every player in a loop. */
    listPicks: (cycleIndex) => readAll(send, "Query", {
      TableName: picksTable,
      KeyConditionExpression: "cycleIndex = :cycleIndex",
      ExpressionAttributeValues: { ":cycleIndex": number(cycleIndex) },
      ConsistentRead: true,
    }),

    /**
     * The messages of the feed kept in a loop. Consistent: a message written just before a page
     * arrived may have been sent before that page was in the room.
     */
    listFeed: (cycleIndex) => readAll(send, "Query", {
      TableName: feedTable,
      KeyConditionExpression: "cycleIndex = :cycleIndex",
      ExpressionAttributeValues: { ":cycleIndex": number(cycleIndex) },
      ConsistentRead: true,
    }),

    /** Notes that a connection saw the campaign in a loop, once, and only if it still exists. */
    markConnectionSeen: (connectionId, cycleIndex) => attempt(send("UpdateItem", {
      TableName: connectionsTable,
      Key: { connectionId: text(connectionId) },
      UpdateExpression: "SET seenCycle = :cycleIndex",
      ConditionExpression: "attribute_exists(connectionId) AND attribute_not_exists(seenCycle) OR seenCycle < :cycleIndex",
      ExpressionAttributeValues: { ":cycleIndex": number(cycleIndex) },
    })),

    /** Notes that a player saw the campaign in a loop. Their choices and their writes do not change. */
    async markPlayerSeen(cycleIndex, playerId, expiresAt) {
      await send("UpdateItem", {
        TableName: picksTable,
        Key: { cycleIndex: number(cycleIndex), playerId: text(playerId) },
        UpdateExpression: "SET seen = :seen, expiresAt = :expiresAt",
        ExpressionAttributeValues: { ":seen": number(1), ":expiresAt": ttl(expiresAt) },
      });
    },

    async addView(campaignId, day) {
      await send("UpdateItem", {
        TableName: statsTable,
        Key: { campaignId: text(campaignId), day: text(day) },
        UpdateExpression: "ADD #views :one",
        ExpressionAttributeNames: { "#views": "views" }, // a reserved word
        ExpressionAttributeValues: { ":one": number(1) },
      });
    },

    /** Adds the players of a loop to its day, in a single write, unless the loop is already counted. */
    addLoop: (campaignId, day, cycleIndex, { players, entries, correct }) => attempt(send("UpdateItem", {
      TableName: statsTable,
      Key: { campaignId: text(campaignId), day: text(day) },
      UpdateExpression: "SET lastLoop = :cycleIndex ADD players :players, entries :entries, correct :correct",
      ConditionExpression: "attribute_not_exists(lastLoop) OR lastLoop < :cycleIndex",
      ExpressionAttributeValues: {
        ":cycleIndex": number(cycleIndex), ":players": number(players), ":entries": number(entries), ":correct": number(correct),
      },
    })),

    /**
     * Writes a choice and counts it, in a single write, unless the player has reached `maxWrites`.
     * Gives the previous item, which tells whether the prediction already had a choice.
     */
    writePick: ({ cycleIndex, playerId, name, predictionId, choice, maxWrites, expiresAt }) => attempt(send("UpdateItem", {
      TableName: picksTable,
      Key: { cycleIndex: number(cycleIndex), playerId: text(playerId) },
      UpdateExpression: "SET #prediction = :choice, #name = :name, expiresAt = :expiresAt ADD writes :one",
      ConditionExpression: "attribute_not_exists(writes) OR writes < :maxWrites",
      ExpressionAttributeNames: { "#prediction": predictionId, "#name": "name" },
      ExpressionAttributeValues: {
        ":choice": text(choice), ":name": text(name), ":expiresAt": ttl(expiresAt), ":one": number(1), ":maxWrites": number(maxWrites),
      },
      ReturnValues: "ALL_OLD",
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    })),
  };
}
