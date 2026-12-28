// Rally — Lambda that receives the messages of the feed, keeps them, then sends them to the room. It has no
// public address: only an IAM right allows to call it. This file only connects ingest.mjs to AWS.
import {
  ApiGatewayManagementApiClient, PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { DynamoDBClient, GetItemCommand, ScanCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { createChannel } from "../ws/channel.mjs";
import { createBroadcast } from "./broadcast.mjs";
import { createIngest } from "./ingest.mjs";
import { createFeedStore } from "./store.mjs";

// For each request to the room: neither a stuck connection nor a stuck table may delay the match, or
// make the call fail at the timeout of the function.
const ROOM_LIMIT_MS = 2_000;
const limited = () => ({ abortSignal: AbortSignal.timeout(ROOM_LIMIT_MS) });

const env = process.env;
const ddb = new DynamoDBClient({});
const api = new ApiGatewayManagementApiClient({ endpoint: env.API_ENDPOINT });
const COMMANDS = { GetItem: GetItemCommand, Scan: ScanCommand, UpdateItem: UpdateItemCommand };

const handle = createIngest({
  store: createFeedStore({
    send: (operation, input) => ddb.send(new COMMANDS[operation](input)),
    feedTable: env.FEED_TABLE,
    stateTable: env.STATE_TABLE,
    matchPk: env.MATCH_PK,
  }),
  broadcast: createBroadcast({
    send: (operation, input) => ddb.send(new COMMANDS[operation](input), limited()),
    connectionsTable: env.CONNECTIONS_TABLE,
    channel: createChannel((input) => api.send(new PostToConnectionCommand(input), limited())),
  }),
  now: Date.now,
  isFeedOn: env.FEED_ENABLED === "true", // a missing variable refuses everything
});

export const handler = (input) => handle(input);
