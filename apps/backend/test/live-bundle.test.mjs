// Checks dist/live/listen/, produced by `pnpm backend:build`. `fetch` is replaced: no request is made.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { describe, expect, test } from "vitest";
import { importWithoutSdk } from "./without-sdk.mjs";

const listen = new URL("../dist/live/listen/", import.meta.url);
const file = new URL("index.mjs", listen);
const CONTACT = "probe@example.test";

function run(script, env = {}) {
  const output = execFileSync(process.execPath, ["--input-type=module", "-e", script, file.href], { encoding: "utf8", env });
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
        print({ answer: JSON.stringify(answer).includes(contact) ? "LEAK" : answer });
      } catch (error) { print({ error: error.message }); }
    }
  `);
const env = { CONTACT_PARAMETER: "/rally/source-contact", SEASON: "2027" };

describe("live listen bundle", () => {
  test("is a single module, with its package.json", () => {
    expect(readdirSync(listen).sort()).toEqual(["index.mjs", "package.json"]);
    expect(JSON.parse(readFileSync(new URL("package.json", listen), "utf8")).type).toBe("module");
  });

  test("can be imported and exposes the handler", () => {
    expect(run(importWithoutSdk)).toEqual([{ handler: "function", others: [] }]);
  });

  test("only imports the AWS SDK and Node modules", async () => {
    const { metafile } = await build({
      entryPoints: [fileURLToPath(file)], bundle: true, external: ["*"], format: "esm", write: false, metafile: true, logLevel: "silent",
    });
    const paths = Object.values(metafile.inputs).flatMap((input) => input.imports.map((i) => i.path));
    expect(paths).toContain("@aws-sdk/client-ssm");
    expect(paths.filter((path) => !/^(@aws-sdk\/|node:)/.test(path))).toEqual([]);
  });

  test("reads the parameter, then calls the two addresses of the source", () => {
    const headers = { "User-Agent": "Rally live scores (rally.lucas-attali.me) - <contact>" };
    const answer = { calendar: { status: 200, games: 2 }, test: { status: 200, messages: 1, seconds: 0 } };
    const lines = run(script("[{ probe: true }]"), env);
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
    expect(run(script('[{}, { probe: "true" }, undefined]'), env)).toEqual(Array(3).fill({ error: "unknown-event" }));
  });
});
