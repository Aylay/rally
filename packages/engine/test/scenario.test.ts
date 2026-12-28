import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import {
  BOTS, SEED_EVENTS, botPick, deriveState, feedIdOf, feedOf, mergeFeed, resultOf, sequenceStartOf, tallyAtLock,
  tallyOf, type ClockTiming, type FeedMessage, type FeedSend, type MatchPrediction,
} from "../src/index";
import { BRONZE, H1_TOP_SCORER, PREDICTIONS, Q1_LEADER } from "./predictions.fixture";

// The rules are written by hand here, never imported from scenario.ts: a list that changes there
// has to fail here.
const WITH_HALF_TIME: ClockTiming = { lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 15_000 };
const WITHOUT_HALF_TIME: ClockTiming = { lastSequence: 73, tickMs: 1500, pauseMs: 15_000 };

const CAN_BE_LATE = [
  3, 4, 5, 6, 18, 19, 25, 26,
  33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51,
  54, 55, 61, 62, 63, 64, 65, 66, 67,
];

// The wrong version of each basket, by sequence.
const GIVEN_TO_MILLS: Record<number, object> = {
  29: { playerId: "player_mills", descriptionEn: "Mills — 2 pts" },
  30: { playerId: "player_mills", descriptionEn: "Mills — 2 pts" },
};
const WRONG_VALUES: Record<number, object> = {
  35: { type: "shot_3pts", descriptionEn: "Batum — 3 pts" },
  36: { type: "shot_3pts", descriptionEn: "Dellavedova — 3 pts" },
  37: { type: "shot_3pts", descriptionEn: "Ingles — 3 pts" },
  40: { type: "shot_3pts", descriptionEn: "Landale — 3 pts" },
  41: { type: "shot_2pts", descriptionEn: "Fournier — 2 pts" },
  42: { type: "shot_3pts", descriptionEn: "Baynes — 3 pts" },
  44: { type: "shot_2pts", descriptionEn: "Batum — 2 pts" },
  61: { type: "shot_2pts", descriptionEn: "Albicy — 2 pts" },
  62: { type: "shot_3pts", descriptionEn: "Mills — 3 pts" },
};

const json = JSON.stringify;
const CORRECT_WINNERS = new Map([[Q1_LEADER, "team_aus"], [H1_TOP_SCORER, "player_ingles"], [BRONZE, "team_fra"]]);
const result = (winner: string, isOfficial: boolean) => json({ winners: [winner], isOfficial });

// The match as the feed must give it: word for word, without the French descriptions.
const REAL_EVENTS = SEED_EVENTS.map(({ descriptionFr: _descriptionFr, ...event }) => event);
const REAL_JSON = REAL_EVENTS.map((event) => json(event));
const REAL_MATCH = json(REAL_EVENTS);
const FEED_EVENTS = REAL_EVENTS.map(({ matchId: _matchId, ...event }) => event);
const FEED_JSON = FEED_EVENTS.map((event) => json(event));

const real = new Map(PREDICTIONS.map((p) => {
  const tally = tallyOf(deriveState(SEED_EVENTS, p.lockAtSequence), p.resolveOn);
  return [p, { stateAtLock: json(deriveState(SEED_EVENTS, p.lockAtSequence)), tally, tallyJson: json(tally) }];
}));

const picksOf = (cycleIndex: number, p: MatchPrediction, tally: Record<string, number>) =>
  BOTS.map((bot) => botPick(cycleIndex, p.id, bot, p.options, tally)).join();

interface Observed { late: number[]; wrong: number[]; usual: number[]; lateBy: number[]; repeatedBy: number[]; }

