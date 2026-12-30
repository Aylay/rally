// The DynamoDB requests of the room. `send(operation, input)` performs them, so that they can be tested without AWS.
import { attempt, number, read, text, ttl } from "../../ws/store.mjs";
import { connectionKey, countPlayers, listConnections, listedKey, removeConnection } from "../connections.mjs";
import { keyOf, matchKey } from "../matches.mjs";
import { readLive, readPlayed } from "../played.mjs";

const MAX_PLAYERS = 200; // in a match
const MAX_WRITES = 100;  // choices that a player may send in a match, changes included
const MAX_RETRIES = 3;
const RETRY_WITHIN_MS = [1_500, 2_500, 2_500]; // twenty people who join at once are spread over it, within the 10 s of the Lambda
// Another transaction was on the same item, or the table was asked too much at once: nothing was written.
const PASSING = ["TransactionConflict", "ThrottlingError", "ProvisionedThroughputExceeded"];
const isPassing = ({ name, CancellationReasons }) => name === "TransactionConflictException"
  || (name === "TransactionCanceledException" && CancellationReasons?.some(({ Code }) => PASSING.includes(Code)));
const REFUSED = "ConditionalCheckFailed";

/** `draw(max)` gives a whole number from 0 to `max` excluded. `playersExpireAt`: in seconds. */
export function createStore({
  send, wait, draw, matchesTable, playsTable, playersTable, connectionsTable, playersExpireAt,
}) {
  /** Performs a write again when another one was in its way. The last failure is thrown. */
  async function insist(write) {
    for (let i = 0; ; i++) {
      try {
        return await write();
      } catch (error) {
        if (!isPassing(error) || i >= MAX_RETRIES) throw error;
        await wait(draw(RETRY_WITHIN_MS[i]));
      }
    }
  }
  const sendAgain = (operation, input) => insist(() => send(operation, input));

  const playerKey = (matchId, playerId) => ({ matchId: text(matchId), sk: text(`player#${playerId}`) });
  const nameKey = (matchId, canonical) => ({ matchId: text(matchId), sk: text(`name#${canonical}`) });

  /** Gives a player to a connection, only if it still exists and has none. Never creates it again. */
  const naming = (connectionId, { playerId, name }) => ({
    TableName: connectionsTable,
    Key: connectionKey(connectionId),
    UpdateExpression: "SET #playerId = :playerId, #name = :name",
    ConditionExpression: "attribute_exists(#pk) AND attribute_not_exists(#playerId)",
    ExpressionAttributeNames: { "#pk": "pk", "#playerId": "playerId", "#name": "name" },
    ExpressionAttributeValues: { ":playerId": text(playerId), ":name": text(name) },
  });

  return {
    /** The match as it is in the calendar, or undefined. */
    async getMatch(matchId) {
      const [season, id] = matchId.split("-");
      const { Item } = await send("GetItem", { TableName: matchesTable, Key: keyOf(season, matchKey(id)) });
      return read(Item);
    },
    getLive: (matchId) => readLive(send, matchesTable, matchId),
    getPlayed: (matchId) => readPlayed({ send, matchesTable, playsTable, matchId }),

    // ----- Connections -----
    addConnection: (matchId, connectionId, { joinedAt, expiresAt }) => sendAgain("TransactWriteItems", { TransactItems: [
      { Put: { TableName: connectionsTable, Item: { ...listedKey(matchId, connectionId), expiresAt: ttl(expiresAt) } } },
      { Put: { TableName: connectionsTable, Item: {
        ...connectionKey(connectionId), matchId: text(matchId), joinedAt: number(joinedAt), expiresAt: ttl(expiresAt),
      } } },
    ] }),

    // Consistent: a pick can follow the join by a few milliseconds.
    async getConnection(connectionId) {
      const { Item } = await send("GetItem", { TableName: connectionsTable, Key: connectionKey(connectionId), ConsistentRead: true });
      return read(Item);
    },
    listConnections: (matchId, now) => listConnections(send, connectionsTable, matchId, now),
    removeConnection: (matchId, connectionId) => removeConnection(sendAgain, connectionsTable, matchId, connectionId),
    nameConnection: (connectionId, player) => insist(() => attempt(send("UpdateItem", naming(connectionId, player)))),

    // ----- Players -----
    async getPlayer(matchId, playerId) {
      const { Item } = await send("GetItem", { TableName: playersTable, Key: playerKey(matchId, playerId), ConsistentRead: true });
      return read(Item);
    },
    countPlayers: (matchId) => countPlayers(send, playersTable, matchId),

    /**
     * Creates a player with their nickname, and gives them to the connection: all or nothing. Gives "added",
     * "taken", "full", or "changed" when the player or the connection must be read again.
     */
    async addPlayer({ matchId, connectionId, playerId, name, canonical }) {
      const expiresAt = number(playersExpireAt);
      const isNew = { ConditionExpression: "attribute_not_exists(#sk)", ExpressionAttributeNames: { "#sk": "sk" } };
      const items = [
        { Put: {
          TableName: playersTable, Item: { ...nameKey(matchId, canonical), playerId: text(playerId), expiresAt },
          ...isNew, ReturnValuesOnConditionCheckFailure: "ALL_OLD",
        } },
        { Put: { TableName: playersTable, Item: { ...playerKey(matchId, playerId), name: text(name), writes: number(0), expiresAt }, ...isNew } },
        { Update: {
          TableName: playersTable, Key: { matchId: text(matchId), sk: text("count") },
          UpdateExpression: "SET #expiresAt = :expiresAt ADD #players :one",
          ConditionExpression: "attribute_not_exists(#players) OR #players < :max",
          ExpressionAttributeNames: { "#expiresAt": "expiresAt", "#players": "players" },
          ExpressionAttributeValues: { ":expiresAt": expiresAt, ":one": number(1), ":max": number(MAX_PLAYERS) },
        } },
        { Update: naming(connectionId, { playerId, name }) },
      ];
      return insist(async () => {
        try {
          await send("TransactWriteItems", { TransactItems: items });
          return "added";
        } catch (error) {
          if (error.name !== "TransactionCanceledException") throw error;
          const [ofName, ofPlayer, ofCount, ofConnection] = error.CancellationReasons ?? [];
          const owner = ofName?.Code === REFUSED ? read(ofName.Item)?.playerId : undefined;
          if (owner !== undefined && owner !== playerId) return "taken";
          if ([ofName, ofPlayer, ofConnection].some((reason) => reason?.Code === REFUSED)) return "changed";
          if (ofCount?.Code === REFUSED) return "full";
          throw error;
        }
      });
    },

    /** Writes a choice and counts it, unless the player has reached MAX_WRITES. Never creates a player. */
    writePick: (matchId, playerId, questionId, choice) => insist(() => attempt(send("UpdateItem", {
      TableName: playersTable,
      Key: playerKey(matchId, playerId),
      UpdateExpression: "SET #question = :choice ADD #writes :one",
      ConditionExpression: "#writes < :max",
      ExpressionAttributeNames: { "#question": questionId, "#writes": "writes" },
      ExpressionAttributeValues: { ":choice": text(choice), ":one": number(1), ":max": number(MAX_WRITES) },
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    }))),
  };
}
