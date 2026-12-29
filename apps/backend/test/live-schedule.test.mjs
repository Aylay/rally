// The choice of the followed matches, and the time of the next reading.
import { describe, expect, test } from "vitest";
import { makeRng } from "../../../packages/engine/src/index.ts";
import { nextReadAt, planSeason, readGame } from "../src/live/guard/schedule.mjs";
import { DAY, HOUR, MINUTE, SEASON, entry, utc } from "./live-world.mjs";

const NOW = utc("2027-03-01T00:00:00");
const T = utc("2027-03-20T05:00:00");

const plan = (entries, { recorded = [], now = NOW } = {}) =>
  planSeason({ season: SEASON, games: entries.map(readGame).filter(Boolean), recorded, now });
/** `{ 1: "followed", 2: "skipped by 2027-1" }` */
const choices = (matches) => Object.fromEntries(matches.map(({ id, follow, overlaps }) => [id, overlaps ? `${follow} by ${overlaps}` : follow]));
const find = (matches, id) => matches.find((match) => match.id === id);

describe("an entry of the source", () => {
  test("gives a match, with the true time and the time at the ground", () => {
    const source = {
      id: 40308, round: 1, roundname: "Opening Round", unixtime: utc("2027-03-17T08:30:00") / 1000, localtime: "2027-03-17 19:30:00",
      tz: "+10:00", date: "2027-03-17 18:30:00", hteam: "Sydney", ateam: "Geelong", venue: "S.C.G.",
    };
    expect(readGame(source)).toEqual({
      id: 40308, round: 1, roundName: "Opening Round", home: "Sydney", away: "Geelong", venue: "S.C.G.",
      startAt: utc("2027-03-17T08:30:00"), localTime: "2027-03-17T19:30", slug: "2027-03-17-sydney-v-geelong",
    });
  });

  test.each([undefined, null, ""])("names the round when its name is %j", (roundname) => {
    expect(readGame(entry(1, T, { round: 7, roundname })).roundName).toBe("Round 7");
  });

  test.each([
    ["Greater Western Sydney", "St. Kilda", "greater-western-sydney-v-st-kilda"],
    ["  Côte & Mer ", "(North) -- 2!", "cote-mer-v-north-2"],
  ])("makes an address from %s and %s", (home, away, end) => {
    expect(readGame(entry(1, T, { home, away })).slug).toBe(`2027-03-20-${end}`);
  });

  test("the address has the date at the ground, not the UTC date", () => {
    expect(readGame(entry(1, utc("2027-03-20T14:00:00"), { home: "A", away: "B" })).slug).toBe("2027-03-21-a-v-b");
  });

  test.each([
    { id: "1" }, { id: 1.5 }, { id: null }, { round: null }, { round: "1" }, { unixtime: "1800000000" }, { unixtime: null },
    { localtime: null }, { localtime: "2027-03-17" }, { localtime: "2027-03-17T19:30:00" }, { localtime: "2027-02-30 19:30:00" },
    { localtime: "2027-03-17 25:30:00" }, { hteam: null }, { ateam: "" }, { hteam: " " }, { venue: null }, { venue: 3 },
  ])("is ignored with %j", (fields) => {
    expect(readGame({ ...entry(1, T), ...fields })).toBeUndefined();
  });

  test.each([null, undefined, 3, "x", []])("is ignored when it is %j", (value) => {
    expect(readGame(value)).toBeUndefined();
  });
});

