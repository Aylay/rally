// Switches the half-time on (15000) or off (0) on an existing anchor:
//   RALLY_TABLE=<table> node apps/backend/scripts/set-half-time.mjs 15000
// The match starts its next loop at once.
import { deriveClock } from "../../../packages/engine/src/clock.ts";
import { onAnchor, readAnchor } from "./anchor.mjs";
import { switchHalfTime } from "./half-time.mjs";

const VALUES = ["0", "15000"];
const stateOf = (halfTimeMs) => (halfTimeMs > 0 ? `on (${halfTimeMs} ms)` : "off");

function run(args, table) {
  if (args.length !== 1 || !VALUES.includes(args[0])) throw new Error("Give 15000 to switch the half-time on, or 0 to switch it off.");
  // No default table here: a write must never reach production by oversight.
  if (!table) throw new Error("RALLY_TABLE is required: name the table to change.");
  const halfTimeMs = Number(args[0]);

  const anchor = readAnchor(table, "--consistent-read");
  if (!anchor) throw new Error(`No anchor in ${table}: nothing to change.`);
  const now = Date.now();
  console.log(`Table:     ${table}`);
  console.log(`Loop:      ${deriveClock(anchor, now).cycleIndex}`);
  console.log(`Half-time: ${stateOf(anchor.halfTimeMs)}`);
  if (anchor.halfTimeMs === halfTimeMs) return console.log(`The half-time is already ${stateOf(halfTimeMs)}: nothing written.`);

  const change = switchHalfTime(anchor, halfTimeMs, now);
  try {
    onAnchor("update-item", table,
      "--update-expression", "SET halfTimeMs = :halfTimeMs, baseStartedAt = :baseStartedAt",
      "--condition-expression", "baseStartedAt = :previous",
      "--expression-attribute-values", JSON.stringify({
        ":halfTimeMs": { N: String(change.halfTimeMs) },
        ":baseStartedAt": { N: String(change.baseStartedAt) },
        ":previous": { N: String(anchor.baseStartedAt) },
      }));
  } catch (e) {
    if (!e.message.includes("ConditionalCheckFailedException")) throw e;
    throw new Error("The anchor has changed since it was read: nothing written. Run the script again.");
  }
  console.log(`The half-time is now ${stateOf(halfTimeMs)}. Loop ${deriveClock({ ...anchor, ...change }, now).cycleIndex} has started.`);
  console.log("Wait one minute, then reload the page.");
}

try {
  run(process.argv.slice(2), process.env.RALLY_TABLE);
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
