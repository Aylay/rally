// Checks the folders of dist/live/, produced by `pnpm backend:build`. `fetch` is replaced: no request is made.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, test } from "vitest";
import { importWithoutSdk } from "./without-sdk.mjs";

const folder = (name) => new URL(`../dist/live/${name}/`, import.meta.url);
const bundleOf = (name) => new URL("index.mjs", folder(name));
const CONTACT = "probe@example.test";

function run(name, script, env = {}) {
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script, bundleOf(name).href], { encoding: "utf8", env });
  return output.trim().split("\n").map((line) => JSON.parse(line));
}

// Prints the requests, the time limits and the answers. The contact address is only shown as <contact>.
const script = (events) => importWithoutSdk
  .replace('" {}"', '" extends globalThis.Fake {}"')
  .replace(/const \{ handler[\s\S]*$/, `
    const log = console.log;
    const contact = ${JSON.stringify(CONTACT)};
    const print = (value) => log(JSON.stringify(value).replaceAll(contact, "<contact>"));
    console.log = (line) => print({ log: line.includes(contact) ? "LEAK" : JSON.parse(line) });
    AbortSignal.timeout = (ms) => ms; // shows the limit of the request, without waiting for it
    const { setTimeout } = globalThis;
    globalThis.setTimeout = (task, ms, ...rest) => { print(["limit", ms]); return setTimeout(task, ms, ...rest); };
    globalThis.Fake = class {
      constructor(input) { this.input = input; }
      async send({ constructor, input }, { abortSignal }) {
        print([constructor.name, input, abortSignal]);
        return { Parameter: { Value: contact } };
      }
    };
    globalThis.fetch = async (url, { headers, redirect }) => {
      print(["fetch", url, headers, redirect]);
      return new Response(url.includes("games") ? '{"games":[{},{}]}' : "data: a\\n\\n");
    };
    const { handler } = await import(bundle);
    for (const event of ${events}) {
      try {
        const answer = await handler(event);
        print({ answer: JSON.stringify(answer)?.includes(contact) ? "LEAK" : answer });
      } catch (error) { print({ error: error.message }); }
    }
  `);
const env = { CONTACT_PARAMETER: "/rally/source-contact", SEASON: "2027" };

describe.each([
  { name: "listen", sdk: ["@aws-sdk/client-apigatewaymanagementapi", "@aws-sdk/client-dynamodb", "@aws-sdk/client-ssm"] },
  { name: "guard", sdk: ["@aws-sdk/client-dynamodb", "@aws-sdk/client-lambda", "@aws-sdk/client-ssm"] },
  { name: "read", sdk: ["@aws-sdk/client-dynamodb"] },
  { name: "ws", sdk: ["@aws-sdk/client-apigatewaymanagementapi", "@aws-sdk/client-dynamodb"] },
])("live $name bundle", ({ name, sdk }) => {
  test("is a single module, with its package.json", () => {
    expect(readdirSync(folder(name)).sort()).toEqual(["index.mjs", "package.json"]);
    expect(JSON.parse(readFileSync(new URL("package.json", folder(name)), "utf8")).type).toBe("module");
  });

  test("can be imported and exposes the handler", () => {
    expect(run(name, importWithoutSdk)).toEqual([{ handler: "function", others: [] }]);
  });

  test("only imports the AWS SDK and Node modules", async () => {
    const { metafile } = await build({
      entryPoints: [fileURLToPath(bundleOf(name))], bundle: true, external: ["*"], format: "esm", write: false, metafile: true, logLevel: "silent",
    });
    const paths = Object.values(metafile.inputs).flatMap((input) => input.imports.map((i) => i.path));
    expect(paths.filter((path) => path.startsWith("@aws-sdk/")).sort()).toEqual(sdk);
    expect(paths.filter((path) => !/^(@aws-sdk\/|node:)/.test(path))).toEqual([]);
  });
});

describe("live listen bundle", () => {
  test("reads the parameter, then calls the two addresses of the source", () => {
    const headers = { "User-Agent": "Rally live scores (rally.lucas-attali.me) - <contact>" };
    const answer = { calendar: { status: 200, games: 2 }, test: { status: 200, messages: 1, seconds: 0 } };
    const lines = run("listen", script("[{ probe: true }]"), env);
    expect(lines.filter((line) => line[0] === "limit")).toEqual([["limit", 15_000], ["limit", 60_000]]);
    expect(lines.filter((line) => line[0] !== "limit")).toEqual([
      ["GetParameterCommand", { Name: "/rally/source-contact" }, 5_000],
      ["fetch", "https://api.squiggle.com.au/?q=games;year=2027;complete=!100", headers, "manual"],
      ["fetch", "https://sse.squiggle.com.au/test", headers, "manual"],
      { log: { route: "live-listen", reason: "probe", ...answer } },
      { answer },
    ]);
  });

  test("refuses any other event, without reading or calling anything", () => {
    expect(run("listen", script('[{}, { probe: "true" }, undefined]'), env)).toEqual(Array(3).fill({ error: "unknown-event" }));
  });

  const LAUNCH = { matchId: "2027-40308", launchId: "a-1", startAt: 1 };
  test("refuses a launch that is not well formed", () => {
    const events = [
      { ...LAUNCH, matchId: "40308" }, { ...LAUNCH, matchId: "2027-40308/x" }, { ...LAUNCH, matchId: 2027 }, { ...LAUNCH, launchId: "" },
      { ...LAUNCH, launchId: undefined }, { ...LAUNCH, startAt: "1" }, { ...LAUNCH, startAt: null },
    ];
    expect(run("listen", script(JSON.stringify(events)), env)).toEqual(events.map(() => ({ error: "unknown-event" })));
  });

  test.each(["false", "TRUE", "1", "", undefined])("does not listen when LIVE_ENABLED is %j", (value) => {
    const lines = run("listen", script(JSON.stringify([LAUNCH])), { ...env, ...(value !== undefined && { LIVE_ENABLED: value }) });
    expect(lines).toEqual([
      { log: { route: "live-listen", reason: "stopped", matchId: "2027-40308", why: "off", messages: 0, writes: 0, opens: 0, sent: 0, failed: 0 } }, {},
    ]);
  });

  // The process ends by itself: nothing is left running.
  test("listens when it is on, with one try for each request to the table", () => {
    const refused = importWithoutSdk.replace('" {}"', '" extends globalThis.Fake {}"').replace(/const \{ handler[\s\S]*$/, `
      const log = console.log;
      const contact = ${JSON.stringify(CONTACT)};
      const print = (value) => log(JSON.stringify(value).replaceAll(contact, "<contact>"));
      console.log = (line) => print({ log: JSON.parse(line) });
      globalThis.Fake = class {
        constructor(input) { this.input = input; if (input && "maxAttempts" in input) print({ client: input }); }
        async send({ constructor, input }, { abortSignal }) {
          print([constructor.name, input.TableName ?? input.Name, input.UpdateExpression ?? null, abortSignal instanceof AbortSignal]);
          return { Parameter: { Value: contact }, Attributes: {} };
        }
      };
      globalThis.fetch = async (url, { headers, redirect }) => {
        print(["fetch", url, headers, redirect]);
        return new Response("", { status: 403 });
      };
      const { handler } = await import(bundle);
      print({ answer: await handler(${JSON.stringify(LAUNCH)}) ?? null });
    `);
    const lines = run("listen", refused, { ...env, LIVE_ENABLED: "true", MATCHES_TABLE: "M", PLAYS_TABLE: "P" });
    expect(lines[0]).toEqual({ client: { maxAttempts: 1 } });
    expect(lines).toContainEqual(["GetParameterCommand", "/rally/source-contact", null, true]);
    expect(lines).toContainEqual(["UpdateItemCommand", "M", "ADD #opens :one", true]);
    expect(lines).toContainEqual(["UpdateItemCommand", "M", "SET #blockedUntil = :until", true]);
    expect(lines.filter((line) => line[0] === "fetch")).toEqual([[
      "fetch", "https://sse.squiggle.com.au/events/40308", { "User-Agent": "Rally live scores (rally.lucas-attali.me) - <contact>" }, "manual",
    ]]);
    expect(lines.at(-2).log).toMatchObject({ reason: "stopped", why: "refused", opens: 1 });
    expect(lines.at(-1)).toEqual({ answer: null });
  });
});

// Prints the requests to AWS and to the source. The table is empty, except for what `items` gives.
const connected = (event, items = {}) => importWithoutSdk
  .replace('" {}"', '" extends globalThis.Fake {}"')
  .replace(/const \{ handler[\s\S]*$/, `
    const log = console.log;
    const contact = ${JSON.stringify(CONTACT)};
    const print = (value) => log(JSON.stringify(value).replaceAll(contact, "<contact>"));
    console.log = (line) => print({ log: JSON.parse(line) });
    AbortSignal.timeout = (ms) => ms;
    const items = ${JSON.stringify(items)};
    globalThis.Fake = class {
      constructor(input) { this.input = input; }
      async send({ constructor, input }, options) {
        const sk = (input.Key ?? input.Item)?.sk.S;
        print([constructor.name, input.TableName ?? input.Name, sk ?? null, options?.abortSignal ?? null]);
        if (constructor.name === "GetParameterCommand") return { Parameter: { Value: contact } };
        return constructor.name === "QueryCommand" ? { Items: Object.values(items) } : { Item: items[sk] };
      }
    };
    globalThis.fetch = async (url, { headers, redirect }) => {
      print(["fetch", url, headers, redirect]);
      return Response.json({ games: [{
        id: 7, round: 1, unixtime: 4e9, localtime: "2027-03-17 19:30:00", hteam: "Sydney", ateam: "Geelong", venue: "S.C.G.",
      }] });
    };
    const { handler } = await import(bundle);
    print({ answer: await handler(${JSON.stringify(event)}) ?? null });
  `);
const live = (value) => ({ MATCHES_TABLE: "M", CONTACT_PARAMETER: "/rally/source-contact", SEASON: "2027", ...(value !== undefined && { LIVE_ENABLED: value }) });
const OFF = ["false", "TRUE", "1", "", undefined];

describe("live guard, connected", () => {
  test("reads the agenda, the contact and the source, then writes", () => {
    expect(run("guard", connected({}), live("true"))).toEqual([
      ["GetItemCommand", "M", "agenda", 5_000],
      ["UpdateItemCommand", "M", "agenda", 5_000],
      ["GetParameterCommand", "/rally/source-contact", null, 5_000],
      ["fetch", "https://api.squiggle.com.au/?q=games;year=2027;complete=!100", { "User-Agent": "Rally live scores (rally.lucas-attali.me) - <contact>" }, "manual"],
      ["QueryCommand", "M", null, 5_000],
      ["PutItemCommand", "M", "slug#2027-03-17-sydney-v-geelong", 5_000],
      ["UpdateItemCommand", "M", "match#7", 5_000],
      ["UpdateItemCommand", "M", "agenda", 5_000],
      { log: { route: "live-guard", reason: "calendar", status: 200, games: 1, ignored: 0, followed: 1, skipped: 0, unconfirmed: 0, withdrawn: 0, written: 2 } },
      { answer: null },
    ]);
  });

  test("starts the listener of a match being played, before anything else", () => {
    const startAt = Date.now();
    const agenda = { dueAt: { N: "9e15" }, watch: { S: JSON.stringify([{ id: 7, startAt }]) } };
    const script = connected({}, { agenda }).replace("print([constructor", 'if (constructor.name === "InvokeCommand") print({ invoke: input });\n        print([constructor');
    const lines = run("guard", script, { ...live("true"), LISTEN_FUNCTION: "L" });
    const [invoke] = lines.filter((line) => line.invoke);
    expect(lines.map((line) => line[0]).filter(Boolean)).toEqual(["GetItemCommand", "GetItemCommand", "UpdateItemCommand", "InvokeCommand"]);
    expect(invoke.invoke).toEqual({ FunctionName: "L", InvocationType: "Event", Payload: expect.any(String) });
    expect(JSON.parse(invoke.invoke.Payload)).toEqual({ matchId: "2027-7", launchId: expect.stringMatching(/^[\w-]{36}$/), startAt });
    expect(lines.at(-2)).toEqual({ log: { route: "live-guard", reason: "launch", matchId: "2027-7", cause: "start" } });
  });

  test.each(OFF)("does nothing when LIVE_ENABLED is %j", (value) => {
    expect(run("guard", connected({}), live(value))).toEqual([{ answer: null }]);
  });
});

describe("live read, connected", () => {
  const event = (method, queryStringParameters) => ({ requestContext: { http: { method } }, queryStringParameters });
  const agenda = { season: { N: "2027" }, sk: { S: "agenda" }, readAt: { N: String(Date.now()) } };
  const ask = (value, method, query) => {
    const lines = run("read", connected(event(method, query), { agenda }), live(value));
    const { statusCode, body } = lines.at(-1).answer;
    return { requests: lines.slice(0, -1), statusCode, body: JSON.parse(body) };
  };

  test("answers from the table", () => {
    expect(ask("true", "GET", { view: "home" })).toEqual({
      requests: [["GetItemCommand", "M", "agenda", null], ["QueryCommand", "M", null, null]], statusCode: 200,
      body: { serverNow: expect.any(Number), isLiveEnabled: true, status: "none", match: null },
    });
    expect(ask("true", "GET", { view: "match", slug: "2027-03-17-a-v-b" })).toMatchObject({
      requests: [["GetItemCommand", "M", "slug#2027-03-17-a-v-b", null]], statusCode: 404,
    });
    expect(ask("true", "GET", undefined).statusCode).toBe(400);
    expect(ask("true", "POST", { view: "home" }).statusCode).toBe(405);
  });

  test.each(OFF)("is down when LIVE_ENABLED is %j", (value) => {
    expect(ask(value, "GET", { view: "home" })).toMatchObject({ requests: [], body: { isLiveEnabled: false, status: "down", match: null } });
  });
});

describe("live ws, connected", () => {
  // Prints the requests and the answers of several events, with the address that the messages are sent to.
  const script = (events, items = {}) => importWithoutSdk
    .replace('" {}"', '" extends globalThis.Fake {}"')
    .replace(/const \{ handler[\s\S]*$/, `
      const print = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
      console.log = (line) => print({ log: JSON.parse(line) });
      const items = ${JSON.stringify(items)};
      globalThis.Fake = class {
        constructor(input) { this.input = input; if (input?.endpoint) print({ endpoint: input.endpoint }); }
        async send({ constructor, input }, options) {
          if (constructor.name === "PostToConnectionCommand") return print({ to: input.ConnectionId, isLimited: options.abortSignal instanceof AbortSignal, ...JSON.parse(input.Data) });
          const tables = input.TransactItems?.map((item) => Object.values(item)[0].TableName) ?? [input.TableName];
          print([constructor.name, ...tables, input.Key?.sk.S ?? null]);
          return constructor.name === "QueryCommand" ? { Items: [] } : { Item: items[input.Key?.sk.S] };
        }
      };
      const { handler } = await import(bundle);
      for (const event of ${JSON.stringify(events)}) print({ answer: await handler(event) });
    `);
  const event = (routeKey, others) => ({ requestContext: { routeKey, connectionId: "c", domainName: "d.test", stage: "prod" }, ...others });
  const enter = (match = "2027-7") => event("$connect", { headers: { Origin: "https://a.test" }, queryStringParameters: { match } });
  const env = {
    MATCHES_TABLE: "M", PLAYS_TABLE: "P", PLAYERS_TABLE: "L", CONNECTIONS_TABLE: "C", PLAYERS_EXPIRE_AT: "1822521600",
    ALLOWED_ORIGINS: "https://b.test,https://a.test", MAX_CONNECTIONS: "50", LIVE_ENABLED: "true", IS_PREVIEW: "false",
  };
  const match = { follow: { S: "followed" }, startAt: { N: String(Date.now() + 60_000) } };
  const without = (name) => Object.fromEntries(Object.entries(env).filter(([key]) => key !== name));
  const statusOf = (lines) => lines.at(-1).answer.statusCode;

  test("connects, joins, picks and asks for the match, on the API of the event", () => {
    const connection = { matchId: { S: "2027-7" }, expiresAt: { N: "9e9" }, playerId: { S: "p" }, name: { S: "Anna" } };
    const lines = run("ws", script([
      enter(), event("sync", { body: '{"action":"sync"}' }), event("pick", { body: '{"action":"pick","questionId":"q1_win","choice":"home"}' }),
    ], { "match#7": match, match: connection }), env);
    expect(lines).toEqual([
      { endpoint: "https://d.test/prod" },
      ["GetItemCommand", "M", "match#7"], ["GetItemCommand", "M", "live#7"], ["QueryCommand", "C", null], ["TransactWriteItemsCommand", "C", "C", null],
      { answer: { statusCode: 200 } },
      ["GetItemCommand", "C", "match"], ["GetItemCommand", "M", "live#7"], ["GetItemCommand", "L", "count"],
      { to: "c", isLimited: true, type: "match", rev: 0, state: expect.any(Object), closed: {}, plays: [], sourceAt: null, heardAt: null, players: 0, serverNow: expect.any(Number) },
      // No leaderboard: another page may be making it, then it is made and recorded.
      ["GetItemCommand", "L", "standings"], ["GetItemCommand", "L", "count"], ["GetItemCommand", "L", "standings"],
      ["GetItemCommand", "M", "live#7"], ["QueryCommand", "L", null], ["PutItemCommand", "L", null],
      { to: "c", isLimited: true, type: "standings", rev: 0, rows: ["Chalk", "Flip", "Rebel"].map((name) => ({ rank: 1, name, isBot: true, points: 0, correct: 0, total: 0 })) },
      ["GetItemCommand", "L", "count"],
      { answer: { statusCode: 200 } },
      ["GetItemCommand", "C", "match"], ["GetItemCommand", "M", "live#7"], ["GetItemCommand", "M", "match#7"], ["UpdateItemCommand", "L", "player#p"],
      { to: "c", isLimited: true, type: "pick_ok", questionId: "q1_win", choice: "home" },
      { answer: { statusCode: 200 } },
    ]);
  });

  test("a missing variable closes the room", () => {
    const connect = (variables, match_ = "2027-7") => statusOf(run("ws", script([enter(match_)], { "match#7": match }), variables));
    expect(connect(without("ALLOWED_ORIGINS"))).toBe(403);
    expect(connect(without("MAX_CONNECTIONS"))).toBe(503);
    for (const value of OFF) expect(connect({ ...without("LIVE_ENABLED"), ...(value !== undefined && { LIVE_ENABLED: value }) })).toBe(503);
  });

  test("a made-up match is refused in production, without a request", () => {
    for (const value of OFF) {
      const variables = { ...without("IS_PREVIEW"), ...(value !== undefined && { IS_PREVIEW: value }) };
      const lines = run("ws", script([enter("2000-7")], { "match#7": match }), variables);
      expect(lines).toEqual([
        { endpoint: "https://d.test/prod" }, // the client, which sends nothing by itself
        { log: { route: "live-ws", event: "$connect", reason: "not-preview" } }, { answer: { statusCode: 404 } },
      ]);
    }
    expect(statusOf(run("ws", script([enter("2000-7")], { "match#7": match }), { ...env, IS_PREVIEW: "true" }))).toBe(200);
  });
});

// The same calls, on the preview and in production. An error is shown by its message.
describe("the commands of the preview, connected", () => {
  const caught = (event, items) => connected(event, items).replace(/print\(\{ answer: (await handler\(.*\)) \?\? null \}\);/, "try { print({ answer: $1 ?? null }); } catch (error) { print({ error: error.message }); }");
  const preview = { ...live("true"), PLAYS_TABLE: "P", RECORDINGS_TABLE: "R", RECORDINGS_EXPIRE_AT: "1822521600", IS_PREVIEW: "true" };
  const production = OFF.map((value) => ({ ...preview, IS_PREVIEW: value ?? "" }));

  test("the guard starts a made-up match, without the contact or the source", () => {
    const lines = run("guard", caught({ script: 1, speed: 10 }), preview);
    const names = lines.filter(Array.isArray).map(([name, table, sk]) => [name, table, sk?.split("#")[0] ?? null]);
    expect(names).toEqual([
      ["UpdateItemCommand", "M", "live"], ["UpdateItemCommand", "M", "match"], ["PutItemCommand", "M", "slug"],
      ["GetItemCommand", "M", "agenda"], ["UpdateItemCommand", "M", "agenda"],
      ["GetItemCommand", "M", "live"], ["UpdateItemCommand", "M", "live"], ["InvokeCommand", null, null],
    ]);
    expect(lines.at(-1).answer).toEqual({
      matchId: expect.stringMatching(/^2000-\d{13}$/), slug: "2000-01-01-test-home-v-test-away", startAt: expect.any(String), endsAt: expect.any(String),
      expected: { home: { goal: 15, behind: 12 }, away: { goal: 11, behind: 9 } },
    });
  });

  test("the listener replays a recording: it only reads", () => {
    const messages = JSON.stringify([{ connection: 1, receivedAt: 5, event: "timestr", data: '{"gameid":7,"timestr":"Half Time"}' }]);
    // One item stands for every item of the tables.
    const item = { listener: { S: "a" }, takenAt: { N: "1" }, messages: { S: messages }, startAt: { N: "1" }, from: { S: "{}" }, to: { S: "{}" } };
    const lines = run("listen", caught({ recording: "2027-7" }, { "live#7": item, "match#7": item }), { ...preview, LIVE_ENABLED: "false" });
    expect(lines.filter(Array.isArray).map(([name, table, sk]) => [name, table, sk])).toEqual([
      ["QueryCommand", "R", null], ["GetItemCommand", "M", "match#7"], ["GetItemCommand", "M", "live#7"], ["QueryCommand", "P", null],
    ]);
    expect(lines.at(-1).answer).toMatchObject({ matchId: "2027-7", labels: ["Half Time"], isSame: false });
  });

  test("both are refused in production, without any request", () => {
    for (const env of production) {
      expect(run("guard", caught({ script: 1, speed: 10 }), env)).toEqual([{ error: "not-preview" }]);
      expect(run("listen", caught({ recording: "2027-7" }), env)).toEqual([{ error: "not-preview" }]);
    }
  });

  test("the public address only reads the made-up matches on the preview", () => {
    const event = { requestContext: { http: { method: "GET" } }, queryStringParameters: { view: "home" } };
    const requests = (env) => run("read", caught(event), env).filter(Array.isArray).map(([name, , sk]) => [name, sk]);
    expect(requests(preview)).toEqual([["GetItemCommand", "agenda"], ["QueryCommand", null], ["GetItemCommand", "agenda"]]);
    for (const env of production) expect(requests(env)).toEqual([["GetItemCommand", "agenda"], ["QueryCommand", null]]);
  });
});
