// Rally — Lambda that listens to a football match, started by rally-live-guard. Called by hand with
// `{ "probe": true }`, it asks the source whether it answers a server hosted on AWS.
// It has no public address and no schedule. This file only connects listen.mjs and probe.mjs to AWS.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  DynamoDBClient, GetItemCommand, QueryCommand, TransactWriteItemsCommand, UpdateItemCommand,
} from "@aws-sdk/client-dynamodb";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { within } from "../source.mjs";
import { createListen, isLaunch } from "./listen.mjs";
import { createProbe } from "./probe.mjs";

// The SDK has no time limit of its own: a dead connection would hold the function until its timeout.
const AWS_LIMIT_MS = 5_000;

const env = process.env;
// One try: the listener decides what is sent again. The SDK would send the same `rev` a second time, which is
// refused when the first answer was lost, as if the lease had been taken by another one.
const ddb = new DynamoDBClient({ maxAttempts: 1 });
const ssm = new SSMClient({});
const COMMANDS = {
  GetItem: GetItemCommand, Query: QueryCommand, TransactWriteItems: TransactWriteItemsCommand, UpdateItem: UpdateItemCommand,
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

const listen = createListen({
  isLiveEnabled: env.LIVE_ENABLED === "true", // missing: off
  // `within` leaves no timer behind.
  send: (operation, input) => within(AWS_LIMIT_MS, (abortSignal) => ddb.send(new COMMANDS[operation](input), { abortSignal })),
  matchesTable: env.MATCHES_TABLE,
  playsTable: env.PLAYS_TABLE,
  readContact: () => within(AWS_LIMIT_MS, readContact),
  fetch,
  now: Date.now,
  wait: (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {}), // aborted: the wait is over
  newId: randomUUID,
  eventsUrl: (id) => `https://sse.squiggle.com.au/events/${id}`,
  quarterCloseLeadMs: Number(env.QUARTER_CLOSE_LEAD_MS ?? 0),
});

export const handler = (event) => (event?.probe !== true && isLaunch(event) ? listen(event) : probe(event));
