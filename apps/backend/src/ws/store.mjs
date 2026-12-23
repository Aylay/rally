// The DynamoDB requests of the room. `send(operation, input)` performs them, so that they can be
// tested without AWS. Items come back as plain objects.
const read = (item) => item && Object.fromEntries(Object.entries(item).map(([key, value]) =>
  [key, value.N === undefined ? value.S : Number(value.N)]));
const text = (value) => ({ S: value });
const number = (value) => ({ N: String(value) });
const ttl = (ms) => number(Math.ceil(ms / 1000)); // DynamoDB expects seconds

/** Runs a conditional write. When its condition fails, gives the item that made it fail, if any. */
async function attempt(write) {
  try {
    return { ok: true, previous: read((await write).Attributes) };
  } catch (e) {
    if (e.name !== "ConditionalCheckFailedException") throw e;
    return { ok: false, current: read(e.Item) };
  }
}

export function createStore({ send, connectionsTable, namesTable, stateTable, matchPk }) {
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
    async listConnections({ consistent }) {
      const items = [];
      let start;
      do {
        const page = await send("Scan", {
          TableName: connectionsTable, ConsistentRead: consistent, ...(start && { ExclusiveStartKey: start }),
        });
        items.push(...(page.Items ?? []).map(read));
        start = page.LastEvaluatedKey;
      } while (start);
      return items;
    },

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
  };
}
