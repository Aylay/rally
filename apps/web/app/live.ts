// live.ts — the football match of the moment: when the browser reads our server, and how long an answer is shown.
import { useEffect, useState } from "react";
import {
  homeOf, matchAnswerOf, matchQueryOf, playsOf, readAnswer, seasonOf, type LiveHome, type MatchAnswer, type MatchStatus, type Status,
} from "./liveAnswers";
import { opensAtOf } from "./opening";

// Public endpoint of our own server, as the browser reads it.
const LIVE_URL = process.env.NEXT_PUBLIC_RALLY_LIVE_URL;
const TIMEOUT_MS = 8_000;
const SOON_MS = 15_000;    // from the end of a read to the next one, when something can change or after a failure
const LATER_MS = 60_000;
const KEPT_MS = 120_000;   // an answer is never shown for longer without another one
const SETTLED_MS = 3_000;  // from then on, the order of the page does not change

export const readPlays = (slug: string, signal: AbortSignal) => readAnswer(LIVE_URL!, matchQueryOf(slug), playsOf, { timeoutMs: TIMEOUT_MS, signal });

/** A football match can be joined now. */
export const isPlayable = (status: Status | MatchStatus | "loading") => status === "open" || status === "live" || status === "hold";

/** A match that is over does not change any more: it is never read again. */
export const isOver = (status: Status | MatchStatus | "loading") => status === "final" || status === "abandoned";

/** The picks of this match are not open yet. */
export const isToCome = (status: MatchStatus) => status === "scheduled" || status === "postponed";
const isSoon = (status: Status | MatchStatus) => isPlayable(status) || status === "checking";

/** What is shown of the moment: a past answer never counts for longer than it should. */
type Football<T extends LiveHome> = Pick<T, "serverNow" | "match"> & { status: Status | "loading" };
const without = (status: "loading" | "down") => ({ serverNow: 0, status, match: null });

/** From the end of a read to the next one. Null: it has failed. */
const delayAfter = (answer: { status: Status | MatchStatus } | null) => (!answer || isSoon(answer.status) ? SOON_MS : LATER_MS);

/** The same, for one match: no later than when its picks open, if it is known. */
function delayAfterMatch(answer: MatchAnswer | null) {
  const delay = delayAfter(answer);
  if (!answer || !isToCome(answer.status) || answer.match.follow !== "followed") return delay;
  const left = opensAtOf(answer.match) - answer.serverNow;
  return left > 0 ? Math.min(left, delay) : delay;
}

/** How long the page has been on screen, in ms. It can be there well before its code runs. */
function shownFor(mountedAt: number) {
  const [paint] = performance.getEntriesByName("first-contentful-paint");
  return performance.now() - (paint?.startTime ?? mountedAt);
}

/** When the page has reached the browser, on the clock of the device. Its code may run long after. */
function arrivedAt() {
  const now = performance.now(), [page] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return Date.now() - (now - (page?.responseStart ?? now));
}

/**
 * One of the public answers, read again and again while the tab is visible. `state`: whether `last`, the last good
 * answer, can still be shown as the one of the moment. `early`: the first one, if it came soon enough to choose the
 * order of the page. `delayOf`: from the end of a read to the next one. `initial`: the answer that came with the page.
 * None of the parameters ever changes.
 */
function useReads<T extends { status: Status | MatchStatus }>(
  query: string, check: (body: unknown) => T, delayOf: (answer: T | null) => number = delayAfter, initial: T | null = null,
) {
  const [last, setLast] = useState<T | null>(initial);
  const [state, setState] = useState<"loading" | "current" | "down">(initial ? "current" : LIVE_URL ? "loading" : "down");
  const [early, setEarly] = useState<T | null>(null);

  useEffect(() => {
    if (!LIVE_URL || (initial && isOver(initial.status))) return;
    const url = LIVE_URL, mountedAt = performance.now(), controller = new AbortController();
    let isReading = false, hasAnswered = false, isDone = false;
    let endedAt = initial && arrivedAt();          // the last read
    let delay = initial ? delayOf(initial) : 0;    // from then to the next one
    let receivedAt = endedAt;                      // the answer on screen
    let nextRead: ReturnType<typeof setTimeout> | undefined, expiry: ReturnType<typeof setTimeout> | undefined;

    function readWhenDue() {
      clearTimeout(nextRead);
      if (document.hidden || isReading || isDone) return;
      const left = endedAt === null ? 0 : Math.min(endedAt + delay - Date.now(), delay); // the clock of the device may go back
      if (left > 0) nextRead = setTimeout(readWhenDue, left);
      else void readOnce();
    }

    function expire() {
      clearTimeout(expiry);
      if (receivedAt === null || isDone) return;
      const left = Math.min(receivedAt + KEPT_MS - Date.now(), KEPT_MS);
      if (left > 0) expiry = setTimeout(expire, left);
      else {
        receivedAt = null;
        setState("down");
      }
    }

    async function readOnce() {
      isReading = true;
      const answer = await readAnswer(url, query, check, { timeoutMs: TIMEOUT_MS, signal: controller.signal }).catch(() => null);
      if (controller.signal.aborted) return;
      isReading = false;
      endedAt = Date.now();
      delay = delayOf(answer);
      if (answer) {
        isDone = isOver(answer.status);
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
    expire();
    readWhenDue();
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      controller.abort();
      clearTimeout(nextRead);
      clearTimeout(expiry);
    };
  }, [query, check, delayOf, initial]);

  return { state, last, early };
}
const momentOf = <T extends LiveHome>({ state, last }: { state: "loading" | "current" | "down"; last: T | null }): Football<T> =>
  (state === "current" && last ? last : without(state === "loading" ? "loading" : "down"));

/** For the home page. `isFirst`: football comes before basketball. It is decided once. */
export function useFootball() {
  const { early, ...read } = useReads("view=home", homeOf);
  return { football: momentOf(read), isFirst: early !== null && isPlayable(early.status) };
}

/** For the page of football. The past does not expire: `history` stays whatever becomes of the moment. Null: never received. */
export function useSeason() {
  const { state, last } = useReads("view=season", seasonOf);
  return { football: momentOf({ state, last }), upcoming: last?.upcoming ?? [], history: last && { past: last.past, totals: last.totals } };
}

/** For the page of a match. `initial`: the answer that the server of the site has read, or null if it could not. Neither ever changes. */
export function useMatch(slug: string, initial: MatchAnswer | null): MatchAnswer | "loading" | "down" {
  const { state, last } = useReads(matchQueryOf(slug), matchAnswerOf, delayAfterMatch, initial);
  return state === "current" && last ? last : state === "loading" ? "loading" : "down";
}