/** Every rule that the loop breaks, in words, and what was seen in it. */
function review(cycleIndex: number, timing: ClockTiming, officialTimes: number[], latestSend: number) {
  const problems: string[] = [];
  const check = (isRight: boolean, rule: string) => { if (!isRight) problems.push(rule); };
  const seen: Observed = { late: [], wrong: [], usual: [], lateBy: [], repeatedBy: [] };
  const isOdd = cycleIndex % 2 === 1;
  const sends = feedOf(cycleIndex, timing);
  const start = (sequence: number) => sequenceStartOf(timing, sequence);
  const knownAt = (ms: number) => sends.filter((s) => s.sentAt <= ms).map((s) => s.message);

  // Order, times and repeats.
  const first = new Map<string, FeedMessage>();
  const repeated = new Set<string>();
  sends.forEach(({ sentAt, message }, i) => {
    const id = feedIdOf(message);
    const previous = sends[i - 1];
    check(Number.isInteger(sentAt) && Number.isInteger(message.at) && sentAt >= 0, `${id}: whole milliseconds`);
    check(!previous || previous.sentAt < sentAt || (previous.sentAt === sentAt && feedIdOf(previous.message) < id),
      `${id}: sorted by time, then by id`);
    const known = first.get(id);
    if (!known) {
      check(sentAt === message.at, `${id}: first sent at its planned time`);
      first.set(id, message);
      return;
    }
    check(!repeated.has(id), `${id}: repeated once`);
    check(json(known) === json(message), `${id}: repeated as it was`);
    check(sentAt - message.at >= 200 && sentAt - message.at <= 2_000, `${id}: repeated 200 to 2,000 ms later`);
    repeated.add(id);
    seen.repeatedBy.push(sentAt - message.at);
  });
  check(repeated.size >= 2 && repeated.size <= 4, "2 to 4 repeated messages");
  const last = sends[sends.length - 1].sentAt;
  check(last < 135_000 && last <= latestSend, `nothing sent after ${latestSend} ms`);

  // First versions: usual, late or wrong.
  const delays: number[] = [];
  const wrongVersions = isOdd ? GIVEN_TO_MILLS : WRONG_VALUES;
  FEED_EVENTS.forEach((event, i) => {
    const { sequence } = event;
    const message = first.get(`event#${String(sequence).padStart(3, "0")}#1`);
    if (message?.kind !== "event") { check(false, `${sequence}: sent`); return; }
    const delay = message.at - start(sequence);
    delays[sequence] = delay;
    const isLate = delay > 600;
    if (isLate) {
      seen.late.push(sequence);
      seen.lateBy.push(delay);
      check(CAN_BE_LATE.includes(sequence), `${sequence}: must not be late`);
      check(delay >= 3_000 && delay <= 6_000, `${sequence}: 3,000 to 6,000 ms late`);
    } else {
      seen.usual.push(delay);
      check(delay >= 50, `${sequence}: at least 50 ms after its start`);
    }
    if (json(message.event) !== FEED_JSON[i]) {
      seen.wrong.push(sequence);
      check(sequence in wrongVersions, `${sequence}: must not be wrong`);
      check(json(message.event) === json({ ...event, ...wrongVersions[sequence] }), `${sequence}: consistent wrong version`);
      check(!isLate, `${sequence}: late and wrong`);
    }
  });
  check(seen.late.length === 1 || seen.late.length === 2, "1 or 2 late baskets");
  check(isOdd ? json(seen.wrong) === "[29,30]" : seen.wrong.length === 1, "the wrong baskets of the loop");

  // Corrections and official messages: nothing else is sent.
  const corrections = seen.wrong.map((sequence): FeedMessage => ({
    kind: "event",
    rev: 2,
    at: isOdd ? start(31) + 5_250 : start(sequence + 5) + delays[sequence],
    event: FEED_EVENTS[sequence - 1],
  }));
  const officials = [16, 31, 72].map((through, i): FeedMessage => ({
    kind: "official", through, corrections: [0, isOdd ? 2 : 0, isOdd ? 2 : 1][i], at: officialTimes[i],
  }));
  for (const expected of [...corrections, ...officials]) {
    check(json(first.get(feedIdOf(expected))) === json(expected), `${feedIdOf(expected)}: as planned`);
  }
  check(first.size === 73 + corrections.length + 3, "no other message");

  // The match, once everything is received.
  const all = sends.map((s) => s.message);
  const events = mergeFeed(all);
  const { scoreByTeam, pointsByPlayer } = deriveState(events);
  check(json(events) === REAL_MATCH, "ends on the real match");
  check(scoreByTeam.team_fra === 67 && scoreByTeam.team_aus === 59, "ends on 67-59");
  check(pointsByPlayer.player_decolo === 19 && pointsByPlayer.player_ingles === 17 && pointsByPlayer.player_mills === 15,
    "ends on the real points");

  PREDICTIONS.forEach((p, i) => {
    const { stateAtLock, tally, tallyJson } = real.get(p)!;
    const winner = CORRECT_WINNERS.get(p)!;

    // Picks close on a complete and correct score.
    const atLock = mergeFeed(knownAt(start(p.lockAtSequence) + 600)).filter((e) => e.sequence <= p.lockAtSequence);
    check(atLock.length === p.lockAtSequence && json(deriveState(atLock)) === stateAtLock, `${p.id}: exact score at the lock`);
    const locked = tallyAtLock(p, all, timing);
    check(json(locked) === tallyJson, `${p.id}: tally at the lock`);
    check(locked !== null && picksOf(cycleIndex, p, locked) === picksOf(cycleIndex, p, tally), `${p.id}: picks of the bots`);

    // The result, at every instant that can change it.
    const resolvedAt = start(p.resolveAtSequence) + 600;
    const provisional = isOdd && p === H1_TOP_SCORER ? "player_mills" : winner;
    const correctedAt = isOdd && p === H1_TOP_SCORER ? start(31) + 5_250 : resolvedAt;
    check(json(resultOf(p, knownAt(resolvedAt))) === result(provisional, false), `${p.id}: provisional result`);
    const instants = new Set(sends
      .filter(({ sentAt, message }) => sentAt > resolvedAt
        && (message.kind === "official" || message.event.sequence <= p.resolveAtSequence))
      .map((s) => s.sentAt));
    for (const ms of [...instants, last]) {
      const expected = result(ms < correctedAt ? provisional : winner, ms >= officialTimes[i]);
      check(json(resultOf(p, knownAt(ms))) === expected, `${p.id}: result at ${ms} ms`);
    }
  });
  return { problems, seen };
}

