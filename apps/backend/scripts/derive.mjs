// Reader: derives the loop and the sequence from the anchor, with the clock of the engine. Neither is stored.
import { deriveClock, halfTimeLeftOf, loopStartOf } from "../../../packages/engine/src/clock.ts";
import { readAnchor } from "./anchor.mjs";

const TABLE = process.env.RALLY_TABLE || "RallyState";

let anchor;
try {
  anchor = readAnchor(TABLE);
} catch (e) { console.error(e.message); process.exit(1); }
if (!anchor) { console.log("No anchor (invoke the Lambda once to seed it)."); process.exit(0); }

const now = Date.now();
const { lastSequence } = anchor;
const { cycleIndex, seq, paused } = deriveClock(anchor, now);
const halfTimeLeft = halfTimeLeftOf(anchor, now);
const within = now - loopStartOf(anchor, cycleIndex); // position WITHIN that loop

const phase = paused ? "PAUSE (final)"
  : halfTimeLeft > 0 ? `HALF TIME (${Math.ceil(halfTimeLeft / 1000)}s left)`
  : "PLAYING";

const bar = "█".repeat(Math.round((seq / lastSequence) * 24)).padEnd(24, "·");
console.log(`cycle #${cycleIndex}  [${bar}]  seq ${String(seq).padStart(2)}/${lastSequence}  ${phase}  (loop +${(within/1000).toFixed(0)}s)`);
