// Whole made-up matches with the source of the product, then their recordings replayed.
// Each group has its own test file, so that they run at the same time.
import { expect, test } from "vitest";
import { compareTimes, scriptMatch } from "../../../packages/engine/src/index.ts";
import { watchLiveLogs } from "./live-world.mjs";
import { answersById, createMadeUpWorld } from "./made-up-world.mjs";

const MATCHES = 15; // in each group
const SPEEDS = [10, 1, 10, 2, 10, 3, 10, 5, 10, 7, 10, 13, 20, 17, 10]; // each group has 7 matches at speed 10

const GROUPS = {
  calm: {},
  corrected: { corrections: 0.2 },
  outage: { hasOutage: true },
  "corrected-outage": { corrections: 0.2, hasOutage: true },
  killed: { isKilled: true },
};

/** The totals of the script, from the points that stand at the end. */
function truthOf({ script, corrections }) {
  const totals = { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } };
  for (const { side, kind } of scriptMatch(String(script), { corrections }).plays) totals[side][kind] += 1;
  return totals;
}

export function testGroup(group) {
  const { corrections = 0, hasOutage, isKilled } = GROUPS[group];
  const { logged } = watchLiveLogs();
  test(`${group}, ${MATCHES} made-up matches: the right score, no wrong answer, and the same result once replayed`, async () => {
    const wrong = [];
    const seen = { launches: 0, relays: 0, same: 0, unknown: 0 };
    for (let i = 0; i < MATCHES; i++) {
      const script = 1 + i + 1_000 * Object.keys(GROUPS).indexOf(group);
      const speed = SPEEDS[i];
      const world = createMadeUpWorld({ seed: `${group}:${i}` });
      const tell = (what) => wrong.push(`${group} ${script}, speed ${speed}: ${what}`);
      const command = { script, speed, ...(corrections > 0 && { corrections }) };
      const realSeconds = Math.floor(9_000 / speed);
      if (hasOutage) command.outage = [world.between(0, Math.min(3_600, realSeconds)), world.between(5, 400)];
      if (isKilled) {
        const kill = () => { for (const listener of world.listeners) if (!listener.isDone) listener.isDead = true; };
        for (let k = 0; k < 2; k++) world.at(world.now + 1000 * world.between(60, realSeconds), kill);
      }
      const before = logged().length;
      const { matchId, expected } = await world.play(command);
      const lines = logged().slice(before);
      const state = world.stateOf(matchId);
      if (world.failure) tell(world.failure.stack);
      if (JSON.stringify(expected) !== JSON.stringify(truthOf({ script, corrections }))) tell("the answer of the guard is wrong");
      if (JSON.stringify(state.totals) !== JSON.stringify(expected)) tell("wrong total");
      const [check, ...others] = lines.filter(({ reason }) => reason === "script-checked");
      if (!check?.isRight || check.wrong > 0 || others.length > 0) tell(`verdict ${JSON.stringify(check)}`);
      const unknown = state.plays.filter(({ from, to }) => compareTimes(from, to) !== 0).length;
      if (check?.unknownPlays !== unknown) tell("wrong count of unknown moments");
      if (!hasOutage && !isKilled && (unknown > 0 || check?.same !== 21)) tell(`${unknown} unknown moments`);
      const relays = lines.filter(({ reason, cause }) => reason === "launch" && cause === "relay").length;
      if (speed === 10 && !isKilled && relays === 0) tell("no relay");
      if (isKilled && !world.listeners.some(({ isDead }) => isDead)) tell("nobody was killed");
      if (world.outside.length > 0) tell(`called ${world.outside}`);
      if (lines.some(({ reason }) => ["failed", "recording-failed", "table-failed", "launch-failed"].includes(reason))) tell("a failure was logged");

      const tables = JSON.stringify([[...world.items], [...world.plays], [...world.recordings]]);
      const launches = world.launches.length;
      const from = world.requests.length;
      const replayed = await world.replay(matchId);
      const requests = world.requests.slice(from);
      if (requests.some(({ operation }) => !["GetItem", "Query"].includes(operation)) || world.launches.length > launches) tell("the replay wrote something");
      if (JSON.stringify([[...world.items], [...world.plays], [...world.recordings]]) !== tables) tell("the replay changed a table");
      if (JSON.stringify(replayed.totals) !== JSON.stringify(expected) || !replayed.isConfirmed) tell("the replay has a wrong score");
      const isSame = JSON.stringify([replayed.totals, replayed.answers]) === JSON.stringify([state.totals, answersById(state)]);
      if (replayed.isSame !== isSame) tell("`isSame` is wrong");
      if (!isKilled && !replayed.isSame) tell("the replay gives another result");

      seen.launches += launches;
      seen.relays += relays;
      seen.same += replayed.isSame ? 1 : 0;
      seen.unknown += unknown;
    }
    if (process.env.SHOW_SHARES) process.stdout.write(`${group}: ${MATCHES} matches, ${JSON.stringify(seen)}\n`);
    expect(wrong).toEqual([]);
  }, 60_000);
}
