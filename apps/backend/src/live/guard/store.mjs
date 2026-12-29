// The DynamoDB requests of the guard. `send(operation, input)` performs them, so that they can be tested without AWS.
import { attempt, number, read, text } from "../../ws/store.mjs";
import { AGENDA, keyOf, liveKey, matchIdOf, matchKey, readSeason, slugKey } from "../matches.mjs";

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

    /** `watch`: the matches that the guard looks at every minute, `[{ id, startAt }]`. */
    writeAgenda: ({ readAt, dueAt, watch }) => write("UpdateItem", {
      Key: keyOf(season, AGENDA),
      UpdateExpression: "SET readAt = :readAt, dueAt = :dueAt, failures = :failures, watch = :watch",
      ExpressionAttributeValues: {
        ":readAt": number(readAt), ":dueAt": number(dueAt), ":failures": number(0), ":watch": text(JSON.stringify(watch)),
      },
    }),

    /** Creates the live item of a made-up match, only if it does not exist yet. */
    writeScript: (id, script) => attempt(send("UpdateItem", {
      TableName: table,
      Key: keyOf(season, liveKey(id)),
      UpdateExpression: "SET #script = :script",
      ConditionExpression: "attribute_not_exists(#script)",
      ExpressionAttributeNames: { "#script": "script" },
      ExpressionAttributeValues: { ":script": text(JSON.stringify(script)) },
    })),

    /** The agenda of the made-up matches: it has no calendar to read. */
    writeWatch: (watch) => write("UpdateItem", {
      Key: keyOf(season, AGENDA), UpdateExpression: "SET watch = :watch", ExpressionAttributeValues: { ":watch": text(JSON.stringify(watch)) },
    }),

    async getLive(id) {
      const { Item } = await send("GetItem", { TableName: table, Key: keyOf(season, liveKey(id)), ConsistentRead: true });
      return read(Item);
    },

    /** Books the launch of a listener, only if nobody has done so since `live` was read, and the match is not over. */
    bookLaunch: (id, live, { launchId, launchedAt }) => attempt(send("UpdateItem", {
      TableName: table,
      Key: keyOf(season, liveKey(id)),
      UpdateExpression: "SET #launchId = :launchId, #launchedAt = :launchedAt",
      ConditionExpression: `attribute_not_exists(#endedAt) AND ${live?.launchedAt ? "#launchedAt = :before" : "attribute_not_exists(#launchedAt)"}`,
      ExpressionAttributeNames: { "#launchId": "launchId", "#launchedAt": "launchedAt", "#endedAt": "endedAt" },
      ExpressionAttributeValues: {
        ":launchId": text(launchId), ":launchedAt": number(launchedAt), ...(live?.launchedAt && { ":before": number(live.launchedAt) }),
      },
    })),
  };
}
