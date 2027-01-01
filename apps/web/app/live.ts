// live.ts — the football match of the moment: how our server is read, and how its answers are checked.
import { useEffect, useState } from "react";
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
export type LiveMatch = {
  id: string; slug: string; home: string; away: string;
  startAt: number; // ms
  players: number;
  score: LiveScore | null;
};
export type LiveHome = { serverNow: number; status: Status; match: LiveMatch | null };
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

const isMatch = (value: unknown): value is LiveMatch =>
  isObject(value) && isText(value.id) && typeof value.slug === "string" && /^[a-z0-9-]+$/.test(value.slug)
  && isText(value.home) && isText(value.away) && isTime(value.startAt) && isCount(value.players)
  && (value.score === null || isScore(value.score));

/** What the match must be for a status to be shown: a match being played or just over has a score. */
function fits(status: Status, match: LiveMatch | null) {
  if (status === "none" || status === "down") return true;
  if (!match) return false;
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

type Football = Omit<LiveHome, "status"> & { status: Status | "loading" };
const LOADING: Football = { serverNow: 0, status: "loading", match: null };
const DOWN: Football = { serverNow: 0, status: "down", match: null };

/** How long the page has been on screen, in ms. It can be there well before its code runs. */
function shownFor(mountedAt: number) {
  const [paint] = performance.getEntriesByName("first-contentful-paint");
  return performance.now() - (paint?.startTime ?? mountedAt);
}

/**
 * The match of the moment, read again and again while the tab is visible. `isFirst`: football comes before basketball
 * on the page. It is decided once, by the first answer, and only if it comes soon enough.
 */
export function useFootball(): { football: Football; isFirst: boolean } {
  const [football, setFootball] = useState<Football>(LIVE_URL ? LOADING : DOWN);
  const [isFirst, setIsFirst] = useState(false);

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
        setFootball(DOWN);
      }
    }

    async function readOnce() {
      isReading = true;
      const answer = await read({ view: "home" }, homeOf, controller.signal).catch(() => null);
      if (controller.signal.aborted) return;
      isReading = false;
      endedAt = Date.now();
      delay = !answer || isPlayable(answer.status) || answer.status === "checking" ? SOON_MS : LATER_MS;
      if (answer) {
        receivedAt = endedAt;
        setFootball(answer);
        if (!hasAnswered && shownFor(mountedAt) < SETTLED_MS) setIsFirst(isPlayable(answer.status));
        hasAnswered = true;
      } else if (receivedAt === null) setFootball(DOWN);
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
  }, []);

  return { football, isFirst };
}
