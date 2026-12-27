// Rally — WebSocket Lambda: presence, nicknames, picks, standings and campaign counters, for every route.
// This file only connects the room to AWS. The rules are in room.mjs, referee.mjs and campaign.mjs.
import {
  DynamoDBClient, DeleteItemCommand, GetItemCommand, PutItemCommand, QueryCommand, ScanCommand, UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import {
  ApiGatewayManagementApiClient, PostToConnectionCommand,
} from "@aws-sdk/client-apigatewaymanagementapi";
import { CAMPAIGN } from "../../../../packages/engine/src/index.ts";
import { createChannel } from "./channel.mjs";
import { createRoom } from "./room.mjs";
import { createStore } from "./store.mjs";

const env = process.env;
const ddb = new DynamoDBClient({});
const COMMANDS = {
  DeleteItem: DeleteItemCommand, GetItem: GetItemCommand, PutItem: PutItemCommand,
  Query: QueryCommand, Scan: ScanCommand, UpdateItem: UpdateItemCommand,
};

const handle = createRoom({
  store: createStore({
    send: (operation, input) => ddb.send(new COMMANDS[operation](input)),
    connectionsTable: env.CONNECTIONS_TABLE,
    namesTable: env.NAMES_TABLE,
    picksTable: env.PICKS_TABLE,
    stateTable: env.STATE_TABLE,
    statsTable: env.STATS_TABLE,
    matchPk: env.MATCH_PK,
  }),
  now: Date.now,
  campaign: CAMPAIGN,
  // A missing variable closes the room instead of opening it to everyone.
  config: {
    allowedOrigins: (env.ALLOWED_ORIGINS ?? "").split(",").filter(Boolean),
    maxConnections: Number(env.MAX_CONNECTIONS ?? 0),
  },
});

let api; // reused between events: an instance always serves the same API

export const handler = ({ requestContext, headers, body }) => {
  const { routeKey, connectionId, domainName, stage } = requestContext;
  // The endpoint is built from the event: an env variable would create a circular dependency.
  api ??= new ApiGatewayManagementApiClient({ endpoint: `https://${domainName}/${stage}` });
  const channel = createChannel((input) => api.send(new PostToConnectionCommand(input)));
  return handle({ route: routeKey, connectionId, headers, body }, channel);
};
