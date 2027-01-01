// live.ts — the football match of the moment: how our server is read, and how its answers are checked.
import { useEffect, useState } from "react";
import { isDate } from "./stats";
import type { FootballPhase, FootballState, FootballTotals, Play } from "@rally/engine";

// Public endpoint of our own server. Only the browser reads it.
const LIVE_URL = process.env.NEXT_PUBLIC_RALLY_LIVE_URL;
const TIMEOUT_MS = 8_000;
const SOON_MS = 15_000;    // from the end of a read to the next one, when something can change or after a failure
const LATER_MS = 60_000;
const KEPT_MS = 120_000;   // an answer is never shown for longer without another one
const SETTLED_MS = 3_000;  // from then on, the order of the page does not change

const STATUSES = ["open", "live", "hold", "checking", "next", "postponed", "none", "down"] as const;
export type Status = (typeof STATUSES)[number];
const PHASES: readonly unknown[] = ["playing", "break", "extra", "full"] satisfies FootballPhase[]; // those with a score

export type LiveScore = { phase: FootballPhase; quarter: number; clock: number; totals: FootballTotals };
const FOLLOWS = ["followed", "skipped", "unconfirmed", "withdrawn"] as const;
type Follow = (typeof FOLLOWS)[number];

export type LiveMatch = {
  id: string; slug: string; home: string; away: string;
  startAt: number; // ms
  localTime: string; // at the ground, "2027-03-17T19:30"
  follow: Follow;
  players: number;
  score: LiveScore | null;
};
export type LiveHome = { serverNow: number; status: Status; match: LiveMatch | null };

export type SeasonMatch = Omit<LiveMatch, "players" | "score"> & {
  venue: string; roundName: string;
  overlaps?: { home: string; away: string }; // the followed match that leaves no room for this one
};
export type PastMatch = SeasonMatch & { score: FootballTotals; isAbandoned: boolean; players: number };
export type SeasonTotals = Record<(typeof TOTALS)[number], number>;
const TOTALS = ["matches", "joined", "picks", "correct"] as const;
export type Season = {
  serverNow: number; status: Status; match: (LiveMatch & SeasonMatch) | null;
  upcoming: SeasonMatch[]; past: PastMatch[]; totals: SeasonTotals;
};
type MatchPlays = { state: FootballState; plays: Play[] };

// ---------- Checks: nothing in an answer is taken for granted ----------

type Fields = Record<string, unknown>;
const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTime = (value: unknown): value is number => typeof value === "number" && !Number.isNaN(new Date(value).getTime());
const isQuarter = (value: unknown) => isCount(value) && value >= 1 && value <= 5; // 5: extra time

const isSide = (value: unknown) => isObject(value) && isCount(value.goal) && isCount(value.behind);
const isTotals = (value: unknown): value is FootballTotals => isObject(value) && isSide(value.home) && isSide(value.away);

const isScore = (value: unknown): value is LiveScore =>
  isObject(value) && PHASES.includes(value.phase) && isQuarter(value.quarter) && !(value.phase === "playing" && value.quarter === 5)
  && isCount(value.clock) && isTotals(value.totals);

const isLocalTime = (value: unknown) => {
  const [, day, time] = (typeof value === "string" && /^(.{10})T(\d{2}:\d{2})$/.exec(value)) || [];
  return isDate(day) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
};
/** What every match has, in every answer. */
const isCalendarMatch = (value: unknown): value is Fields =>
  isObject(value) && isText(value.id) && typeof value.slug === "string" && /^[a-z0-9-]+$/.test(value.slug)
  && isText(value.home) && isText(value.away) && isTime(value.startAt) && isLocalTime(value.localTime)
  && FOLLOWS.some((known) => known === value.follow);

const isMatch = (value: unknown): value is LiveMatch =>
  isCalendarMatch(value) && isCount(value.players) && (value.score === null || isScore(value.score));

const isSeasonMatch = (value: unknown): value is SeasonMatch =>
  isCalendarMatch(value) && isText(value.venue) && isText(value.roundName)
  && (value.overlaps === undefined || (isObject(value.overlaps) && isText(value.overlaps.home) && isText(value.overlaps.away)));

const isPastMatch = (value: unknown): value is PastMatch =>
  isSeasonMatch(value) && isTotals((value as Partial<PastMatch>).score) && typeof (value as Partial<PastMatch>).isAbandoned === "boolean"
  && isCount((value as Partial<PastMatch>).players);

const isSeasonTotals = (value: unknown): value is SeasonTotals => isObject(value) && TOTALS.every((name) => isCount(value[name]));

/**
 * What the match must be for a status to be shown: a match being played or just over has a score. Only the time of
 * the next match may still be unconfirmed.
 */
function fits(status: Status, match: LiveMatch | null) {
  if (status === "none" || status === "down") return true;
  if (!match) return false;
  if (match.follow !== "followed") return match.follow === "unconfirmed" && (status === "next" || status === "postponed");
  if (status === "checking") return match.score !== null;
  if (status === "live") return match.score !== null && match.score.phase !== "full";
  return status !== "hold" || match.score?.phase !== "full";
}

/** The match of the moment. An unreadable answer is an error. */
export function homeOf(body: unknown): LiveHome {
  if (isObject(body)) {
    const { serverNow, isLiveEnabled, match } = body, status = STATUSES.find((known) => known === body.status);
    if (isTime(serverNow) && typeof isLiveEnabled === "boolean" && status && (match === null || isMatch(match)) && fits(status, match)) {
      return { serverNow, status, match };
    }
  }
  throw new Error("Live: unreadable answer");
}