describe("the choice", () => {
  test("the weekend of 20 and 21 March 2027: only the fifth match is skipped", () => {
    const starts = ["20T01:35", "20T05:15", "20T08:40", "21T02:10", "21T04:15", "21T07:10"];
    const matches = plan(starts.map((start, i) => entry(i + 1, utc(`2027-03-${start}:00`))));
    expect(choices(matches)).toEqual({
      1: "followed", 2: "followed", 3: "followed", 4: "followed", 5: "skipped by 2027-4", 6: "followed",
    });
  });

  test("169 minutes are too close, 170 are not", () => {
    expect(choices(plan([entry(1, T), entry(2, T + 169 * MINUTE)]))).toEqual({ 1: "followed", 2: "skipped by 2027-1" });
    expect(choices(plan([entry(1, T), entry(2, T + 170 * MINUTE)]))).toEqual({ 1: "followed", 2: "followed" });
  });

  test("in a chain, the third match is compared with the last followed one, not with the skipped one", () => {
    expect(choices(plan([entry(3, T + 200 * MINUTE), entry(2, T + 100 * MINUTE), entry(1, T)])))
      .toEqual({ 1: "followed", 2: "skipped by 2027-1", 3: "followed" });
  });

  test("at the same time in two rounds, the lowest identifier is followed", () => {
    expect(choices(plan([entry(10, T, { round: 2 }), entry(9, T)]))).toEqual({ 9: "followed", 10: "skipped by 2027-9" });
  });

  test("a round with two matches at the same time is unconfirmed, and does not hide the others", () => {
    const matches = plan([entry(1, T), entry(2, T), entry(3, T + 5 * DAY), entry(4, T + HOUR, { round: 2 })]);
    expect(choices(matches)).toEqual({ 1: "unconfirmed", 2: "unconfirmed", 3: "unconfirmed", 4: "followed" });
    expect(choices(plan([entry(1, T), entry(2, T + 4 * HOUR), entry(3, T + 5 * DAY)], { recorded: matches })))
      .toMatchObject({ 1: "followed", 2: "followed", 3: "followed", 4: "withdrawn" });
  });

  test("a match given twice counts once", () => {
    expect(choices(plan([entry(1, T), entry(1, T)]))).toEqual({ 1: "followed" });
  });

  test("a match that the source no longer gives is withdrawn, then may come back", () => {
    const first = plan([entry(1, T), entry(2, T + HOUR)]);
    const second = plan([entry(1, T)], { recorded: first });
    expect(choices(second)).toEqual({ 1: "followed", 2: "withdrawn" });
    expect(choices(plan([entry(2, T + HOUR)], { recorded: second }))).toEqual({ 1: "withdrawn", 2: "followed" });
    expect(choices(plan([entry(1, T), entry(2, T + HOUR)], { recorded: second }))).toEqual({ 1: "followed", 2: "skipped by 2027-1" });
  });

  test("a match without its teams is not a match yet", () => {
    expect(plan([entry(1, T, { home: null, away: null })])).toEqual([]);
    expect(choices(plan([entry(1, T)]))).toEqual({ 1: "followed" });
  });
});

describe("a frozen match", () => {
  const recorded = plan([entry(1, T), entry(2, T + 2 * HOUR)]);

  test("is frozen one hour before its start, not earlier", () => {
    const moved = [entry(1, T + DAY), entry(2, T + 2 * HOUR)];
    expect(find(plan(moved, { recorded, now: T - HOUR - 1 }), 1).startAt).toBe(T + DAY);
    expect(find(plan(moved, { recorded, now: T - HOUR }), 1)).toEqual(find(recorded, 1));
  });

  test("does not change when the source moves it, renames it or no longer gives it", () => {
    for (const entries of [[entry(1, T + DAY, { home: "Other", round: 3 })], []]) {
      expect(plan(entries, { recorded, now: T + HOUR })).toEqual(recorded); // 2 starts in one hour: it is frozen too
    }
  });

  test("a skipped match stays skipped", () => {
    expect(choices(plan([entry(2, T + 9 * HOUR)], { recorded, now: T + HOUR }))).toEqual({ 1: "followed", 2: "skipped by 2027-1" });
  });

  test("once over, it still counts as a followed match", () => {
    const now = T + 150 * MINUTE;
    const matches = plan([entry(3, T + 169 * MINUTE), entry(4, T + 340 * MINUTE)], { recorded, now });
    expect(choices(matches)).toEqual({ 1: "followed", 2: "skipped by 2027-1", 3: "skipped by 2027-1", 4: "followed" });
  });

  test("hides a new or a moved match that is too close, before or after it", () => {
    const now = T - 30 * MINUTE;
    const alone = plan([entry(1, T), entry(5, T + 5 * DAY)]);
    for (const startAt of [T - 20 * MINUTE, T + 169 * MINUTE]) {
      expect(choices(plan([entry(1, T), entry(5, T + 5 * DAY), entry(6, startAt)], { recorded: alone, now }))[6]).toBe("skipped by 2027-1");
      expect(choices(plan([entry(1, T), entry(5, startAt)], { recorded: alone, now }))[5]).toBe("skipped by 2027-1");
    }
    expect(choices(plan([entry(1, T), entry(5, T + 170 * MINUTE)], { recorded: alone, now }))[5]).toBe("followed");
  });

  test("between two followed matches, a match names the first one", () => {
    const alone = plan([entry(1, T)]);
    const now = T - 30 * MINUTE;
    // 7 starts first and is chosen first: both 7 and 1 are too close to 8.
    const matches = plan([entry(1, T), entry(7, T - 170 * MINUTE), entry(8, T - 85 * MINUTE)], { recorded: alone, now });
    expect(choices(matches)).toEqual({ 1: "followed", 7: "followed", 8: "skipped by 2027-7" });
  });

  test("an unconfirmed round leaves it as it is", () => {
    const matches = plan([entry(1, T), entry(3, T + DAY), entry(4, T + DAY)], { recorded, now: T });
    expect(choices(matches)).toEqual({ 1: "followed", 2: "withdrawn", 3: "unconfirmed", 4: "unconfirmed" });
  });

  test("an unconfirmed or a withdrawn match is never frozen", () => {
    const open = plan([entry(1, T), entry(2, T)]);
    expect(choices(plan([entry(1, T), entry(2, T + 4 * HOUR)], { recorded: open, now: T - MINUTE }))).toEqual({ 1: "followed", 2: "followed" });
    const gone = plan([], { recorded: open });
    expect(choices(plan([entry(1, T)], { recorded: gone, now: T - MINUTE }))).toEqual({ 1: "followed", 2: "withdrawn" });
  });
});

