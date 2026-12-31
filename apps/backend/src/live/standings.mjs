// The leaderboard of a match: one item beside its players, that the listener, the room and the guard write in the same
// way. The points come from the engine, each time from the whole match: no right answer is ever stored.
import { FOOTBALL_QUESTIONS, computeFootballStandings } from "../../../../packages/engine/src/index.ts";
import { attempt, number, read, readAll, text } from "../ws/store.mjs";
import { isValid } from "./connections.mjs";

const keyOf = (matchId) => ({ matchId: text(matchId), sk: text("standings") });

/** `{ questionId: choice }`, from the item of a player. */
export const picksOf = (player) =>
  Object.fromEntries(FOOTBALL_QUESTIONS.filter(({ id }) => player[id] !== undefined).map(({ id }) => [id, player[id]]));

/** Whether the players of a match are gone. `expiresAt`: in seconds, like the items. */
export const isExpired = (expiresAt, now) => now >= expiresAt * 1000;

/** Every player of a match. */
export async function readPlayers(send, table, matchId, now) {
  const items = await readAll(send, "Query", {
    TableName: table, KeyConditionExpression: "matchId = :matchId AND begins_with(sk, :players)",
    ExpressionAttributeValues: { ":matchId": text(matchId), ":players": text("player#") }, ConsistentRead: true,
  });
  return items.filter((item) => isValid(item, now()));
}

/** The leaderboard at a revision of the match. The rows have no identifier: a nickname is unique in a match. */
export function rankPlayers(matchId, { rev, state, closed }, players) {
  const picks = Object.fromEntries(players.map((player) => [player.name, picksOf(player)]));
  const rows = computeFootballStandings({ matchId, state, closed, picks })
    .map(({ rank, name, isBot, points, correct, total }) => ({ rank, name, isBot, points, correct, total }));
  return { rev, players: players.length, rows };
}

/** What stays of a match without its players: how many they were, their picks and the right ones. */
export function countPicks({ rows }, players) {
  const picks = players.reduce((sum, player) => sum + Object.keys(picksOf(player)).length, 0);
  const correct = rows.reduce((sum, row) => sum + (row.isBot ? 0 : row.correct), 0);
  return { players: players.length, picks, correct };
}

/** The leaderboard as it is recorded, or undefined. `expiresAt` tells until when it may be shown. */
export async function readStandings(send, table, matchId, now, options = { ConsistentRead: true }) {
  const { Item } = await send("GetItem", { TableName: table, Key: keyOf(matchId), ...options });
  const item = read(Item);
  if (!isValid(item, now())) return undefined;
  return { rev: item.rev, players: item.players, rows: JSON.parse(item.rows), expiresAt: item.expiresAt };
}

/** Never replaces a more recent one, nor one with more players. False when it was refused: it is not an error. */
export const writeStandings = async (send, table, matchId, { rev, players, rows }, expiresAt) => (await attempt(send("PutItem", {
  TableName: table,
  Item: { ...keyOf(matchId), rev: number(rev), players: number(players), rows: text(JSON.stringify(rows)), expiresAt: number(expiresAt) },
  ConditionExpression: "attribute_not_exists(#rev) OR #rev < :rev OR (#rev = :rev AND #players <= :players)",
  ExpressionAttributeNames: { "#rev": "rev", "#players": "players" },
  ExpressionAttributeValues: { ":rev": number(rev), ":players": number(players) },
}))).ok;

/**
 * Ranks the players and records it. Gives what was recorded: a more recent one than ours, if there is.
 * Once the players are gone, nothing is recorded and only the CPU players are left.
 */
export async function recordStandings({ send, table, matchId, now, expiresAt }, played, players) {
  const ranked = { ...rankPlayers(matchId, played, players), expiresAt };
  if (isExpired(expiresAt, now()) || await writeStandings(send, table, matchId, ranked, expiresAt)) return ranked;
  return await readStandings(send, table, matchId, now) ?? ranked;
}

/** The message to the room, or undefined when it names players who are gone since it was made. */
export const messageOf = ({ rev, players, rows, expiresAt }, now) =>
  (players > 0 && isExpired(expiresAt, now) ? undefined : { type: "standings", rev, rows });
