// Rally — Lambda that keeps the calendar of the football season, starts rally-live-listen when a match is played, and
// reads its score again once it is over.
// Started every minute, it has no public address. On the preview, called by hand with `{ "script": 1, "speed": 10 }`,
// it starts a made-up match.
// This file only connects guard.mjs to AWS.
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import {
  DynamoDBClient, GetItemCommand, PutItemCommand, QueryCommand, TransactWriteItemsCommand, UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { createGuard } from "./guard.mjs";

// The SDK has no time limit of its own: a dead connection would hold the guard until its timeout.
const AWS_LIMIT_MS = 5_000;

const env = process.env;
const ddb = new DynamoDBClient({});
const lambda = new LambdaClient({});
const ssm = new SSMClient({});
const COMMANDS = {
  GetItem: GetItemCommand, PutItem: PutItemCommand, Query: QueryCommand, TransactWriteItems: TransactWriteItemsCommand,
  UpdateItem: UpdateItemCommand,
};
const limit = () => ({ abortSignal: AbortSignal.timeout(AWS_LIMIT_MS) });

const guard = createGuard({
  isPreview: env.IS_PREVIEW === "true", // missing: production
  isLiveEnabled: env.LIVE_ENABLED === "true", // missing: off
  send: (operation, input) => ddb.send(new COMMANDS[operation](input), limit()),
  table: env.MATCHES_TABLE,
  playsTable: env.PLAYS_TABLE,
  playersTable: env.PLAYERS_TABLE,
  playersExpireAt: Number(env.PLAYERS_EXPIRE_AT),
  season: Number(env.SEASON),
  readContact: async () => (await ssm.send(new GetParameterCommand({ Name: env.CONTACT_PARAMETER }), limit())).Parameter?.Value,
  fetch,
  now: Date.now,
  wait,
  newId: randomUUID,
  // "Event": the answer comes as soon as the call is queued.
  startListener: (launch) => lambda.send(new InvokeCommand({
    FunctionName: env.LISTEN_FUNCTION, InvocationType: "Event", Payload: JSON.stringify(launch),
  }), limit()),
  calendarUrl: `https://api.squiggle.com.au/?q=games;year=${env.SEASON};complete=!100`,
  gameUrl: (id) => `https://api.squiggle.com.au/?q=games;game=${id}`,
  calendarLimitMs: 15_000,
});

export const handler = (event) => guard(event);
