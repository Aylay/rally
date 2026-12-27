// The daily counters of the campaign, as they are published.
// No AWS here: `send(operation, input)` performs the requests, and `now()` gives the time in ms.
import { readAll } from "../ws/store.mjs";

const CACHE_MS = 60_000;

export function createStats({ send, now, statsTable, campaignId }) {
  let cached; // { response, until }, for this instance

  return async function handle() {
    const at = now();
    if (cached && at < cached.until) return cached.response;

    // The sort key is the day: the items come from the oldest to the most recent.
    const items = await readAll(send, "Query", {
      TableName: statsTable,
      KeyConditionExpression: "campaignId = :campaignId",
      ExpressionAttributeValues: { ":campaignId": { S: campaignId } },
    });
    const days = items.map(({ day, views = 0, players = 0, entries = 0, correct = 0 }) =>
      ({ day, views, players, entries, correct }));
    const response = {
      statusCode: 200,
      headers: { "content-type": "application/json", "cache-control": `public, max-age=${CACHE_MS / 1000}` },
      body: JSON.stringify({ campaignId, days }),
    };
    cached = { response, until: at + CACHE_MS }; // a failure was thrown before: it is never kept
    return response;
  };
}
