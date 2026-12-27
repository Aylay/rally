import { describe, expect, test } from "vitest";
import {
  BOTS, SEED_EVENTS, botPick, computeStandings, deriveState, feedIdOf, makeRng, mergeFeed, missingIn,
  resultOf, tallyAtLock, type FeedMessage,
} from "../src/index";
import { FEED, TICK_MS, knownAt, messageOf, without } from "./feed.fixture";
import { CORRECT_ANSWERS, H1_TOP_SCORER, PREDICTIONS, Q1_LEADER } from "./predictions.fixture";

// Everything that every client must agree on, in one string.
const viewOf = (messages: FeedMessage[]) => JSON.stringify({
  events: mergeFeed(messages),
  results: PREDICTIONS.map((p) => resultOf(p, messages)),
  botPicks: PREDICTIONS.map((p) => {
    const tally = tallyAtLock(p, messages, TICK_MS);
    return tally && BOTS.map((b) => botPick(1, p.id, b, p.options, tally));
  }),
  missing: missingIn(messages, FEED).map(feedIdOf),
  standings: computeStandings({
    cycleIndex: 1, seq: 73, messages, tickMs: TICK_MS, predictions: PREDICTIONS, humanPicks: { Ada: CORRECT_ANSWERS },
  }),
});

function shuffled<T>(items: T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// The messages in a random order, about a third of them received twice.
const arrival = (messages: FeedMessage[], rng: () => number) =>
  shuffled([...messages, ...messages.filter(() => rng() < 1 / 3)], rng);

describe("feed ids", () => {
  test("carry the sequence on three digits, then the version", () => {
    expect(FEED.filter((m) => m.at === 25_600).map(feedIdOf)).toEqual(["event#018#1"]);
    expect(FEED.filter((m) => m.at === 50_250).map(feedIdOf)).toEqual(["event#029#2", "event#030#2"]);
    expect(FEED.filter((m) => m.kind === "official").map(feedIdOf)).toEqual(["official#016", "official#031", "official#072"]);
  });
});

describe("merge", () => {
  test("1,000 arrivals of the whole feed give the same view", () => {
    const rng = makeRng("whole feed");
    const expected = viewOf(FEED);
    for (let i = 0; i < 1000; i++) expect(viewOf(arrival(FEED, rng))).toBe(expected);
  });

  test("1,000 arrivals with lost messages give the view of the messages received", () => {
    const rng = makeRng("lost messages");
    for (let i = 0; i < 1000; i++) {
      const lost = new Set(shuffled(FEED, rng).slice(0, 1 + Math.floor(rng() * 6)));
      const received = FEED.filter((m) => !lost.has(m));
      expect(viewOf(arrival(received, rng))).toBe(viewOf(received));
    }
  });

  test("the whole feed gives the state of the real match at every sequence", () => {
    const events = mergeFeed(FEED);
    expect(events.map((e) => e.sequence)).toEqual(SEED_EVENTS.map((e) => e.sequence));
    for (let sequence = 0; sequence <= 73; sequence++) {
      expect(deriveState(events, sequence)).toEqual(deriveState(SEED_EVENTS, sequence));
    }
  });

  test("leaves the messages untouched", () => {
    const messages = [...FEED].reverse();
    const before = structuredClone(messages);
    viewOf(messages);
    expect(messages).toEqual(before);
  });
});

describe("missing messages", () => {
  test("there are none in the whole feed", () => {
    expect(missingIn(FEED, FEED)).toEqual([]);
  });

  test("each one is given once, in planned order, even if it is planned twice", () => {
    const messages = without(FEED, "event#005#1", "official#031", "event#030#2");
    expect(missingIn(messages, [...FEED, ...FEED]).map(feedIdOf)).toEqual(["event#005#1", "event#030#2", "official#031"]);
  });

  test("a first version is missing even if its correction is known", () => {
    expect(missingIn(without(FEED, "event#029#1"), FEED).map(feedIdOf)).toEqual(["event#029#1"]);
  });
});

describe("results", () => {
  const INGLES = "player_ingles";
  const MILLS = "player_mills";

  test.each([
    { known: "up to 45,000 ms", messages: knownAt(45_000), result: null },
    { known: "up to 45,100 ms", messages: knownAt(45_100), result: { winners: [MILLS], isOfficial: false } },
    { known: "up to 50,250 ms", messages: knownAt(50_250), result: { winners: [INGLES], isOfficial: false } },
    { known: "up to 54,000 ms", messages: knownAt(54_000), result: { winners: [INGLES], isOfficial: true } },
    { known: "all but the correction of 29", messages: without(FEED, "event#029#2"),
      result: { winners: [INGLES, MILLS], isOfficial: false } },
    { known: "all but the correction of 29, with that of 30 twice",
      messages: [...without(FEED, "event#029#2"), messageOf("event#030#2")],
      result: { winners: [INGLES, MILLS], isOfficial: false } },
    { known: "all but the corrections", messages: without(FEED, "event#029#2", "event#030#2"),
      result: { winners: [MILLS], isOfficial: false } },
  ])("top scorer of the first half, messages known: $known", ({ messages, result }) => {
    expect(resultOf(H1_TOP_SCORER, messages)).toEqual(result);
  });

  test("the leader of Q1 is unknown if any of sequences 1 to 16 is missing", () => {
    for (let sequence = 1; sequence <= 16; sequence++) {
      const id = `event#${String(sequence).padStart(3, "0")}#1`;
      expect(resultOf(Q1_LEADER, without(FEED, id)), id).toBeNull();
    }
  });

  test("the leader of Q1 is official if only sequence 17 is missing", () => {
    expect(resultOf(Q1_LEADER, without(FEED, "event#017#1"))).toEqual({ winners: ["team_aus"], isOfficial: true });
  });
});

describe("tally at the lock", () => {
  // Sequence 4 is first given to Ingles, then corrected to Mills at `at`.
  const correctedAt = (at: number): FeedMessage[] => FEED.flatMap((m): FeedMessage[] =>
    m.kind === "event" && m.event.sequence === 4
      ? [{ ...m, event: { ...m.event, playerId: "player_ingles" } }, { ...m, rev: 2, at }]
      : [m]);

  test.each([
    { at: 36_000, ingles: 6, mills: 8, fournier: 4 },
    { at: 36_001, ingles: 9, mills: 5, fournier: 4 },
  ])("a correction planned at $at ms gives Ingles $ingles, Mills $mills", ({ at, ingles, mills, fournier }) => {
    expect(tallyAtLock(H1_TOP_SCORER, correctedAt(at), TICK_MS))
      .toMatchObject({ player_ingles: ingles, player_mills: mills, player_fournier: fournier });
  });

  test("is unknown without sequence 24, and does not need sequence 25", () => {
    const messages = correctedAt(36_000);
    expect(tallyAtLock(H1_TOP_SCORER, without(messages, "event#024#1"), TICK_MS)).toBeNull();
    expect(tallyAtLock(H1_TOP_SCORER, without(messages, "event#025#1"), TICK_MS))
      .toEqual(tallyAtLock(H1_TOP_SCORER, messages, TICK_MS));
  });

  test("counts by team when the prediction is about teams", () => {
    expect(tallyAtLock(Q1_LEADER, FEED, TICK_MS)).toEqual({ team_aus: 13, team_fra: 6 });
  });
});
