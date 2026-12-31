// Rally — Lambda that listens to a football match, started by rally-live-guard. Called by hand with
// `{ "probe": true }`, it asks the source whether it answers a server hosted on AWS. On the preview, called with
// `{ "recording": "2027-40308" }`, it replays what it has recorded of a match.
// It has no public address and no schedule. This file only connects listen.mjs, probe.mjs and replay.mjs to AWS.
import { randomInt, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DeleteItemCommand, DynamoDBClient, GetItemCommand, PutItemCommand, QueryCommand, TransactWriteItemsCommand, UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { ApiGatewayManagementApiClient, PostToConnectionCommand } from "@aws-sdk/client-apigatewaymanagementapi";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { within } from "../source.mjs";
import { createListen, isLaunch } from "./listen.mjs";
import { createProbe } from "./probe.mjs";
import { createReplay } from "./replay.mjs";

// The SDK has no time limit of its own: a dead connection would hold the function until its timeout.
const AWS_LIMIT_MS = 5_000;

const env = process.env;
// One try: the listener decides what is sent again. The SDK would send the same `rev` a second time, which is
// refused when the first answer was lost, as if the lease had been taken by another one.
const ddb = new DynamoDBClient({ maxAttempts: 1 });
const ssm = new SSMClient({});
const api = new ApiGatewayManagementApiClient({ endpoint: env.ROOM_ENDPOINT });
const COMMANDS = {
  DeleteItem: DeleteItemCommand, GetItem: GetItemCommand, PutItem: PutItemCommand, Query: QueryCommand,
  TransactWriteItems: TransactWriteItemsCommand, UpdateItem: UpdateItemCommand,
};
const readContact = async (abortSignal) =>
  (await ssm.send(new GetParameterCommand({ Name: env.CONTACT_PARAMETER }), { abortSignal })).Parameter?.Value;

const probe = createProbe({
  readContact: () => readContact(AbortSignal.timeout(AWS_LIMIT_MS)),
  fetch,
  now: Date.now,
  calendarUrl: `https://api.squiggle.com.au/?q=games;year=${env.SEASON};complete=!100`,
  testUrl: "https://sse.squiggle.com.au/test",
  calendarLimitMs: 15_000,
  listenMs: 60_000,
});

const stack = {
  isPreview: env.IS_PREVIEW === "true", // missing: production
  // `within` leaves no timer behind.
  send: (operation, input) => within(AWS_LIMIT_MS, (abortSignal) => ddb.send(new COMMANDS[operation](input), { abortSignal })),
  matchesTable: env.MATCHES_TABLE,
  playsTable: env.PLAYS_TABLE,
  recordingsTable: env.RECORDINGS_TABLE,
  quarterCloseLeadMs: Number(env.QUARTER_CLOSE_LEAD_MS ?? 0),
};

const replay = createReplay(stack);

const listen = createListen({
  ...stack,
  isLiveEnabled: env.LIVE_ENABLED === "true", // missing: off
  readContact: () => within(AWS_LIMIT_MS, readContact),
  playersTable: env.PLAYERS_TABLE,
  playersExpireAt: Number(env.PLAYERS_EXPIRE_AT),
  connectionsTable: env.CONNECTIONS_TABLE,
  post: (input, abortSignal) => api.send(new PostToConnectionCommand(input), { abortSignal }),
  fetch,
  now: Date.now,
  wait: (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {}), // aborted: the wait is over
  newId: randomUUID,
  eventsUrl: (id) => `https://sse.squiggle.com.au/events/${id}`,
  recordingsExpireAt: Number(env.RECORDINGS_EXPIRE_AT),
  draw: () => randomInt(1000),
});

export async function handler(event) {
  if (event?.probe === true) return probe(event);
  if (event?.recording !== undefined) return replay(event);
  return isLaunch(event) ? listen(event) : probe(event);
}
