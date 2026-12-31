// The items of RallyLiveConnections. A connection has two: one in the list of its match, and one that tells its
// match and its player. The first one is all that a message to the room needs.
import { read, readAll, text } from "../ws/store.mjs";
import { matchKey } from "./matches.mjs";

/** The key in the list of the match. `matchId`: with its season, so that two matches never share a list. */
export const listedKey = (matchId, connectionId) => ({ pk: text(matchKey(matchId)), sk: text(connectionId) });
export const connectionKey = (connectionId) => ({ pk: text(`connection#${connectionId}`), sk: text("match") });

/** AWS may take days to delete an expired item: it no longer counts. */
export const isValid = (item, now) => item !== undefined && item.expiresAt * 1000 > now;

/** The identifiers of the connections of a match. */
export async function listConnections(send, table, matchId, now) {
  const items = await readAll(send, "Query", {
    TableName: table, KeyConditionExpression: "pk = :match", ExpressionAttributeValues: { ":match": text(matchKey(matchId)) },
    ConsistentRead: true,
  });
  return items.filter((item) => isValid(item, now)).map(({ sk }) => sk);
}

/** `{ players, expiresAt }`: the number of players of a match, or undefined without any, or once they are gone. */
export async function readCount(send, table, matchId, now) {
  const { Item } = await send("GetItem", { TableName: table, Key: { matchId: text(matchId), sk: text("count") }, ConsistentRead: true });
  const item = read(Item);
  return isValid(item, now) ? item : undefined;
}
export const countPlayers = async (...args) => (await readCount(...args))?.players ?? 0;

/** Forgets a connection. It may be called twice, or for a connection that is already gone. */
export const removeConnection = (send, table, matchId, connectionId) => Promise.all(
  [listedKey(matchId, connectionId), connectionKey(connectionId)].map((Key) => send("DeleteItem", { TableName: table, Key })),
);
