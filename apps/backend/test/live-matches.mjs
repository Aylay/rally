// Whole made-up matches with everything together: the guard, the listeners, the tables and the source.
// Each group has its own test file, so that they run at the same time.
import { expect, test } from "vitest";
import {
  FOOTBALL_QUESTIONS, answersOf, compareTimes, makeRng, scriptMatch,
} from "../../../packages/engine/src/index.ts";
import { MAX_OPENS } from "../src/live/matches.mjs";
import { watchLiveLogs, HOUR, MINUTE } from "./live-world.mjs";
import { START, createListenWorld } from "./listen-world.mjs";

const MATCHES = 50; // in each group
const END = START + 5 * HOUR;

// --- The truth, from the exact points of the script and nothing of the code under test. ---

export function truthOf({ kind, quarter, from, until }, plays) {
  const counted = plays.filter(({ time }) => (quarter === null || time.quarter === quarter)
    && (from === null || time.clock >= from) && (until === null || time.clock < until));
  const goals = counted.filter((play) => play.kind === "goal");
  if (kind === "goals") return [goals.length < 6 ? "low" : goals.length < 8 ? "mid" : "high"];
  if (kind === "first") return goals.length === 0 ? [] : [goals.reduce((a, b) => (b.time.clock < a.time.clock ? b : a)).side];
  const pointsOf = (side) => counted.reduce((sum, play) => sum + (play.side !== side ? 0 : play.kind === "goal" ? 6 : 1), 0);
  const [home, away] = [pointsOf("home"), pointsOf("away")];
  if (home === away) return kind === "window" ? ["level"] : ["home", "away"];
  return [home > away ? "home" : "away"];
}

/** The true points that no play of the table can be: each play stands for one point, inside its interval. */
function unmatched(plays, truth) {
  const left = [...plays];
  return [...truth].sort((a, b) => compareTimes(a.time, b.time)).filter(({ side, kind, time }) => {
    const [first] = left.filter((play) => play.side === side && play.kind === kind
      && compareTimes(play.from, time) <= 0 && compareTimes(time, play.to) <= 0).sort((a, b) => compareTimes(a.to, b.to));
    if (!first) return true;
    left.splice(left.indexOf(first), 1);
    return false;
  });
}

// --- What happens to each match ---

const isSave = (operation, input) => operation === "TransactWriteItems" || (input.TableName !== "L" && input.ExpressionAttributeValues?.[":rev"] !== undefined);

const GROUPS = {
  calm: { disturb() {} },
  killed: { disturb(world, kickoff, lastAt) {
    const { between, rng } = world;
    let armed = 0;
    for (let i = between(4, 8); i > 0; i--) {
      world.at(between(START - 10 * MINUTE, lastAt), () => {
        if (rng() < 0.5) armed += 1; // during the next write
        else for (const listener of world.listeners) if (!listener.isDone && !listener.isDead && rng() < 0.8) world.kill(listener);
      });
    }
    world.onRequest = (operation, input) => {
      if (armed === 0 || !isSave(operation, input)) return undefined;
      armed -= 1;
      return rng() < 0.5 ? "killed" : "killed-lost";
    };
  } },
  cut: { disturb(world, kickoff, lastAt) {
    const { between, rng } = world;
    let outage; // what the source answers for a few minutes
    for (let i = between(3, 7); i > 0; i--) {
      world.at(between(START - 5 * MINUTE, lastAt), () => {
        const draw = rng();
        for (const connection of world.connections()) {
          if (draw < 0.35) connection.isMute = true;
          else connection.close(rng() < 0.5 ? undefined : Object.assign(new TypeError("terminated"), { cause: { code: "UND_ERR_SOCKET" } }));
        }
        if (draw < 0.7) return;
        outage = [500, 503, "unreachable", "silent"][between(0, 3)];
        world.at(world.now + between(MINUTE, 5 * MINUTE), () => { outage = undefined; });
      });
    }
    world.onOpen = () => outage;
    world.copies = () => (rng() < 0.4 ? 2 : 1);
    world.onRequest = (operation, input, { launch }) => {
      const draw = rng();
      if (!launch || draw > 0.03) return undefined; // the guard is left alone
      return draw < 0.01 ? "fail" : draw < 0.02 ? "lost" : "late";
    };
  } },
  corrected: { corrections: 0.1, disturb() {} },
};