const byNumber = (a: number, b: number) => a - b;
const distinct = (values: number[]) => [...new Set(values)].sort(byNumber);
const boundsOf = (values: number[]) => values.reduce(([min, max], v) => [Math.min(min, v), Math.max(max, v)], [Infinity, -Infinity]);

describe("every loop follows the script", () => {
  test.each([
    { name: "10,000 loops with the half-time", loops: 10_000, timing: WITH_HALF_TIME,
      officialTimes: [31_500, 54_000, 130_500], latestSend: 132_500 },
    { name: "1,000 loops without it", loops: 1_000, timing: WITHOUT_HALF_TIME,
      officialTimes: [31_500, 54_000, 115_500], latestSend: 117_500 },
  ])("$name", { timeout: 60_000 }, ({ loops, timing, officialTimes, latestSend }) => {
    const total: Observed = { late: [], wrong: [], usual: [], lateBy: [], repeatedBy: [] };
    for (let cycleIndex = 1; cycleIndex <= loops; cycleIndex++) {
      const { problems, seen } = review(cycleIndex, timing, officialTimes, latestSend);
      expect(problems, `loop ${cycleIndex}`).toEqual([]);
      for (const key of Object.keys(total) as (keyof Observed)[]) total[key].push(...seen[key]);
    }
    expect(CAN_BE_LATE).toHaveLength(36);
    expect(distinct(total.late)).toEqual(CAN_BE_LATE);
    expect(distinct(total.wrong)).toEqual([29, 30, 35, 36, 37, 40, 41, 42, 44, 61, 62]);
    if (loops < 10_000) return;
    // Enough loops to reach every bound, both included.
    expect(boundsOf(total.usual)).toEqual([50, 600]);
    expect(boundsOf(total.lateBy)).toEqual([3_000, 6_000]);
    expect(boundsOf(total.repeatedBy)).toEqual([200, 2_000]);
  });
});

