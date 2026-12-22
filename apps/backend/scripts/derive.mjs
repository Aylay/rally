// Reader: derives the loop and the sequence from the base anchor (modulo). Neither is stored.
import { execSync } from "node:child_process";

const REGION = process.env.AWS_REGION || "eu-west-3";
const TABLE = process.env.RALLY_TABLE || "RallyState";
const PK = "match#fra_aus_2019";

let item;
try {
  const raw = execSync(
    `aws dynamodb get-item --region ${REGION} --table-name ${TABLE} ` +
    `--key '{"pk":{"S":"${PK}"}}' --output json`,
    { encoding: "utf8" }
  );
  item = JSON.parse(raw).Item;
} catch (e) { console.error("get-item:", e.message.split("\n")[0]); process.exit(1); }
if (!item) { console.log("No anchor (invoke the Lambda once to seed it)."); process.exit(0); }

const baseStartedAt = Number(item.baseStartedAt.N);
const tickMs  = Number(item.tickMs.N);
const lastSeq = Number(item.lastSequence.N);
const pauseMs = Number(item.pauseMs.N);

const playMs  = lastSeq * tickMs;
const cycleMs = playMs + pauseMs;

const total = Date.now() - baseStartedAt;   // time elapsed since the fixed origin
const cycleIndex = Math.floor(total / cycleMs);  // which loop (derived, starting at 0)
const within = total % cycleMs;                  // position WITHIN that loop

let phase, seq;
if (within < playMs) { phase = "PLAYING";       seq = Math.min(Math.floor(within / tickMs) + 1, lastSeq); }
else                 { phase = "PAUSE (final)"; seq = lastSeq; }

const bar = "█".repeat(Math.round((seq / lastSeq) * 24)).padEnd(24, "·");
console.log(`cycle #${cycleIndex}  [${bar}]  seq ${String(seq).padStart(2)}/${lastSeq}  ${phase}  (loop +${(within/1000).toFixed(0)}s)`);
