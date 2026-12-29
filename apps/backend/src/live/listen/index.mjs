// Rally — Lambda that asks the source of the live scores whether it answers a server hosted on AWS.
// It has no public address and no schedule. This file only connects probe.mjs to AWS.
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { createProbe } from "./probe.mjs";

// The SDK has no time limit of its own: a dead connection would hold the probe until its timeout.
const CONTACT_LIMIT_MS = 5_000;

const env = process.env;
const ssm = new SSMClient({});

const probe = createProbe({
  readContact: async () => {
    const { Parameter } = await ssm.send(
      new GetParameterCommand({ Name: env.CONTACT_PARAMETER }), { abortSignal: AbortSignal.timeout(CONTACT_LIMIT_MS) },
    );
    return Parameter?.Value;
  },
  fetch,
  now: Date.now,
  calendarUrl: `https://api.squiggle.com.au/?q=games;year=${env.SEASON};complete=!100`,
  testUrl: "https://sse.squiggle.com.au/test",
  calendarLimitMs: 15_000,
  listenMs: 60_000,
});

export const handler = (event) => probe(event);
