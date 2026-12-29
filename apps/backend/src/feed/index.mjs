// Rally — Lambda that sends the simulated feed. It has no public address, and rally-ws starts it.
// It never calls itself. This file only connects emitter.mjs to AWS.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { DynamoDBClient, GetItemCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { createDeliver } from "./deliver.mjs";
import { createEmitter } from "./emitter.mjs";
import { createLease } from "./lease.mjs";
import { createAnchorStore } from "./store.mjs";

// The SDK has no time limit of its own: a dead connection would hold the run until its timeout.
const TABLE_LIMIT_MS = 5_000;
const CALL_LIMIT_MS = 12_000; // longer than the timeout of rally-ingest

const env = process.env;
const ddb = new DynamoDBClient({});
const lambda = new LambdaClient({ maxAttempts: 1 }); // the emitter decides what is sent again
const COMMANDS = { GetItem: GetItemCommand, UpdateItem: UpdateItemCommand };
const send = (operation, input) => ddb.send(new COMMANDS[operation](input), { abortSignal: AbortSignal.timeout(TABLE_LIMIT_MS) });

const run = createEmitter({
  store: createAnchorStore({ send, stateTable: env.STATE_TABLE, matchPk: env.MATCH_PK }),
  lease: createLease({ send, stateTable: env.STATE_TABLE, leasePk: env.LEASE_PK }),
  now: Date.now,
  wait: (ms, signal) => sleep(ms, undefined, { signal }).catch(() => {}), // aborted: the wait is over
  newRunId: randomUUID,
  deliver: createDeliver((Payload) => lambda.send(
    new InvokeCommand({ FunctionName: env.INGEST_FUNCTION, Payload }), { abortSignal: AbortSignal.timeout(CALL_LIMIT_MS) },
  )),
});

export const handler = ({ runId }) => run(runId);
