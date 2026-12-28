// Checks dist/ws/, dist/stats/, dist/ingest/ and dist/feed/, produced by `pnpm backend:build`.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, test } from "vitest";
import { importWithoutSdk } from "./without-sdk.mjs";

const dist = new URL("../dist/ws/", import.meta.url);
const bundle = new URL("index.mjs", dist);

// The same, with classes that print the requests, and a few events.
const runWithoutSdk = importWithoutSdk
  .replace('" {}"', '" extends globalThis.Fake {}"')
  .replace(/const \{ handler[\s\S]*$/, `
    const print = (value) => console.log(JSON.stringify(value));
    globalThis.Fake = class {
      constructor(input) {
        this.input = input;
        if (input.endpoint) print([this.constructor.name, input.endpoint]);
      }
      async send({ constructor, input }) {
        print([constructor.name, input.TableName ?? input.ConnectionId, input.Data && JSON.parse(input.Data).type]
          .filter((value) => value !== undefined));
        const item = input.TableName === "S"
          ? { baseStartedAt: { N: "0" }, lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" } }
          : { connectionId: { S: "c1" }, joinedAt: { N: String(Date.now()) } };
        return constructor.name === "GetItemCommand" ? { Item: item } : {};
      }
    };
    const { handler } = await import(bundle);
    const event = (routeKey, rest) => handler({
      requestContext: { routeKey, connectionId: "c1", domainName: "api.test", stage: "prod" }, ...rest,
    });
    print(await event("$connect", { headers: { Origin: "https://b.test" } }));
    print(await event("join", { body: JSON.stringify({ action: "join", name: "Ada" }) }));
    console.log = ((log) => (line) => line.includes('"route"') || log(line))(console.log); // the refusal
    print(await event("pick", { body: JSON.stringify({ action: "pick", predictionId: "p", choice: "c", cycleIndex: 1 }) }));
    print(await event("sync", { body: JSON.stringify({ action: "sync" }) }));
    print(await event("seen", { body: JSON.stringify({ action: "seen", cycleIndex: 1 }) })); // another loop
    print(await event("$disconnect"));
  `);

describe("WebSocket bundle", () => {
  test("is a single module, with its package.json", () => {
    expect(readdirSync(dist).sort()).toEqual(["index.mjs", "package.json"]);
    expect(JSON.parse(readFileSync(new URL("package.json", dist), "utf8")).type).toBe("module");
  });

  test("can be imported and exposes the handler", () => {
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", importWithoutSdk, bundle.href], { encoding: "utf8" });
    expect(JSON.parse(output)).toEqual({ handler: "function", others: [] });
  });

  test("connects the room to AWS", () => {
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", runWithoutSdk, bundle.href], {
      encoding: "utf8",
      env: {
        CONNECTIONS_TABLE: "C", NAMES_TABLE: "N", PICKS_TABLE: "P", STATE_TABLE: "S", STATS_TABLE: "T", MATCH_PK: "match#x",
        ALLOWED_ORIGINS: "https://a.test,https://b.test", MAX_CONNECTIONS: "1",
      },
    });
    const lines = output.trim().split("\n").map((line) => JSON.parse(line));
    expect(lines).toEqual([
      ["ApiGatewayManagementApiClient", "https://api.test/prod"],
      ["ScanCommand", "C"],
      ["PutItemCommand", "C"],
      { statusCode: 200 },
      ["GetItemCommand", "C"],
      ["GetItemCommand", "S"],
      ["UpdateItemCommand", "N"],
      ["UpdateItemCommand", "C"],
      ["UpdateItemCommand", "N"],
      ["GetItemCommand", "P"],
      ["PostToConnectionCommand", "c1", "joined"],
      ["ScanCommand", "C"],
      { statusCode: 200 },
      ["GetItemCommand", "C"],
      ["PostToConnectionCommand", "c1", "pick_rejected"],
      { statusCode: 200 },
      ["GetItemCommand", "C"],
      ["QueryCommand", "P"],
      ["ScanCommand", "C"],
      ["PostToConnectionCommand", "c1", "standings"],
      { statusCode: 200 },
      ["GetItemCommand", "C"],
      { statusCode: 200 },
      ["DeleteItemCommand", "C"],
      { statusCode: 200 },
    ]);
  });

  test.each([
    { label: "true", env: { FEED_ENABLED: "true" }, isOn: true },
    { label: "false", env: { FEED_ENABLED: "false" }, isOn: false },
    { label: "missing", env: {}, isOn: false },
  ])("answers `watch`, and starts the feed when FEED_ENABLED is $label", ({ env, isOn }) => {
    const script = importWithoutSdk
      .replace('" {}"', '" extends globalThis.Fake {}"')
      .replace(/const \{ handler[\s\S]*$/, `
        const print = (value) => console.log(JSON.stringify(value));
        globalThis.Fake = class {
          constructor(input) { this.input = input; }
          async send({ constructor, input }) {
            print([constructor.name, input.TableName ?? input.FunctionName ?? input.ConnectionId, input.Key ?? input.InvocationType].filter(Boolean));
            const runId = input.ExpressionAttributeValues?.[":runId"]?.S;
            if (runId) globalThis.runId = runId;
            if (input.Payload) print(JSON.stringify({ runId: globalThis.runId }) === input.Payload);
            if (input.Data) print(JSON.parse(input.Data));
            if (constructor.name === "QueryCommand") {
              print([input.ExpressionAttributeValues, input.ConsistentRead]);
              return { Items: [{
                cycleIndex: { N: "1" }, id: { S: "official#016" }, receivedAt: { N: "7" }, count: { N: "2" }, expiresAt: { N: "9" },
                body: { S: JSON.stringify({ kind: "official", through: 16, corrections: 0, at: 31_500 }) },
              }] };
            }
            if (input.Key?.pk?.S === "match#x") return { Item: {
              baseStartedAt: { N: String(Date.now() - 60_000) }, lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" },
            } };
            return input.TableName === "C" ? { Item: { connectionId: { S: "c1" }, joinedAt: { N: String(Date.now()) } } } : {};
          }
        };
        const { handler } = await import(bundle);
        print(await handler({
          requestContext: { routeKey: "watch", connectionId: "c1", domainName: "api.test", stage: "prod" },
          body: JSON.stringify({ action: "watch", cycleIndex: 1, isActive: true }),
        }));
      `);
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", script, bundle.href], {
      encoding: "utf8", env: { CONNECTIONS_TABLE: "C", STATE_TABLE: "S", MATCH_PK: "match#x", LEASE_PK: "feed#x", FEED_FUNCTION: "F", FEED_TABLE: "M", ...env },
    });
    const key = { pk: { S: "feed#x" } };
    expect(output.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      ["GetItemCommand", "C", { connectionId: { S: "c1" } }],
      ...(isOn ? [
        ["GetItemCommand", "S", { pk: { S: "match#x" } }],
        ["GetItemCommand", "S", key], ["UpdateItemCommand", "S", key], ["UpdateItemCommand", "S", key],
        ["InvokeCommand", "F", "Event"], true,
        ["PostToConnectionCommand", "c1"], { type: "feed_status", status: "on" },
        ["QueryCommand", "M"], [{ ":cycleIndex": { N: "1" } }, true],
        ["PostToConnectionCommand", "c1"],
        {
          type: "feed", cycleIndex: 1, isSnapshot: true,
          messages: [{ kind: "official", through: 16, corrections: 0, at: 31_500, receivedAt: 7, count: 2 }],
        },
      ] : [["PostToConnectionCommand", "c1"], { type: "feed_status", status: "off" }]),
      { statusCode: 200 },
    ]);
  });

  test("knows the script of the feed, which completes the messages received", () => {
    expect(readFileSync(bundle, "utf8")).toMatch(/scenario\.ts[\s\S]*function feedOf[\s\S]*function completeFeed/);
  });

  test("only imports the AWS SDK and Node modules", async () => {
    const { metafile } = await build({
      entryPoints: [fileURLToPath(bundle)], bundle: true, external: ["*"], format: "esm", write: false, metafile: true, logLevel: "silent",
    });
    const paths = Object.values(metafile.inputs).flatMap((input) => input.imports.map((i) => i.path));
    expect(paths).toContain("@aws-sdk/client-dynamodb");
    expect(paths.filter((path) => !/^(@aws-sdk\/|node:)/.test(path))).toEqual([]);
  });
});

