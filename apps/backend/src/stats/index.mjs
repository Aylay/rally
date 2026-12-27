// Rally — public endpoint (GET) that publishes the daily counters of the campaign.
// Read-only: its only right is dynamodb:Query. This file only connects stats.mjs to AWS.
import { DynamoDBClient, QueryCommand } from "@aws-sdk/client-dynamodb";
import { CAMPAIGN } from "../../../../packages/engine/src/index.ts";
import { createStats } from "./stats.mjs";

const ddb = new DynamoDBClient({});
const COMMANDS = { Query: QueryCommand };

const handle = createStats({
  send: (operation, input) => ddb.send(new COMMANDS[operation](input)),
  now: Date.now,
  statsTable: process.env.TABLE_NAME,
  campaignId: CAMPAIGN.id,
});

export const handler = () => handle();
