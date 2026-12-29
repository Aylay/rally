// Rally — public endpoint (GET) that publishes the calendar of the football season and the score of its matches.
// Read-only: its only rights are dynamodb:GetItem and dynamodb:Query. This file only connects read.mjs to AWS.
import { DynamoDBClient, GetItemCommand, QueryCommand } from "@aws-sdk/client-dynamodb";
import { createRead } from "./read.mjs";

const env = process.env;
const ddb = new DynamoDBClient({});
const COMMANDS = { GetItem: GetItemCommand, Query: QueryCommand };

const handle = createRead({
  send: (operation, input) => ddb.send(new COMMANDS[operation](input)),
  now: Date.now,
  table: env.MATCHES_TABLE,
  season: Number(env.SEASON),
  playsTable: env.PLAYS_TABLE,
  isPreview: env.IS_PREVIEW === "true", // missing: production
  isLiveEnabled: env.LIVE_ENABLED === "true", // missing: off
});

export const handler = (event) => handle({ method: event.requestContext.http.method, query: event.queryStringParameters });
