// The items of RallyMatches, as the guard and the listener write them and as the public address reads them.
import { number, readAll, text } from "../ws/store.mjs";

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
export const AGENDA = "agenda";
export const MAX_OPENS = 120; // connections to the source for one match, all listeners together

export const matchIdOf = (season, id) => `${season}-${id}`;
export const matchKey = (id) => `match#${id}`;
export const liveKey = (id) => `live#${id}`; // the match as it is listened to, and the lease of its listener
export const slugKey = (slug) => `slug#${slug}`;
export const keyOf = (season, sk) => ({ season: number(season), sk: text(sk) });

const isMatch = ({ sk }) => sk.startsWith("match#");
/** By time, then by identifier. */
export const byStart = (a, b) => a.startAt - b.startAt || a.id - b.id;
/** A match as a plain object, with the number that the source gives it. */
export const toMatch = (item) => ({ ...item, id: Number(item.sk.slice("match#".length)) });

/** The agenda and the matches of a season, in one request that also meets the live items: the addresses come after them. */
export async function readSeason(send, table, season, options) {
  const items = await readAll(send, "Query", {
    TableName: table,
    KeyConditionExpression: "season = :season AND sk < :addresses",
    ExpressionAttributeValues: { ":season": number(season), ":addresses": text("slug#") },
    ...options,
  });
  return { agenda: items.find(({ sk }) => sk === AGENDA), matches: items.filter(isMatch).map(toMatch) };
}