/** The same, with the matches to come and the past ones. */
export function seasonOf(body: unknown): Season {
  const home = homeOf(body), { match, upcoming, past, totals } = body as Fields;
  if ((match === null || isSeasonMatch(match)) && Array.isArray(upcoming) && upcoming.every(isSeasonMatch)
    && Array.isArray(past) && past.every(isPastMatch) && isSeasonTotals(totals)) {
    return { ...home, match: match as Season["match"], upcoming, past, totals };
  }
  throw new Error("Live: unreadable season");
}

const isPlay = (value: unknown): value is Play =>
  isObject(value) && (value.side === "home" || value.side === "away") && (value.kind === "goal" || value.kind === "behind")
  && isObject(value.to) && isQuarter(value.to.quarter) && (value.to.clock === null || isCount(value.to.clock));

/** The points of a match, and the moment that they go with. */
export function playsOf(body: unknown): MatchPlays {
  const live = isObject(body) ? body.live : null;
  if (isObject(live)) {
    const { state, plays } = live;
    if (isScore(state) && Array.isArray((state as Partial<FootballState>).lengths)
      && (state as FootballState).lengths.every((length) => length === null || isCount(length))
      && Array.isArray(plays) && plays.every(isPlay)) return { state: state as FootballState, plays };
  }
  throw new Error("Live: unreadable match");
}

// ---------- Reads ----------

async function read<T>(query: Record<string, string>, check: (body: unknown) => T, signal: AbortSignal): Promise<T> {
  const url = new URL(LIVE_URL!);
  url.search = new URLSearchParams(query).toString();
  const controller = new AbortController(), abort = () => controller.abort();
  signal.addEventListener("abort", abort);
  const timeout = setTimeout(abort, TIMEOUT_MS); // covers the body as well as the headers
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Live: status ${response.status}`);
    return check(await response.json());
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener("abort", abort);
  }
}

export const readPlays = (slug: string, signal: AbortSignal) => read({ view: "match", slug }, playsOf, signal);

/** A football match can be joined now. */
export const isPlayable = (status: Status | "loading") => status === "open" || status === "live" || status === "hold";

/** What is shown of the moment: a past answer never counts for longer than it should. */
type Football<T extends LiveHome> = Pick<T, "serverNow" | "match"> & { status: Status | "loading" };
const without = (status: "loading" | "down") => ({ serverNow: 0, status, match: null });

/** How long the page has been on screen, in ms. It can be there well before its code runs. */
function shownFor(mountedAt: number) {
  const [paint] = performance.getEntriesByName("first-contentful-paint");
  return performance.now() - (paint?.startTime ?? mountedAt);
}

/**
 * One of the public answers, read again and again while the tab is visible. `football`: the match of the moment.
 * `last`: the last good answer, however old. `early`: the first one, if it came soon enough to choose the order of
 * the page. `view` and `check` never change.
 */
function useReads<T extends LiveHome>(view: string, check: (body: unknown) => T) {
  const [last, setLast] = useState<T | null>(null);
  const [state, setState] = useState<"loading" | "current" | "down">(LIVE_URL ? "loading" : "down");
  const [early, setEarly] = useState<T | null>(null);

  useEffect(() => {
    if (!LIVE_URL) return;
    const mountedAt = performance.now(), controller = new AbortController();
    let isReading = false, hasAnswered = false;
    let endedAt: number | null = null, delay = 0;  // of the last read
    let receivedAt: number | null = null;          // the answer on screen
    let nextRead: ReturnType<typeof setTimeout> | undefined, expiry: ReturnType<typeof setTimeout> | undefined;

    function readWhenDue() {
      clearTimeout(nextRead);
      if (document.hidden || isReading) return;
      const left = endedAt === null ? 0 : Math.min(endedAt + delay - Date.now(), delay); // the clock of the device may go back
      if (left > 0) nextRead = setTimeout(readWhenDue, left);
      else void readOnce();
    }

    function expire() {
      clearTimeout(expiry);
      if (receivedAt === null) return;
      const left = Math.min(receivedAt + KEPT_MS - Date.now(), KEPT_MS);
      if (left > 0) expiry = setTimeout(expire, left);
      else {
        receivedAt = null;
        setState("down");
      }
    }

    async function readOnce() {
      isReading = true;
      const answer = await read({ view }, check, controller.signal).catch(() => null);
      if (controller.signal.aborted) return;
      isReading = false;
      endedAt = Date.now();
      delay = !answer || isPlayable(answer.status) || answer.status === "checking" ? SOON_MS : LATER_MS;
      if (answer) {
        receivedAt = endedAt;
        setLast(answer);
        setState("current");
        if (!hasAnswered && shownFor(mountedAt) < SETTLED_MS) setEarly(answer);
        hasAnswered = true;
      } else if (receivedAt === null) setState("down");
      expire();
      readWhenDue();
    }

    function onVisibility() {
      if (!document.hidden) expire(); // a suspended tab does not run its timers
      readWhenDue();
    }

    document.addEventListener("visibilitychange", onVisibility);
    readWhenDue();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      controller.abort();
      clearTimeout(nextRead);
      clearTimeout(expiry);
    };
  }, [view, check]);

  const football: Football<T> = state === "current" && last ? last : without(state === "loading" ? "loading" : "down");
  return { football, last, early };
}

/** For the home page. `isFirst`: football comes before basketball. It is decided once. */
export function useFootball() {
  const { football, early } = useReads("home", homeOf);
  return { football, isFirst: early !== null && isPlayable(early.status) };
}

/** For the page of football. The past does not expire: `history` stays whatever becomes of the moment. Null: never received. */
export function useSeason() {
  const { football, last } = useReads("season", seasonOf);
  return { football, upcoming: last?.upcoming ?? [], history: last && { past: last.past, totals: last.totals } };
}