describe("stats bundle", () => {
  const stats = new URL("../dist/stats/", import.meta.url);
  const run = (script, env = {}) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", script, new URL("index.mjs", stats).href], { encoding: "utf8", env });

  test("is a single module, with its package.json", () => {
    expect(readdirSync(stats).sort()).toEqual(["index.mjs", "package.json"]);
    expect(JSON.parse(readFileSync(new URL("package.json", stats), "utf8")).type).toBe("module");
  });

  test("can be imported and exposes the handler", () => {
    expect(JSON.parse(run(importWithoutSdk))).toEqual({ handler: "function", others: [] });
  });

  test("reads the campaign of the engine from its table", () => {
    const script = importWithoutSdk
      .replace('" {}"', '" extends globalThis.Fake {}"')
      .replace(/const \{ handler[\s\S]*$/, `
        globalThis.Fake = class {
          constructor(input) { this.input = input; }
          async send({ constructor, input }) {
            console.log(JSON.stringify([constructor.name, input.TableName, input.ExpressionAttributeValues]));
            return {};
          }
        };
        const { handler } = await import(bundle);
        console.log((await handler({})).body);
      `);
    expect(run(script, { TABLE_NAME: "T" }).trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      ["QueryCommand", "T", { ":campaignId": { S: "cuppledown-halftime" } }],
      { campaignId: "cuppledown-halftime", days: [] },
    ]);
  });
});

