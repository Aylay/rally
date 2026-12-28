// The lease of the feed: a single item, which says who sends and when a visitor was last active.
// rally-ws takes it, rally-feed keeps it. `send(operation, input)` performs the requests.
import { attempt, number, read, text } from "../ws/store.mjs";

export const LEASE_MS = 20_000;     // twice the time between two renewals
export const IDLE_MS = 15 * 60_000; // without an active visitor for this long, nothing is sent

const NAMES = { "#runId": "runId", "#until": "until", "#activeAt": "activeAt" }; // UNTIL is a reserved word

export function createLease({ send, stateTable, leasePk }) {
  // DynamoDB refuses a name that no expression uses: only those of the request are given.
  const update = (UpdateExpression, values, ConditionExpression) => attempt(send("UpdateItem", {
    TableName: stateTable,
    Key: { pk: text(leasePk) },
    UpdateExpression,
    ...(ConditionExpression && { ConditionExpression }),
    ExpressionAttributeNames: Object.fromEntries(Object.entries(NAMES)
      .filter(([name]) => `${UpdateExpression} ${ConditionExpression}`.includes(name))),
    ExpressionAttributeValues: values,
    ReturnValues: "ALL_OLD",
  }));

  return {
    /** `{ runId, until, activeAt }`, or undefined before the first visitor. */
    async get() {
      const { Item } = await send("GetItem", { TableName: stateTable, Key: { pk: text(leasePk) }, ConsistentRead: true });
      return read(Item);
    },

    /** Notes that a visitor is active. */
    noteActivity: (now) => update("SET #activeAt = :now", { ":now": number(now) }),

    /** Takes the lease, only if nobody holds it. */
    take: (runId, now) => update(
      "SET #runId = :runId, #until = :until",
      { ":runId": text(runId), ":until": number(now + LEASE_MS), ":now": number(now) },
      "attribute_not_exists(#until) OR #until < :now",
    ),

    /** Starts a run under its own id. The same call delivered twice finds that `given` is gone. */
    start: (given, runId, now) => update(
      "SET #runId = :runId, #until = :until",
      { ":given": text(given), ":runId": text(runId), ":until": number(now + LEASE_MS) },
      "#runId = :given",
    ),

    /** Keeps the lease. Gives the item in `previous`, whose `activeAt` does not change here. */
    renew: (runId, now) => update(
      "SET #until = :until", { ":until": number(now + LEASE_MS), ":runId": text(runId) }, "#runId = :runId",
    ),

    /** Gives the lease back, so that the next visitor does not wait for its end. */
    release: (runId) => update("SET #until = :until", { ":until": number(0), ":runId": text(runId) }, "#runId = :runId"),
  };
}
