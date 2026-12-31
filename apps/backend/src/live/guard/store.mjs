// The DynamoDB requests of the guard. `send(operation, input)` performs them, so that they can be tested without AWS.
import { attempt, number, read, text } from "../../ws/store.mjs";
import { createListenStore } from "../listen/store.mjs";
import { AGENDA, keyOf, liveKey, matchIdOf, matchKey, readMatches, slugKey, toMatch } from "../matches.mjs";
import { readPlayed } from "../played.mjs";
import { countPicks, rankPlayers, readPlayers, recordStandings } from "../standings.mjs";

// The table takes 50 writes per second. The start of each write is at least this far from the previous one.
const WRITE_GAP_MS = 25;

const TYPES = {
  round: number, roundName: text, home: text, away: text, venue: text, startAt: number, localTime: text, slug: text,
  follow: text, overlaps: text, postponedAt: number,
};
const FIELDS = Object.keys(TYPES);

export const hasChanged = (match, before) => FIELDS.some((field) => match[field] !== before?.[field]);

/** What is known of a check that was made. It says nothing of the match itself. */
const CHECK_FIELDS = ["triedAt", "tries", "lastTries", "checkedAt", "endedAt", "abandonedAt"];

const listOf = (value) => JSON.parse(value ?? "[]");

export function createGuardStore({ send, table, playsTable, playersTable, playersExpireAt, season, now, wait }) {
  let lastWriteAt = -Infinity;
  /** One write after the other, at a steady pace. */
  async function write(operation, input) {
    const early = lastWriteAt + WRITE_GAP_MS - now();
    if (early > 0) await wait(early);
    lastWriteAt = now();
    await send(operation, { TableName: table, ...input });
  }

  const listenStore = (id) => createListenStore({ send, matchesTable: table, playsTable, matchId: matchIdOf(season, id) });

  return {
    async getAgenda() {
      const { Item } = await send("GetItem", { TableName: table, Key: keyOf(season, AGENDA), ConsistentRead: true });
      const agenda = read(Item);
      return agenda && { ...agenda, watch: listOf(agenda.watch), settling: listOf(agenda.settling) };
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

    listMatches: () => readMatches(send, table, season, { ConsistentRead: true }),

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

    /**
     * `watch`: the matches that may have to be listened to. `settling`: those that are over, whose score is still to
     * be read again. The guard looks at both every minute, `[{ id, startAt }]`. `others`: numbers.
     */
    writeAgenda({ watch, settling, ...others }) {
      const names = Object.keys(others);
      const lists = { watch, ...(settling.length > 0 && { settling }) };
      return write("UpdateItem", {
        Key: keyOf(season, AGENDA),
        UpdateExpression: `SET ${[...names, ...Object.keys(lists)].map((name) => `${name} = :${name}`).join(", ")}`
          + (settling.length > 0 ? "" : " REMOVE settling"),
        ExpressionAttributeValues: Object.fromEntries([
          ...names.map((name) => [`:${name}`, number(others[name])]),
          ...Object.entries(lists).map(([name, list]) => [`:${name}`, text(JSON.stringify(list))]),
        ]),
      });
    },

    /** The source has refused a call: nobody calls it before `until`. */
    blockSource: (until) => write("UpdateItem", {
      Key: keyOf(season, AGENDA), UpdateExpression: "SET blockedUntil = :until", ExpressionAttributeValues: { ":until": number(until) },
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

    // ----- After the match -----
    async getMatch(id) {
      const { Item } = await send("GetItem", { TableName: table, Key: keyOf(season, matchKey(id)), ConsistentRead: true });
      return Item && toMatch(read(Item));
    },
    /** The match with its plays, or undefined until a listener has written it. */
    getPlayed: (id) => readPlayed({ send, matchesTable: table, playsTable, matchId: matchIdOf(season, id) }),
    load: (id) => listenStore(id).load(),
    save: async (id, draft) => {
      if (!await listenStore(id).save(draft)) throw Object.assign(new Error("the match was taken"), { name: "Replaced" });
    },

    /**
     * Takes the match before the source is called, from another guard and from a listener that would still be there:
     * neither can write it any more, nor take it back. Only if nothing has happened since `live` was read.
     */
    bookCheck(id, live, { runId, at, check }) {
      const counter = check === "last" ? "lastTries" : check === "first" ? "tries" : undefined;
      const sets = {
        runId: text(runId), launchId: text(runId), runUntil: number(0), triedAt: number(at),
        ...(counter && { [counter]: number((live?.[counter] ?? 0) + 1) }),
      };
      const known = ["triedAt", "endedAt"].filter((name) => live?.[name] !== undefined);
      const unknown = ["triedAt", "endedAt", "frozenAt"].filter((name) => !known.includes(name));
      const names = new Set([...Object.keys(sets), ...known, ...unknown]);
      return attempt(send("UpdateItem", {
        TableName: table,
        Key: keyOf(season, liveKey(id)),
        UpdateExpression: `SET ${Object.keys(sets).map((name) => `#${name} = :${name}`).join(", ")}`,
        ConditionExpression: [
          ...known.map((name) => `#${name} = :${name}Before`), ...unknown.map((name) => `attribute_not_exists(#${name})`),
        ].join(" AND "),
        ExpressionAttributeNames: Object.fromEntries([...names].map((name) => [`#${name}`, name])),
        ExpressionAttributeValues: Object.fromEntries([
          ...Object.entries(sets).map(([name, value]) => [`:${name}`, value]),
          ...known.map((name) => [`:${name}Before`, number(live[name])]),
        ]),
      }));
    },

    /** Writes what is known of a check, `{ name: time }`, without touching the match. */
    mark: (id, runId, fields) => write("UpdateItem", {
      Key: keyOf(season, liveKey(id)),
      UpdateExpression: `SET ${Object.keys(fields).map((name) => `#${name} = :${name}`).join(", ")}`,
      ConditionExpression: "#runId = :runId",
      ExpressionAttributeNames: Object.fromEntries(["runId", ...Object.keys(fields)].map((name) => [`#${name}`, name])),
      ExpressionAttributeValues: { ":runId": text(runId), ...Object.fromEntries(Object.entries(fields).map(([name, at]) => [`:${name}`, number(at)])) },
    }),

    /** The match is still to be played: whatever was said of its end is forgotten. */
    reopen: (id, live, runId = live.runId) => write("UpdateItem", {
      Key: keyOf(season, liveKey(id)),
      UpdateExpression: `SET #runUntil = :zero REMOVE ${CHECK_FIELDS.map((name) => `#${name}`).join(", ")}`,
      ConditionExpression: "#runId = :runId AND attribute_not_exists(#frozenAt)",
      ExpressionAttributeNames: Object.fromEntries(["runUntil", "runId", "frozenAt", ...CHECK_FIELDS].map((name) => [`#${name}`, name])),
      ExpressionAttributeValues: { ":zero": number(0), ":runId": text(runId) },
    }),

    /** A match that was put off: only its time changes, and it no longer has a result. */
    moveMatch({ id, ...match }) {
      const present = ["startAt", "localTime", "postponedAt"].filter((name) => match[name] !== undefined);
      return write("UpdateItem", {
        Key: keyOf(season, matchKey(id)),
        UpdateExpression: `SET ${present.map((name) => `#${name} = :${name}`).join(", ")} REMOVE #result, #resultRev`,
        ExpressionAttributeNames: Object.fromEntries([...present, "result", "resultRev"].map((name) => [`#${name}`, name])),
        ExpressionAttributeValues: Object.fromEntries(present.map((name) => [`:${name}`, TYPES[name](match[name])])),
      });
    },

    /** Ranks the players of a match and records it. Gives the match with `counts`: what stays without the players. */
    async rankPlayers(id, played) {
      const { rev, state, closed, plays, isAbandoned } = played;
      const matchId = matchIdOf(season, id);
      const players = await readPlayers(send, playersTable, matchId, now);
      const whole = { rev, state: { ...state, plays }, closed };
      await recordStandings({ send, table: playersTable, matchId, now, expiresAt: playersExpireAt }, whole, players);
      return { state, isAbandoned, counts: countPicks(rankPlayers(matchId, whole, players), players) };
    },

    /** `rev`: the revision of the match that gives this result. A late guard does not replace a more recent one. */
    writeResult: (id, rev, result) => attempt(send("UpdateItem", {
      TableName: table,
      Key: keyOf(season, matchKey(id)),
      UpdateExpression: "SET #result = :result, #resultRev = :rev",
      ConditionExpression: "attribute_not_exists(#resultRev) OR #resultRev <= :rev",
      ExpressionAttributeNames: { "#result": "result", "#resultRev": "resultRev" },
      ExpressionAttributeValues: { ":result": text(JSON.stringify(result)), ":rev": number(rev) },
    })),
  };
}