describe("ingest bundle", () => {
  const ingest = new URL("../dist/ingest/", import.meta.url);
  const file = new URL("index.mjs", ingest);
  const run = (script, env = {}) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", script, file.href], { encoding: "utf8", env });

  test("is a single module, with its package.json", () => {
    expect(readdirSync(ingest).sort()).toEqual(["index.mjs", "package.json"]);
    expect(JSON.parse(readFileSync(new URL("package.json", ingest), "utf8")).type).toBe("module");
  });

  test("can be imported and exposes the handler", () => {
    expect(JSON.parse(run(importWithoutSdk))).toEqual({ handler: "function", others: [] });
  });

  test("only imports the AWS SDK and Node modules", async () => {
    const { metafile } = await build({
      entryPoints: [fileURLToPath(file)], bundle: true, external: ["*"], format: "esm", write: false, metafile: true, logLevel: "silent",
    });
    const paths = Object.values(metafile.inputs).flatMap((input) => input.imports.map((i) => i.path));
    expect(paths).toContain("@aws-sdk/client-dynamodb");
    expect(paths.filter((path) => !/^(@aws-sdk\/|node:)/.test(path))).toEqual([]);
  });

  test("does not know the script of the feed", () => {
    expect(readFileSync(file, "utf8")).not.toMatch(/feedOf|scenario\.ts/);
  });

  const script = importWithoutSdk
    .replace('" {}"', '" extends globalThis.Fake {}"')
    .replace(/const \{ handler[\s\S]*$/, `
      const print = (value) => console.log(JSON.stringify(value));
      AbortSignal.timeout = (ms) => ms; // shows the limit of each request, without waiting for it
      globalThis.Fake = class {
        constructor(input) {
          this.input = input;
          if (input.endpoint) print([this.constructor.name, input.endpoint]);
        }
        async send({ constructor, input }, { abortSignal } = {}) {
          print([constructor.name, input.TableName ?? input.ConnectionId, input.Key, abortSignal].filter(Boolean));
          if (input.Data) print(JSON.parse(input.Data));
          if (constructor.name === "ScanCommand") return { Items: [{ connectionId: { S: "c1" }, name: { S: "Ada" }, playerId: { S: "p" } }] };
          return constructor.name !== "GetItemCommand" ? {} : { Item: {
            baseStartedAt: { N: String(Date.now() - 60_000) }, lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" },
          } };
        }
      };
      const { handler } = await import(bundle);
      print(await handler({ cycleIndex: 1, messages: [{ kind: "official", through: 16, corrections: 0, at: 31_500 }] }));
    `);
  const env = { FEED_TABLE: "F", STATE_TABLE: "S", MATCH_PK: "match#x", CONNECTIONS_TABLE: "C", API_ENDPOINT: "https://api.test/prod" };
  const CLIENT = ["ApiGatewayManagementApiClient", "https://api.test/prod"];
  const lines = (extra) => run(script, { ...env, ...extra }).trim().split("\n").map((line) => JSON.parse(line));

  test("connects the rules to AWS", () => {
    expect(lines({ FEED_ENABLED: "true" })).toEqual([
      CLIENT,
      ["GetItemCommand", "S", { pk: { S: "match#x" } }],
      ["UpdateItemCommand", "F", { cycleIndex: { N: "1" }, id: { S: "official#016" } }],
      ["ScanCommand", "C", 2_000],
      ["PostToConnectionCommand", "c1", 2_000],
      {
        type: "feed", cycleIndex: 1, isSnapshot: false,
        messages: [{ kind: "official", through: 16, corrections: 0, at: 31_500, receivedAt: expect.any(Number), count: 1 }],
      },
      { accepted: 1, duplicates: 0, refused: 0, delivered: 1 },
    ]);
  });

  test.each([{ label: "false", extra: { FEED_ENABLED: "false" } }, { label: "missing", extra: {} }])("refuses everything when FEED_ENABLED is $label", ({ extra }) => {
    expect(lines(extra)).toEqual([
      CLIENT,
      { route: "ingest", reason: "feed_off", count: 1 },
      { accepted: 0, duplicates: 0, refused: 1, delivered: null },
    ]);
  });
});

describe("feed bundle", () => {
  const feed = new URL("../dist/feed/", import.meta.url);
  const file = new URL("index.mjs", feed);
  const run = (script, env = {}) =>
    execFileSync(process.execPath, ["--input-type=module", "-e", script, file.href], { encoding: "utf8", env });

  test("is a single module, with its package.json", () => {
    expect(readdirSync(feed).sort()).toEqual(["index.mjs", "package.json"]);
    expect(JSON.parse(readFileSync(new URL("package.json", feed), "utf8")).type).toBe("module");
  });

  test("can be imported and exposes the handler", () => {
    expect(JSON.parse(run(importWithoutSdk))).toEqual({ handler: "function", others: [] });
  });

  test("only imports the AWS SDK and Node modules", async () => {
    const { metafile } = await build({
      entryPoints: [fileURLToPath(file)], bundle: true, external: ["*"], format: "esm", write: false, metafile: true, logLevel: "silent",
    });
    const paths = Object.values(metafile.inputs).flatMap((input) => input.imports.map((i) => i.path));
    expect(paths).toEqual(expect.arrayContaining(["@aws-sdk/client-dynamodb", "@aws-sdk/client-lambda"]));
    expect(paths.filter((path) => !/^(@aws-sdk\/|node:)/.test(path))).toEqual([]);
  });

  // One minute after the start of a loop, the first call is a catch-up: its refusal ends the run at once.
  test("connects the rules to AWS", () => {
    const script = importWithoutSdk
      .replace('" {}"', '" extends globalThis.Fake {}"')
      .replace(/const \{ handler[\s\S]*$/, `
        const print = (value) => console.log(JSON.stringify(value));
        globalThis.Fake = class {
          constructor(input) {
            this.input = input;
            if (input.maxAttempts) print([this.constructor.name, input.maxAttempts]);
          }
          async send({ constructor, input }, { abortSignal }) {
            const { cycleIndex, isCatchUp } = input.Payload ? JSON.parse(input.Payload) : {};
            print([constructor.name, input.TableName ?? input.FunctionName, input.Key?.pk.S ?? [cycleIndex, isCatchUp], abortSignal.aborted]);
            if (input.InvocationType) print(input.InvocationType);
            if (constructor.name === "InvokeCommand") return { Payload: new TextEncoder().encode('{"accepted":0,"duplicates":0,"refused":2}') };
            return constructor.name !== "GetItemCommand" ? {} : { Item: {
              baseStartedAt: { N: String(Date.now() - 60_000) }, lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" },
            } };
          }
        };
        const { handler } = await import(bundle);
        await handler({ runId: "a" });
      `);
    const output = run(script, { STATE_TABLE: "S", MATCH_PK: "match#x", LEASE_PK: "feed#x", INGEST_FUNCTION: "I" });
    expect(output.trim().split("\n").map((line) => JSON.parse(line))).toEqual([
      ["LambdaClient", 1],
      ["UpdateItemCommand", "S", "feed#x", false],
      ["GetItemCommand", "S", "match#x", false],
      ["InvokeCommand", "I", [1, true], false],
      { route: "feed", reason: "refused", count: expect.any(Number) },
      ["UpdateItemCommand", "S", "feed#x", false],
    ]);
  });
});