async function play(group, seed) {
  const { corrections = 0, disturb } = GROUPS[group];
  const rng = makeRng(`${seed}:match`);
  const { messages, plays } = scriptMatch(seed, { corrections });
  // Two events that the engine does not use.
  const last = messages.at(-1).at;
  const others = [{ at: last, event: "complete", data: { complete: 100 } }, { at: last, event: "winner", data: { winner: "Home" } }];
  const kickoff = START + Math.floor(rng() * 3 * MINUTE);
  const world = createListenWorld({
    seed, kickoff, messages: [...messages, ...others],
    latency: () => 5 + Math.floor(rng() * 96), lag: () => Math.floor(rng() * 2_000),
  });
  disturb(world, kickoff, kickoff + last);
  world.startGuards();
  await world.run(END, () => world.isEnded() && world.listeners.every(({ isDead, isDone }) => isDead || isDone));
  return { world, plays };
}

export function testGroup(group) {
  const { logged } = watchLiveLogs();
  test(`${group}, ${MATCHES} matches: the right total, no point lost or added, and no wrong answer`, async () => {
    const wrong = [];
    const seen = { answers: 0, unanswered: 0, plays: 0, unknown: 0 };
    for (let i = 0; i < MATCHES; i++) {
      const seed = `${group}:${i}`;
      const { world, plays: truth } = await play(group, seed);
      const tell = (what) => wrong.push(`${seed}: ${what}`);
      world.faults.forEach(tell);
      if (world.live()?.phase !== "full" || !world.live().endedAt) {
        tell(`stopped in ${world.live()?.phase}`);
        continue;
      }
      const state = world.state();
      const totals = { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } };
      for (const { side, kind } of truth) totals[side][kind] += 1;
      if (JSON.stringify(state.totals) !== JSON.stringify(totals)) tell("wrong total");
      if (state.plays.length !== truth.length) tell(`${state.plays.length} plays instead of ${truth.length}`);
      const missing = unmatched(state.plays, truth).length;
      if (missing) tell(`${missing} points out of their interval`);
      for (const question of FOOTBALL_QUESTIONS) {
        const answers = answersOf(question, state);
        const right = truthOf(question, truth);
        seen.answers += 1;
        if (answers?.join() === right.join()) continue;
        if (answers?.length === 0 || (question.id === "match" && !state.isConfirmed)) seen.unanswered += 1;
        else tell(`${question.id}: ${answers} instead of ${right}`);
      }
      if (Object.keys(world.closed()).length !== FOOTBALL_QUESTIONS.length) tell("a question is still open");
      if (world.maxConnections > 2 || world.live().opens > MAX_OPENS) tell(`${world.maxConnections} connections, ${world.live().opens} openings`);

      const unknown = state.plays.filter(({ from, to }) => compareTimes(from, to) !== 0).length;
      seen.plays += state.plays.length;
      seen.unknown += unknown;
      if (group === "calm" && (unknown > 0 || state.correctedAt !== null)) tell(`${unknown} unknown moments, corrected at ${state.correctedAt}`);
      if (group === "calm" && !(world.launches.length > 10)) tell("too few relays");
      if (group === "killed" && !world.listeners.some(({ isDead }) => isDead)) tell("nobody was killed");
    }
    const share = (part, whole) => Math.round((10_000 * part) / whole) / 100;
    if (process.env.SHOW_SHARES) process.stdout.write(`${group}: ${MATCHES} matches, ${share(seen.unanswered, seen.answers)}% unanswered, ${share(seen.unknown, seen.plays)}% unknown moments\n`);
    expect(wrong).toEqual([]);
    expect(logged().filter(({ reason }) => reason === "failed" || reason === "launch-failed")).toEqual([]);
    // They only guard against a rule that gives up too often.
    expect(share(seen.unanswered, seen.answers)).toBeLessThanOrEqual({ calm: 0, corrected: 0 }[group] ?? 25);
  }, 60_000);
}
