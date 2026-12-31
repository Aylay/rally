// The DynamoDB requests of a listener. `send(operation, input)` performs them, so that they can be tested without AWS.
// The state of the match and the lease are one item: a single condition tells whether a listener may still write.
import { attempt, number, read, readAll, text } from "../../ws/store.mjs";
import { MAX_OPENS, keyOf, liveKey, matchKey, readPlays } from "../matches.mjs";

const TYPES = {
  state: text, closed: text, rev: number, phase: text, sourceAt: number, heardAt: number, clockAt: number, phaseAt: number,
  runUntil: number, endedAt: number, standingsRev: number, checkedAt: number, abandonedAt: number, frozenAt: number,
};
const namesOf = (...expressions) => Object.fromEntries([...expressions.join(" ").matchAll(/#(\w+)/g)].map(([name, field]) => [name, field]));

export function createListenStore({ send, matchesTable, playsTable, recordingsTable, matchId }) {
  const [season, id] = matchId.split("-");
  const Key = keyOf(season, liveKey(id));
  const playKey = (n) => ({ matchId: text(matchId), n: number(n) });

  const updateOf = (UpdateExpression, ConditionExpression, ExpressionAttributeValues) => ({
    TableName: matchesTable, Key, UpdateExpression,
    ...(ConditionExpression && { ConditionExpression }),
    ExpressionAttributeNames: namesOf(UpdateExpression, ConditionExpression),
    ExpressionAttributeValues,
  });

  return {
    /**
     * Replaces the identifier given by the guard with `runId`. The same call delivered twice finds that it is
     * gone. A second try of the same listener is accepted: the first answer may have been lost.
     */
    async claim(launchId, runId) {
      const { ok, previous } = await attempt(send("UpdateItem", {
        ...updateOf("SET #launchId = :runId", "#launchId = :launchId OR #launchId = :runId", {
          ":launchId": text(launchId), ":runId": text(runId),
        }),
        ReturnValues: "ALL_NEW",
      }));
      return { ok, live: previous };
    },

    /** Takes the lease from whoever holds it, unless another listener was launched since. */
    take: (runId, now, until) => attempt(send("UpdateItem", updateOf(
      "SET #runId = :runId, #runSince = :now, #runUntil = :until",
      "#launchId = :runId AND attribute_not_exists(#endedAt)",
      { ":runId": text(runId), ":now": number(now), ":until": number(until) },
    ))),

    /** The match as it is written: the live item and its plays, in the order of their numbers. */
    async load() {
      const { Item } = await send("GetItem", { TableName: matchesTable, Key, ConsistentRead: true });
      return { live: read(Item), plays: await readPlays(send, playsTable, matchId) };
    },

    /** The match as it is in the calendar. */
    async loadMatch() {
      const { Item } = await send("GetItem", { TableName: matchesTable, Key: keyOf(season, matchKey(id)) });
      return read(Item);
    },

    /** What the listeners of the match have recorded, in the order of the numbers. */
    loadRecording: () => readAll(send, "Query", {
      TableName: recordingsTable, KeyConditionExpression: "runId = :runId", ExpressionAttributeValues: { ":runId": text(matchId) },
    }),

    /** Counts an opening before it is made. Gives the reason why it is not allowed, if any. */
    async bookOpening(now) {
      const { ok, current } = await attempt(send("UpdateItem", {
        ...updateOf(
          "ADD #opens :one",
          "(attribute_not_exists(#opens) OR #opens < :max) AND (attribute_not_exists(#blockedUntil) OR #blockedUntil <= :now)",
          { ":one": number(1), ":max": number(MAX_OPENS), ":now": number(now) },
        ),
        ReturnValuesOnConditionCheckFailure: "ALL_OLD",
      }));
      if (ok) return undefined;
      return current?.opens >= MAX_OPENS ? "too-many-openings" : "blocked";
    },

    /** Nobody calls the source for this match before `until`. */
    block: (until) => send("UpdateItem", updateOf("SET #blockedUntil = :until", undefined, { ":until": number(until) })),

    /**
     * Writes the match and its changed plays, `[n, play | null]`, all or nothing. False when the lease is
     * lost. `rev` is new for each try: an old write that arrives late is refused. `removed`: names of fields.
     */
    async save({ runId, rev, fields, plays, removed = [] }) {
      const values = Object.entries({ ...fields, rev }).filter(([, value]) => value !== undefined);
      const update = updateOf(
        `SET ${values.map(([name]) => `#${name} = :${name}`).join(", ")}`
          + (removed.length > 0 ? ` REMOVE ${removed.map((name) => `#${name}`).join(", ")}` : ""),
        "#runId = :runId AND (attribute_not_exists(#rev) OR #rev < :rev)",
        { ...Object.fromEntries(values.map(([name, value]) => [`:${name}`, TYPES[name](value)])), ":runId": text(runId) },
      );
      if (plays.length === 0) return (await attempt(send("UpdateItem", update))).ok;

      const toWrite = ([n, play]) => {
        if (!play) return { Delete: { TableName: playsTable, Key: playKey(n) } };
        const { side, kind, from, to, receivedAt } = play;
        return { Put: { TableName: playsTable, Item: {
          ...playKey(n), side: text(side), kind: text(kind), from: text(JSON.stringify(from)), to: text(JSON.stringify(to)),
          receivedAt: number(receivedAt),
        } } };
      };
      try {
        await send("TransactWriteItems", { TransactItems: [{ Update: update }, ...plays.map(toWrite)] });
        return true;
      } catch (e) {
        // A transaction is also cancelled by a conflict or by the limits of the table: only a condition says that the lease is lost.
        if (e.name === "TransactionCanceledException" && e.CancellationReasons?.some(({ Code }) => Code === "ConditionalCheckFailed")) return false;
        throw e;
      }
    },
  };
}
