// Rally — WebSocket Lambda of the football matches: the room of a match, its players and their picks, for every route.
// This file only connects the room to AWS. The rules are in room.mjs and referee.mjs.
import { randomInt } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DeleteItemCommand, DynamoDBClient, GetItemCommand, PutItemCommand, QueryCommand, TransactWriteItemsCommand, UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import { createRoom } from "./room.mjs";
import { createStore } from "./store.mjs";

const env = process.env;
const ddb = new DynamoDBClient({});
const COMMANDS = {
  DeleteItem: DeleteItemCommand, GetItem: GetItemCommand, PutItem: PutItemCommand, Query: QueryCommand,
  TransactWriteItems: TransactWriteItemsCommand, UpdateItem: UpdateItemCommand,
};
const wait = (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {}); // aborted: the wait is over

const handle = createRoom({
  store: createStore({
    send: (operation, input) => ddb.send(new COMMANDS[operation](input)),
    wait,
    draw: (max) => randomInt(max),
    matchesTable: env.MATCHES_TABLE,
    playsTable: env.PLAYS_TABLE,
    playersTable: env.PLAYERS_TABLE,
    connectionsTable: env.CONNECTIONS_TABLE,
    playersExpireAt: Number(env.PLAYERS_EXPIRE_AT),
  }),
  now: Date.now,
  wait,
  // A missing variable closes the room instead of opening it to everyone.
  config: {
    allowedOrigins: (env.ALLOWED_ORIGINS ?? "").split(",").filter(Boolean),
    maxConnections: Number(env.MAX_CONNECTIONS ?? 0),
    isLiveEnabled: env.LIVE_ENABLED === "true",
    isPreview: env.IS_PREVIEW === "true",
  },
});

let api; // reused between events: an instance always serves the same API

export const handler = ({ requestContext, headers, queryStringParameters, body }) => {
  const { routeKey, connectionId, domainName, stage } = requestContext;
  // The endpoint is built from the event: an env variable would create a circular dependency.
  api ??= new ApiGatewayManagementApiClient({ endpoint: `https://${domainName}/${stage}` });
  const post = (input, abortSignal) => api.send(new PostToConnectionCommand(input), { abortSignal });
  return handle({ route: routeKey, connectionId, headers, query: queryStringParameters, body }, post);
};
