// The scripts that use the `aws` command, with a fake one. The PATH holds nothing else, so the
// real command can never be reached.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, describe, test } from "vitest";

const FAKE_AWS = `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
if (args[1] === "get-item") {
  if (process.env.ITEM) console.log(JSON.stringify({ Item: JSON.parse(process.env.ITEM) }));
} else if (process.env.WRITE_ERROR) {
  console.error("\\nAn error occurred (" + process.env.WRITE_ERROR + ") when calling the UpdateItem operation: refused");
  process.exitCode = 254;
}
`;

let folder;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "rally-"));
  writeFileSync(join(folder, "aws"), FAKE_AWS, { mode: 0o755 });
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Runs a script. Gives its exit code, its outputs, and the arguments of each call to `aws`. */
function run(script, args, { item, ...env } = {}) {
  const calls = join(folder, "calls");
  const { status, stdout, stderr } = spawnSync(process.execPath, [
    fileURLToPath(new URL(`../scripts/${script}`, import.meta.url)), ...args,
  ], { encoding: "utf8", env: { PATH: folder, CALLS: calls, ...(item && { ITEM: JSON.stringify(item) }), ...env } });
  return {
    status, stdout, stderr,
    calls: existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n").map((line) => JSON.parse(line)) : [],
  };
}

const TABLE = "RallyState-test";
const LOOP_OFF = 124_500, LOOP_ON = 139_500;
/** An anchor in its loop `cycleIndex`, `ms` after the start of this loop. */
const itemAt = (ms, { cycleIndex = 1, halfTimeMs } = {}) => ({
  pk: { S: "match#fra_aus_2019" }, status: { S: "running" },
  baseStartedAt: { N: String(Date.now() - ms - (cycleIndex - 1) * (halfTimeMs ? LOOP_ON : LOOP_OFF)) },
  lastSequence: { N: "73" }, tickMs: { N: "1500" }, pauseMs: { N: "15000" },
  ...(halfTimeMs !== undefined && { halfTimeMs: { N: String(halfTimeMs) } }),
});
const dynamodb = (command, table, ...args) => [
  "dynamodb", command, "--region", "eu-west-3", "--table-name", table, "--key", '{"pk":{"S":"match#fra_aus_2019"}}', ...args,
  "--output", "json",
];
const READ = dynamodb("get-item", TABLE, "--consistent-read");

describe("set-half-time.mjs", () => {
  const set = (args, options) => run("set-half-time.mjs", args, { RALLY_TABLE: TABLE, ...options });

  test("needs RALLY_TABLE, and calls nothing without it", () => {
    const { status, stderr, calls } = set(["15000"], { RALLY_TABLE: "" });
    expect(status).toBe(1);
    expect(stderr).toContain("RALLY_TABLE is required");
    expect(calls).toEqual([]);
  });

  test.each([[[]], [["10000"]], [["-1"]], [["on"]], [["15000.0"]], [[""]], [["15000", "0"]]])("refuses %j, and calls nothing", (args) => {
    const { status, stderr, calls } = set(args);
    expect(status).toBe(1);
    expect(stderr).toContain("Give 15000 to switch the half-time on, or 0 to switch it off.");
    expect(calls).toEqual([]);
  });

  test.each([
    { value: "0", halfTimeMs: undefined, state: "off" },
    { value: "0", halfTimeMs: 0, state: "off" },
    { value: "15000", halfTimeMs: 15_000, state: "on (15000 ms)" },
  ])("$value writes nothing when the table says $halfTimeMs", ({ value, halfTimeMs, state }) => {
    const { status, stdout, calls } = set([value], { item: itemAt(60_000, { cycleIndex: 7, halfTimeMs }) });
    expect(status).toBe(0);
    expect(stdout).toBe(
      `Table:     ${TABLE}\nLoop:      7\nHalf-time: ${state}\nThe half-time is already ${state}: nothing written.\n`);
    expect(calls).toEqual([READ]);
  });

  test.each([
    { value: "15000", halfTimeMs: undefined, from: "off", to: "on (15000 ms)", loopMs: LOOP_ON },
    { value: "0", halfTimeMs: 15_000, from: "on (15000 ms)", to: "off", loopMs: LOOP_OFF },
  ])("$value writes both fields in a single update, and starts the next loop", ({ value, halfTimeMs, from, to, loopMs }) => {
    const item = itemAt(60_000, { cycleIndex: 7, halfTimeMs });
    const before = Date.now();
    const { status, stdout, stderr, calls } = set([value], { item });
    const after = Date.now();
    expect({ status, stderr }).toEqual({ status: 0, stderr: "" });
    expect(stdout).toBe(`Table:     ${TABLE}\nLoop:      7\nHalf-time: ${from}\n`
      + `The half-time is now ${to}. Loop 8 has started.\nWait one minute, then reload the page.\n`);

    const values = JSON.parse(calls[1]?.[13] ?? "{}");
    const base = Number(values[":baseStartedAt"]?.N);
    expect(calls).toEqual([READ, dynamodb("update-item", TABLE,
      "--update-expression", "SET halfTimeMs = :halfTimeMs, baseStartedAt = :baseStartedAt",
      "--condition-expression", "baseStartedAt = :previous",
      "--expression-attribute-values",
      `{":halfTimeMs":{"N":"${value}"},":baseStartedAt":{"N":"${base}"},":previous":{"N":"${item.baseStartedAt.N}"}}`)]);
    expect(base + 7 * loopMs).toBeGreaterThanOrEqual(before); // loop 8 starts while the script runs
    expect(base + 7 * loopMs).toBeLessThanOrEqual(after);
  });

  test("says that the anchor has changed when the condition fails", () => {
    const { status, stdout, stderr, calls } = set(["15000"], { item: itemAt(60_000), WRITE_ERROR: "ConditionalCheckFailedException" });
    expect(status).toBe(1);
    expect(stderr).toBe("The anchor has changed since it was read: nothing written. Run the script again.\n");
    expect(stdout).not.toContain("is now");
    expect(calls).toHaveLength(2);
  });

  test("gives the reason of any other failure", () => {
    const { status, stderr } = set(["15000"], { item: itemAt(60_000), WRITE_ERROR: "AccessDeniedException" });
    expect(status).toBe(1);
    expect(stderr).toContain("update-item: An error occurred (AccessDeniedException)");
  });

  test("does not create a missing anchor", () => {
    const { status, stderr, calls } = set(["15000"]);
    expect(status).toBe(1);
    expect(stderr).toBe(`No anchor in ${TABLE}: nothing to change.\n`);
    expect(calls).toEqual([READ]);
  });
});

describe("derive.mjs", () => {
  test.each([
    { label: "the first loop is 1", ms: 9_000, options: {}, output: /^cycle #1 .* seq  7\/73  PLAYING  \(loop \+(9|10|11)s\)\n$/ },
    { label: "the half-time", ms: 50_000, options: { cycleIndex: 3, halfTimeMs: 15_000 },
      output: /^cycle #3 .* seq 31\/73  HALF TIME \(1[012]s left\)  \(loop \+5[01]s\)\n$/ },
    { label: "the final break", ms: 128_000, options: { halfTimeMs: 15_000 }, output: /^cycle #1 .* seq 73\/73  PAUSE \(final\) / },
  ])("prints $label", ({ ms, options, output }) => {
    const { status, stdout, calls } = run("derive.mjs", [], { item: itemAt(ms, options) });
    expect(status).toBe(0);
    expect(stdout).toMatch(output);
    expect(calls).toEqual([dynamodb("get-item", "RallyState")]);
  });
});
