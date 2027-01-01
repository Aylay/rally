// liveAnswers.ts — what our server says about football, how its answers are checked, and how they are read. Nothing here
// belongs to the browser: the server of the site uses it too.
import { isDate } from "./dates";
import type { FootballPhase, FootballState, FootballTotals, MatchTime, Play } from "@rally/engine";

const STATUSES = ["open", "live", "hold", "checking", "next", "postponed", "none", "down"] as const;
export type Status = (typeof STATUSES)[number];
const MAX_SLUG = 200;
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

const MATCH_STATUSES = ["scheduled", "postponed", "open", "live", "hold", "checking", "final", "abandoned"] as const;
export type MatchStatus = (typeof MATCH_STATUSES)[number];
/** What was received of a match. `state` comes without its plays. */
export type MatchLive = { rev: number; state: Omit<FootballState, "plays">; closed: object; sourceAt: number; heardAt?: number; plays: Play[] };
export type MatchRow = { rank: number; name: string; isBot: boolean; points: number; correct: number; total: number };
export type MatchResult = Record<(typeof RESULTS)[number], number>;
const RESULTS = ["players", "picks", "correct"] as const;
/** Everything about one match. `isFull`: no more connections to its room. `standings`: null once the nicknames are deleted. */
export type MatchAnswer = {
  serverNow: number; status: MatchStatus; match: SeasonMatch; players: number; isFull: boolean;
  live: MatchLive | null; standings: MatchRow[] | null; result: MatchResult | null;
};
type MatchPlays = { state: FootballState; plays: Play[] };

// ---------- Checks: nothing in an answer is taken for granted ----------

type Fields = Record<string, unknown>;
export const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null;
export const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
export const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
export const isTime = (value: unknown): value is number => typeof value === "number" && !Number.isNaN(new Date(value).getTime());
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
/** The address of a match, in an answer or in the address of a page. */
export const isSlug = (value: unknown): value is string => typeof value === "string" && value.length <= MAX_SLUG && /^[a-z0-9-]+$/.test(value);
/** What every match has, in every answer. */
const isCalendarMatch = (value: unknown): value is Fields =>
  isObject(value) && isText(value.id) && isSlug(value.slug)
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

const isMoment = (value: unknown): value is MatchTime => isObject(value) && isQuarter(value.quarter) && (value.clock === null || isCount(value.clock));
export const isPlay = (value: unknown): value is Play =>
  isObject(value) && isCount(value.n) && (value.side === "home" || value.side === "away") && (value.kind === "goal" || value.kind === "behind")
  && isMoment(value.from) && isMoment(value.to) && isTime(value.receivedAt);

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

const isLengths = (value: unknown) => Array.isArray(value) && value.length === 4 && value.every((length) => length === null || isCount(length));
const isWholeState = (value: unknown): value is MatchLive["state"] => isScore(value) && hasStateFields(value);
function hasStateFields(value: Partial<MatchLive["state"]>) {
  const { lengths, nextN, gapFrom, correctedAt, isConfirmed, isTimeLost, hasExtraTime } = value;
  return isLengths(lengths) && isCount(nextN) && (gapFrom === null || isMoment(gapFrom)) && (correctedAt === null || isTime(correctedAt))
    && [isConfirmed, isTimeLost, hasExtraTime].every((flag) => typeof flag === "boolean");
}
/** The same, for a match that may not have started. */
export const isStartedOrNot = (value: unknown): value is MatchLive["state"] =>
  isWholeState(value) || (isObject(value) && value.phase === "before" && value.quarter === 0 && value.clock === 0 && isTotals(value.totals) && hasStateFields(value));
/** The total must be the one of the points, and each of them has a number of its own. */
export const addsUp = ({ totals }: Pick<LiveScore, "totals">, plays: Play[]) =>
  new Set(plays.map(({ n }) => n)).size === plays.length
  && (["home", "away"] as const).every((side) => (["goal", "behind"] as const).every((kind) =>
    plays.filter((play) => play.side === side && play.kind === kind).length === totals[side][kind]));

const isMatchLive = (value: unknown): value is MatchLive =>
  isObject(value) && isCount(value.rev) && isObject(value.closed) && isTime(value.sourceAt) && (value.heardAt === undefined || isTime(value.heardAt))
  && isStartedOrNot(value.state) && Array.isArray(value.plays) && value.plays.every(isPlay) && addsUp(value.state, value.plays);

export const isRow = (value: unknown): value is MatchRow =>
  isObject(value) && isCount(value.rank) && value.rank >= 1 && isText(value.name) && typeof value.isBot === "boolean"
  && isCount(value.points) && isCount(value.correct) && isCount(value.total);

const isResult = (value: unknown): value is MatchResult => isObject(value) && RESULTS.every((name) => isCount(value[name]));

/** The same as `fits`, for the page of one match. Only a match that is followed gets past `scheduled`. */
function fitsMatch(status: MatchStatus, { follow }: SeasonMatch, live: MatchLive | null) {
  if (status !== "scheduled" && follow !== "followed") return false;
  if (status === "final" || status === "checking") return live?.state.phase === "full";
  if (live?.state.phase === "before") return status !== "live" && status !== "abandoned";
  if (status === "live") return live !== null && live.state.phase !== "full";
  return status !== "hold" || live?.state.phase !== "full";
}

/** One match, for its page. An unreadable answer is an error. */
export function matchAnswerOf(body: unknown): MatchAnswer {
  if (isObject(body)) {
    const { serverNow, isLiveEnabled, match, players, isFull, live, standings, result } = body;
    const status = MATCH_STATUSES.find((known) => known === body.status);
    if (isTime(serverNow) && typeof isLiveEnabled === "boolean" && status && isSeasonMatch(match) && isCount(players) && typeof isFull === "boolean"
      && (live === null || isMatchLive(live)) && (standings === null || (Array.isArray(standings) && standings.every(isRow)))
      && (result === null || isResult(result)) && fitsMatch(status, match, live)) {
      return { serverNow, status, match, players, isFull, live, standings, result };
    }
  }
  throw new Error("Live: unreadable match page");
}

// ---------- Reads ----------

/** An answer that says no: `status` is its code. */
export class RefusedRead extends Error {
  constructor(readonly status: number) { super(`Live: status ${status}`); }
}
export const matchQueryOf = (slug: string) => new URLSearchParams({ view: "match", slug }).toString();

type ReadOptions = { timeoutMs: number; signal?: AbortSignal; cache?: RequestCache };
/** One answer of the server at `address`, once checked. */
export async function readAnswer<T>(address: string, query: string, check: (body: unknown) => T, { timeoutMs, signal, cache }: ReadOptions): Promise<T> {
  const url = new URL(address);
  url.search = query;
  const controller = new AbortController(), abort = () => controller.abort();
  signal?.addEventListener("abort", abort);
  const timeout = setTimeout(abort, timeoutMs); // covers the body as well as the headers
  try {
    const response = await fetch(url, { signal: controller.signal, cache });
    if (!response.ok) throw new RefusedRead(response.status);
    return check(await response.json());
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}
