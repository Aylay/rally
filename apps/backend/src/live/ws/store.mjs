// The DynamoDB requests of the room. `send(operation, input)` performs them, so that they can be tested without AWS.
import { attempt, number, read, text, ttl } from "../../ws/store.mjs";
import { connectionKey, countPlayers, isValid, listConnections, listedKey, removeConnection } from "../connections.mjs";
import { keyOf, matchKey } from "../matches.mjs";
import { readLive, readPlayed } from "../played.mjs";
import { isExpired, readPlayers, readStandings, recordStandings } from "../standings.mjs";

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
    draw,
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
    /** AWS may take days to delete an expired item: for every reading, it no longer exists. */
    async getPlayer(matchId, playerId, now) {
      const { Item } = await send("GetItem", { TableName: playersTable, Key: playerKey(matchId, playerId), ConsistentRead: true });
      const player = read(Item);
      return isValid(player, now) ? player : undefined;
    },
    countPlayers: (matchId, now) => countPlayers(send, playersTable, matchId, now),

    getStandings: (matchId, now) => readStandings(send, playersTable, matchId, now),
    /** Ranks every player of the match, and records it. */
    async rankPlayers(matchId, played, now) {
      const players = await readPlayers(send, playersTable, matchId, now);
      return recordStandings({ send, table: playersTable, matchId, now, expiresAt: playersExpireAt }, played, players);
    },

    /**
     * Creates a player with their nickname, and gives them to the connection: all or nothing. Gives "added",
     * "taken", "full", "expired" when players are no longer kept, or "changed" when the player or the connection must
     * be read again.
     */
    async addPlayer({ matchId, connectionId, playerId, name, canonical, now }) {
      if (isExpired(playersExpireAt, now)) return "expired";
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

    /** Writes a choice and counts it, unless the player is gone or has reached MAX_WRITES. Never creates a player. */
    writePick: (matchId, playerId, questionId, choice, now) => insist(() => attempt(send("UpdateItem", {
      TableName: playersTable,
      Key: playerKey(matchId, playerId),
      UpdateExpression: "SET #question = :choice ADD #writes :one",
      ConditionExpression: "#writes < :max AND #expiresAt > :now",
      ExpressionAttributeNames: { "#question": questionId, "#writes": "writes", "#expiresAt": "expiresAt" },
      ExpressionAttributeValues: { ":choice": text(choice), ":one": number(1), ":max": number(MAX_WRITES), ":now": number(now / 1000) },
      ReturnValuesOnConditionCheckFailure: "ALL_OLD",
    }))),
  };
}
