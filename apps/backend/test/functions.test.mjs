// rally-state and rally-roll, deployed as they are written: each one runs in its own process.
import { execFileSync } from "node:child_process";
import { describe, expect, test } from "vitest";
import { importWithoutSdk } from "./without-sdk.mjs";

const ITEM = {
  pk: { S: "match#x" }, status: { S: "running" },
  baseStartedAt: { N: "1000" }, lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" },
};

/** Calls the handler of a function, with `item` in its table. Gives its requests and its answer. */
function call(name, item, env = {}) {
  const script = importWithoutSdk
    .replace('" {}"', '" extends globalThis.Fake {}"')
    .replace(/const \{ handler[\s\S]*$/, `
      const requests = [];
      globalThis.Fake = class {
        constructor(input) { this.input = input; }
        async send({ constructor, input }) {
          requests.push([constructor.name, input]);
          return constructor.name === "GetItemCommand" ? { Item: JSON.parse(process.env.ITEM) ?? undefined } : {};
        }
      };
      console.log = () => {}; // the function's own logs
      const { handler } = await import(bundle);
      const answer = await handler();
      process.stdout.write(JSON.stringify({ requests, answer }));
    `);
  return JSON.parse(execFileSync(process.execPath, [
    "--input-type=module", "-e", script, new URL(`../${name}/index.mjs`, import.meta.url).href,
  ], { encoding: "utf8", env: { TABLE_NAME: "S", MATCH_PK: "match#x", ITEM: JSON.stringify(item), ...env } }));
}

const READ = ["GetItemCommand", { TableName: "S", Key: { pk: { S: "match#x" } } }];

describe("rally-state", () => {
  test.each([
    { label: "of the table", item: { ...ITEM, halfTimeMs: { N: "15000" } }, halfTimeMs: 15_000 },
    { label: "0 when the table has none", item: ITEM, halfTimeMs: 0 },
  ])("publishes the half-time $label", ({ item, halfTimeMs }) => {
    const { requests, answer } = call("state", item);
    expect(requests).toEqual([READ]);
    expect(answer.statusCode).toBe(200);
    expect(JSON.parse(answer.body)).toEqual({
      matchId: "x", baseStartedAt: 1000, lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs, status: "running",
      isFeedOn: false, serverNow: expect.any(Number),
    });
  });

  test.each([
    { label: "true", env: { FEED_ENABLED: "true" }, isFeedOn: true },
    { label: "false", env: { FEED_ENABLED: "false" }, isFeedOn: false },
    { label: "another value", env: { FEED_ENABLED: "TRUE" }, isFeedOn: false },
    { label: "missing", env: {}, isFeedOn: false },
  ])("tells whether the feed is on: $label", ({ env, isFeedOn }) => {
    expect(JSON.parse(call("state", ITEM, env).answer.body).isFeedOn).toBe(isFeedOn);
  });
});

describe("rally-roll", () => {
  test.each([
    { label: "15 seconds by default", env: {}, halfTimeMs: "15000" },
    { label: "the value of HALF_TIME_MS", env: { HALF_TIME_MS: "0" }, halfTimeMs: "0" },
  ])("seeds a new anchor with a half-time: $label", ({ env, halfTimeMs }) => {
    const before = Date.now();
    const { requests } = call("roll", null, env);
    expect(requests).toEqual([READ, ["PutItemCommand", {
      TableName: "S",
      Item: { ...ITEM, baseStartedAt: { N: expect.any(String) }, halfTimeMs: { N: halfTimeMs } },
      ConditionExpression: "attribute_not_exists(pk)",
    }]]);
    const startedAt = Number(requests[1][1].Item.baseStartedAt.N);
    expect(startedAt).toBeGreaterThanOrEqual(before);
    expect(startedAt).toBeLessThanOrEqual(Date.now());
  });

  test("never writes an existing anchor, even without a half-time", () => {
    expect(call("roll", ITEM).requests).toEqual([READ]);
  });
});
