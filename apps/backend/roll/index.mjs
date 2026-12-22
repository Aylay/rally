// Rally — guardian of the base anchor.
// The loop is derived from the time by each client (modulo), so the server runs no clock:
// this function only guarantees that the anchor exists. baseStartedAt is FIXED: written
// once, never moved.
import { DynamoDBClient, GetItemCommand, PutItemCommand } from "@aws-sdk/client-dynamodb";

const ddb = new DynamoDBClient({});
const TABLE = process.env.TABLE_NAME;
const PK = process.env.MATCH_PK;
const SEED = {
  lastSequence: Number(process.env.LAST_SEQUENCE ?? 73),
  tickMs: Number(process.env.TICK_MS ?? 1500),
  pauseMs: Number(process.env.PAUSE_MS ?? 15000),
};

export const handler = async () => {
  const { Item } = await ddb.send(new GetItemCommand({ TableName: TABLE, Key: { pk: { S: PK } } }));
  if (Item) {
    console.log(JSON.stringify({ action: "ok", baseStartedAt: Number(Item.baseStartedAt?.N) }));
    return; // anchor present → nothing to do
  }
  // No anchor → seed a FIXED base: the first loop starts now.
  const now = Date.now();
  try {
    await ddb.send(new PutItemCommand({
      TableName: TABLE,
      Item: {
        pk: { S: PK },
        baseStartedAt: { N: String(now) },   // FIXED: the origin of time
        status: { S: "running" },
        lastSequence: { N: String(SEED.lastSequence) },
        tickMs: { N: String(SEED.tickMs) },
        pauseMs: { N: String(SEED.pauseMs) },
      },
      ConditionExpression: "attribute_not_exists(pk)", // idempotent: never overwrites an existing anchor
    }));
    console.log(JSON.stringify({ action: "seeded", baseStartedAt: now }));
  } catch (e) {
    if (e.name === "ConditionalCheckFailedException") console.log(JSON.stringify({ action: "raced-ok" }));
    else throw e;
  }
};