describe("300 made-up seasons, read again at irregular times", () => {
  test("never two followed matches too close, `overlaps` always names a followed match, a frozen choice never changes", () => {
    const seen = { frozen: 0, skipped: 0, unconfirmed: 0, withdrawn: 0, back: 0, held: 0 };
    const problems = [];
    for (let s = 0; s < 300; s++) {
      const rng = makeRng(`calendar-${s}`);
      const between = (min, max) => min + Math.floor(rng() * (max - min + 1));
      const source = new Map();
      const newStart = (round) => T + round * 7 * DAY + between(0, 3 * 24 * 12) * 5 * MINUTE;
      for (let id = 1; id <= 30; id++) {
        const round = Math.ceil(id / 6);
        source.set(id, { id, round, startAt: newStart(round), isGiven: true });
      }
      let recorded = [];
      for (let now = T + 4 * DAY; now < T + 42 * DAY; now += between(1, 60) * 20 * MINUTE) {
        for (const game of source.values()) {
          const luck = rng();
          if (luck < 0.02) game.startAt = newStart(game.round);
          else if (luck < 0.05) game.startAt += between(-24, 24) * 10 * MINUTE;
          else if (luck < 0.06) game.startAt = T + game.round * 7 * DAY; // the time of a round that is not confirmed
          else if (luck < 0.07) game.isGiven = !game.isGiven;
        }
        const given = [...source.values()].filter(({ isGiven, startAt }) => isGiven && startAt + 3 * HOUR > now);
        const matches = plan(given.map(({ id, round, startAt }) => entry(id, startAt, { round })), { recorded, now });

        const byId = new Map(matches.map((match) => [match.id, match]));
        const followed = matches.filter(({ follow }) => follow === "followed").sort((a, b) => a.startAt - b.startAt);
        followed.forEach((match, i) => {
          if (i > 0 && match.startAt - followed[i - 1].startAt < 170 * MINUTE) problems.push(`${s}: ${match.id} too close`);
        });
        for (const { id, follow, overlaps, startAt } of matches) {
          if ((follow === "skipped") !== (overlaps !== undefined)) problems.push(`${s}: ${id} overlaps`);
          if (follow !== "skipped") continue;
          const other = byId.get(Number(overlaps.split("-")[1]));
          if (other?.follow !== "followed" || Math.abs(other.startAt - startAt) >= 170 * MINUTE) problems.push(`${s}: ${id} names ${overlaps}`);
        }
        for (const before of recorded) {
          const after = byId.get(before.id);
          if (!after) problems.push(`${s}: ${before.id} lost`);
          if (before.follow === "withdrawn" && after?.follow !== "withdrawn") seen.back += 1;
          if (!["followed", "skipped"].includes(before.follow) || before.startAt - now > HOUR) continue;
          seen.frozen += 1;
          const { isGiven, startAt } = source.get(before.id);
          if (!isGiven || startAt !== before.startAt) seen.held += 1;
          if (JSON.stringify(after) !== JSON.stringify(before)) problems.push(`${s}: ${before.id} changed`);
        }
        for (const { follow } of matches) if (follow in seen) seen[follow] += 1;
        recorded = matches;
      }
    }
    expect(problems).toEqual([]);
    for (const [name, count] of Object.entries(seen)) expect(count, name).toBeGreaterThan(300); // each case did happen
  });
});

describe("the next reading", () => {
  const at = (startAt, follow = "followed") => ({ startAt, follow });
  test.each([
    { label: "no match", matches: [], expected: 6 * HOUR },
    { label: "a far match", matches: [at(NOW + 40 * HOUR)], expected: 6 * HOUR },
    { label: "a match whose last day starts in 2 hours", matches: [at(NOW + 40 * HOUR), at(NOW + 26 * HOUR)], expected: 2 * HOUR },
    { label: "a match whose last day starts in 6 hours", matches: [at(NOW + 30 * HOUR)], expected: 6 * HOUR },
    { label: "a match in 24 hours", matches: [at(NOW + DAY)], expected: HOUR },
    { label: "a match in less than 24 hours", matches: [at(NOW + DAY - 1), at(NOW + 25 * HOUR)], expected: HOUR },
    { label: "a match that has started", matches: [at(NOW)], expected: 6 * HOUR },
    { label: "a match that is not followed", matches: ["skipped", "unconfirmed", "withdrawn"].map((f) => at(NOW + HOUR, f)), expected: 6 * HOUR },
  ])("$label", ({ matches, expected }) => {
    expect(nextReadAt(matches, NOW) - NOW).toBe(expected);
  });
});