describe("the script of a loop", () => {
  test("is the same on every call, even if a caller changes what it got", () => {
    for (const cycleIndex of [1, 2]) {
      const before = json(feedOf(cycleIndex, WITH_HALF_TIME));
      const sends = feedOf(cycleIndex, WITH_HALF_TIME);
      expect(json(sends)).toBe(before);
      for (const send of sends) {
        send.sentAt = 0;
        send.message.at = 0;
        if (send.message.kind === "event") Object.assign(send.message.event, { type: "free_throw", descriptionEn: "" });
        else send.message.corrections = 99;
      }
      sends.length = 0;
      expect(json(feedOf(cycleIndex, WITH_HALF_TIME))).toBe(before);
    }
  });

  test("stays under 32 KB, even for the heaviest of 200 loops", () => {
    const sizes = Array.from({ length: 200 }, (_, i) => Buffer.byteLength(json(feedOf(i + 1, WITH_HALF_TIME))));
    expect(Math.max(...sizes)).toBeLessThan(32 * 1024);
  });
});

// The site and the server are deployed at different times, and both must play the same script.
// A change of the script must therefore always show in a pull request, never happen by accident:
// if these tests fail, either undo the change or update them on purpose.
describe("frozen loops", () => {
  // What is not a usual first version, in sending order: `time id: what`.
  function incidentsOf(sends: FeedSend[]): string[] {
    const known = new Set<string>();
    return sends.flatMap(({ sentAt, message }) => {
      const id = feedIdOf(message);
      const isRepeat = known.has(id);
      known.add(id);
      if (isRepeat) return [`${sentAt} ${id}: repeated`];
      if (message.kind === "official") return [`${sentAt} ${id}: official, corrections: ${message.corrections}`];
      const { event, rev, at } = message;
      if (rev > 1) return [`${sentAt} ${id}: corrected, ${event.descriptionEn}`];
      if (event.descriptionEn !== SEED_EVENTS[event.sequence - 1].descriptionEn) return [`${sentAt} ${id}: wrong, ${event.descriptionEn}`];
      return at - sequenceStartOf(WITH_HALF_TIME, event.sequence) > 600 ? [`${sentAt} ${id}: late`] : [];
    });
  }

  test("loops 1 to 10 have not changed", () => {
    const loops = Array.from({ length: 10 }, (_, i) => feedOf(i + 1, WITH_HALF_TIME));
    expect(createHash("sha256").update(json(loops)).digest("hex")).toBe("1e948f24ccad8ddf17035ee136f903bdf4110c7a8af770c304ff694c0253bbf3");
  });

  test("the incidents of loop 1", () => {
    expect(incidentsOf(feedOf(1, WITH_HALF_TIME))).toEqual([
      "4330 event#003#1: repeated",
      "31500 official#016: official, corrections: 0",
      "42106 event#029#1: wrong, Mills — 2 pts",
      "43937 event#030#1: wrong, Mills — 2 pts",
      "50250 event#029#2: corrected, Ingles — 2 pts",
      "50250 event#030#2: corrected, Ingles — 2 pts",
      "50940 event#029#2: repeated",
      "54000 official#031: official, corrections: 2",
      "77106 event#040#1: late",
      "117674 event#068#1: repeated",
      "130500 official#072: official, corrections: 2",
    ]);
  });

  test("the incidents of loop 2", () => {
    expect(incidentsOf(feedOf(2, WITH_HALF_TIME))).toEqual([
      "31500 official#016: official, corrections: 0",
      "54000 official#031: official, corrections: 0",
      "79748 event#044#1: wrong, Batum — 2 pts",
      "87248 event#044#2: corrected, Batum — 3 pts",
      "87938 event#044#2: repeated",
      "91927 event#050#1: late",
      "93786 event#053#1: repeated",
      "115404 event#064#1: late",
      "130500 official#072: official, corrections: 1",
    ]);
  });
});
