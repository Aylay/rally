// Rally — Lambda that receives the messages of the feed. It has no public address: only an IAM
// right allows to call it. This file only connects ingest.mjs to AWS.
import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { createIngest } from "./ingest.mjs";
import { createFeedStore } from "./store.mjs";

const env = process.env;
const ddb = new DynamoDBClient({});
const COMMANDS = { GetItem: GetItemCommand, UpdateItem: UpdateItemCommand };

const handle = createIngest({
  store: createFeedStore({
    send: (operation, input) => ddb.send(new COMMANDS[operation](input)),
    feedTable: env.FEED_TABLE,
    stateTable: env.STATE_TABLE,
    matchPk: env.MATCH_PK,
  }),
  now: Date.now,
  isFeedOn: env.FEED_ENABLED === "true", // a missing variable refuses everything
});

export const handler = (input) => handle(input);
