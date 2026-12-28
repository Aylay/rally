// Rally — public endpoint (GET) that publishes the base anchor.
// The client fetches it ONCE on load, then derives everything locally.
// serverNow lets the client compute its clock offset, so that everyone sees the same
// moment even if their machine clock is wrong. Read-only: its only right is dynamodb:GetItem.
import { DynamoDBClient, GetItemCommand } from "@aws-sdk/client-dynamodb";

const ddb = new DynamoDBClient({});
const TABLE = process.env.TABLE_NAME;
const PK = process.env.MATCH_PK;
const IS_FEED_ON = process.env.FEED_ENABLED === "true"; // missing: off

export const handler = async () => {
  const { Item } = await ddb.send(new GetItemCommand({ TableName: TABLE, Key: { pk: { S: PK } } }));
  if (!Item) return resp(503, { error: "anchor-not-ready" });

  return resp(200, {
    matchId: PK.replace("match#", ""),
    baseStartedAt: Number(Item.baseStartedAt.N),  // origin of time
    lastSequence: Number(Item.lastSequence.N),
    tickMs: Number(Item.tickMs.N),
    pauseMs: Number(Item.pauseMs.N),
    halfTimeMs: Number(Item.halfTimeMs?.N ?? 0),  // missing: no half-time
    status: Item.status.S,
    isFeedOn: IS_FEED_ON,
    serverNow: Date.now(),                          // for the client's clock offset
  });
};

function resp(statusCode, body) {
  return {
    statusCode,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify(body),
  };
}
