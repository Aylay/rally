// The DynamoDB requests of the guard. `send(operation, input)` performs them, so that they can be tested without AWS.
import { attempt, number, read, text } from "../../ws/store.mjs";
import { AGENDA, keyOf, matchIdOf, matchKey, readSeason, slugKey } from "../matches.mjs";

// The table takes 50 writes per second. The start of each write is at least this far from the previous one.
const WRITE_GAP_MS = 25;

const TYPES = {
  round: number, roundName: text, home: text, away: text, venue: text, startAt: number, localTime: text, slug: text,
  follow: text, overlaps: text,
};
const FIELDS = Object.keys(TYPES);

export const hasChanged = (match, before) => FIELDS.some((field) => match[field] !== before?.[field]);

export function createGuardStore({ send, table, season, now, wait }) {
  let lastWriteAt = -Infinity;
  /** One write after the other, at a steady pace. */
  async function write(operation, input) {
    const early = lastWriteAt + WRITE_GAP_MS - now();
    if (early > 0) await wait(early);
    lastWriteAt = now();
    await send(operation, { TableName: table, ...input });
  }

  return {
    async getAgenda() {
      const { Item } = await send("GetItem", { TableName: table, Key: keyOf(season, AGENDA), ConsistentRead: true });
      return read(Item);
    },

    /** Moves the next reading, only if nobody has moved it since `agenda` was read. */
    reserve: (agenda, { dueAt, failures }) => attempt(send("UpdateItem", {
      TableName: table,
      Key: keyOf(season, AGENDA),
      UpdateExpression: "SET dueAt = :dueAt, failures = :failures",
      ConditionExpression: agenda ? "dueAt = :before" : "attribute_not_exists(dueAt)",
      ExpressionAttributeValues: {
        ":dueAt": number(dueAt), ":failures": number(failures), ...(agenda && { ":before": number(agenda.dueAt) }),
      },
    })),

    listMatches: async () => (await readSeason(send, table, season, { ConsistentRead: true })).matches,

    /** The address leads to the match, and keeps doing so when the match moves to another date. */
    writeSlug: ({ slug, id }) => write("PutItem", {
      Item: { ...keyOf(season, slugKey(slug)), matchId: text(matchIdOf(season, id)) },
    }),

    /** Only writes the fields of the calendar: the match may have others, which are kept. */
    writeMatch(match) {
      const present = FIELDS.filter((field) => match[field] !== undefined);
      const missing = FIELDS.filter((field) => match[field] === undefined);
      return write("UpdateItem", {
        Key: keyOf(season, matchKey(match.id)),
        UpdateExpression: `SET ${present.map((field) => `#${field} = :${field}`).join(", ")}`
          + (missing.length ? ` REMOVE ${missing.map((field) => `#${field}`).join(", ")}` : ""),
        ExpressionAttributeNames: Object.fromEntries(FIELDS.map((field) => [`#${field}`, field])),
        ExpressionAttributeValues: Object.fromEntries(present.map((field) => [`:${field}`, TYPES[field](match[field])])),
      });
    },

    writeAgenda: ({ readAt, dueAt }) => write("UpdateItem", {
      Key: keyOf(season, AGENDA),
      UpdateExpression: "SET readAt = :readAt, dueAt = :dueAt, failures = :failures",
      ExpressionAttributeValues: { ":readAt": number(readAt), ":dueAt": number(dueAt), ":failures": number(0) },
    }),
  };
}
