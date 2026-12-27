// Reaches the shared anchor with the `aws` command, for the scripts of this folder.
import { execFileSync } from "node:child_process";

const REGION = process.env.AWS_REGION || "eu-west-3";
const KEY = JSON.stringify({ pk: { S: "match#fra_aus_2019" } });

/** Runs a DynamoDB command on the anchor of `table`. Throws an Error whose message is the reason given by `aws`. */
export function onAnchor(command, table, ...args) {
  try {
    return execFileSync("aws", [
      "dynamodb", command, "--region", REGION, "--table-name", table, "--key", KEY, ...args, "--output", "json",
    ], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (e) {
    throw new Error(`${command}: ${e.stderr?.trim() || e.message}`);
  }
}

/** The anchor, or null if it has not been seeded yet. */
export function readAnchor(table, ...args) {
  const output = onAnchor("get-item", table, ...args);
  const item = output.trim() ? JSON.parse(output).Item : undefined; // `aws` prints nothing without an item
  if (!item) return null;
  return {
    baseStartedAt: Number(item.baseStartedAt.N),
    lastSequence: Number(item.lastSequence.N),
    tickMs: Number(item.tickMs.N),
    pauseMs: Number(item.pauseMs.N),
    halfTimeMs: Number(item.halfTimeMs?.N ?? 0),
  };
}
