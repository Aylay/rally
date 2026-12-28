// The DynamoDB requests of the feed. `send(operation, input)` performs them, as in the store of the room.
import { attempt, number, read, text, ttl } from "../ws/store.mjs";

export function createFeedStore({ send, feedTable, stateTable, matchPk }) {
  return {
    /** The shared anchor, or undefined if it has not been seeded yet. */
    async getAnchor() {
      const { Item } = await send("GetItem", { TableName: stateTable, Key: { pk: text(matchPk) } });
      return read(Item);
    },

    /**
     * Creates a message or, unless `isCatchUp`, counts one more copy of it, in a single write.
     * Another content is never written over the first one. Gives the item as it was before, if any.
     */
    keep: ({ cycleIndex, id, body, receivedAt, expiresAt, isCatchUp }) => attempt(send("UpdateItem", {
      TableName: feedTable,
      Key: { cycleIndex: number(cycleIndex), id: text(id) },
      UpdateExpression:
        "SET body = :body, receivedAt = if_not_exists(receivedAt, :receivedAt), expiresAt = if_not_exists(expiresAt, :expiresAt) ADD #count :one",
      ConditionExpression: isCatchUp ? "attribute_not_exists(id)" : "attribute_not_exists(id) OR body = :body",
      ExpressionAttributeNames: { "#count": "count" }, // a reserved word
      ExpressionAttributeValues: {
        ":body": text(body), ":receivedAt": number(receivedAt), ":expiresAt": ttl(expiresAt), ":one": number(1),
      },
      ReturnValues: "ALL_OLD",
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    })),
  };
}
