// The states of the page of a match, shared by its checks and by the screenshots.
import { randomUUID } from "node:crypto";
import {
  applyMessage, closeQuestions, computeFootballStandings, createFootballMatch, reachedTime, readSourceMessage, scriptMatch,
  type ClosedQuestions, type FootballPhase, type FootballState, type MatchTime, type Play,
} from "@rally/engine";
import { expect, type Page } from "@playwright/test";
import { SERVER_NOW, leaderboard, type LiveReply } from "./app";
import { chip, seasonMatch } from "./footballStates";
import { openWithRoom, type MatchRoom } from "./matchRoom";

const HOUR = 3_600_000;
type Fields = Record<string, unknown>;

// ---------- Points ----------

const at = (quarter: number, clock: number | null): MatchTime => ({ quarter, clock });
/** A point at a moment, or between two of them. */
type Point = [side: "home" | "away", kind: "goal" | "behind", quarter: number, clock: number | null, toQuarter?: number, toClock?: number | null];
export const playsOf = (points: Point[]): Play[] => points.map(([side, kind, quarter, clock, toQuarter = quarter, toClock = clock], i) =>
  ({ n: i + 1, side, kind, from: at(quarter, clock), to: at(toQuarter, toClock), receivedAt: SERVER_NOW }));

/** A state made by hand, with the total of its points. Full time by default, after four quarters of 30 minutes. */
export function stateOf(points: Point[], changes: Partial<FootballState> = {}): FootballState {
  const plays = playsOf(points), count = (side: string, kind: string) => plays.filter((play) => play.side === side && play.kind === kind).length;
  return {
    phase: "full", quarter: 4, clock: 1_800, lengths: [1_800, 1_800, 1_800, 1_800],
    totals: { home: { goal: count("home", "goal"), behind: count("home", "behind") }, away: { goal: count("away", "goal"), behind: count("away", "behind") } },
    plays, nextN: plays.length + 1, gapFrom: null, correctedAt: null, isConfirmed: true, isTimeLost: false, hasExtraTime: false, ...changes,
  };
}
/** `count` points of one side, one every 20 seconds of a quarter. */
export const many = (side: "home" | "away", kind: "goal" | "behind", count: number, quarter = 1): Point[] =>
  Array.from({ length: count }, (_, i) => [side, kind, quarter, 20 * (i + 1)]);

/** A made-up match as the listener follows it, up to its message number `end`. */
export function playScript(seed: string, { corrections = 0, end = Infinity } = {}) {
  let state = createFootballMatch(), closed: ClosedQuestions = {};
  for (const message of scriptMatch(seed, { corrections }).messages.slice(0, end)) {
    ({ state } = applyMessage(state, readSourceMessage(message.event, message.data)!, SERVER_NOW + message.at));
    closed = closeQuestions(closed, reachedTime(state), state.totals);
  }
  return { state, closed };
}
export const SCRIPT = playScript("rally-44");

// ---------- Answers ----------

const liveOf = ({ plays, ...state }: FootballState, closed: object = {}) => ({ rev: 9, state, closed, sourceAt: SERVER_NOW, heardAt: SERVER_NOW, plays });
export const MATCH = seasonMatch(40_308, "North Melbourne", "Western Bulldogs", SERVER_NOW - 4 * HOUR, { venue: "Docklands" });

export const row = (rank: number, name: string, points: number, changes: Fields = {}) => ({ rank, name, isBot: false, points, correct: points / 10, total: 21, ...changes });
/** The leaderboard of the made-up match, by the engine. */
const STANDINGS = computeFootballStandings({
  matchId: "2027-40308", ...SCRIPT,
  picks: { Lee: { q1_win: "home", q1_goals: "mid", q2_win: "home", match: "home" }, Marguerite: { q1_win: "away", q3_win: "home", match: "away" }, Zed: {} },
}).map(({ rank, name, isBot, points, correct, total }) => ({ rank, name, isBot, points, correct, total }));
/** 53 rows: the longest nickname, and equal ranks. */
export const LONG_BOARD = [
  row(1, "Bartholomew-Maximus2", 210), row(2, "WWWWWWWWWWWWWWWWWWWW", 200), row(2, "Chalk", 200, { isBot: true }),
  ...Array.from({ length: 50 }, (_, i) => row(4 + i, `Player ${i + 1}`, 190 - Math.floor(i / 3) * 10)),
];

/** An answer about a match. `state`: null when nothing was received of it. */
export const matchAnswer = (status: string, state: FootballState | null, changes: Fields = {}, match: Fields = {}): Fields => ({
  serverNow: SERVER_NOW, isLiveEnabled: true, status, match: { ...MATCH, ...match }, players: 12, isFull: false, live: state && liveOf(state),
  standings: null, result: null, ...changes,
});
export const finalAnswer = (state: FootballState = SCRIPT.state, changes: Fields = {}, match: Fields = {}) =>
  matchAnswer("final", state, { standings: STANDINGS, result: { players: 12, picks: 1_204, correct: 517 }, ...changes }, match);
export const inPlay = (phase: FootballPhase, quarter: number, clock: number): FootballState =>
  stateOf([["home", "goal", 1, 120], ["away", "behind", 1, 300], ["away", "goal", 2, 480]], {
    phase, quarter, clock, lengths: [1_850, 1_910, null, null].map((length, i) => (i < quarter - 1 ? length : null)), isConfirmed: false,
  });

const LATER = { startAt: SERVER_NOW + 50 * HOUR, localTime: "2027-01-17T21:00" };
const LONG_NAMES = { home: "Greater Western Sydney", away: "North Melbourne", venue: "Sydney Showground Stadium" };
/** 132 all, with a lead of 120 points in between. */
const WIDEST = stateOf([...many("home", "goal", 20, 1), ...many("home", "behind", 12, 2), ...many("away", "goal", 20, 3), ...many("away", "behind", 12, 4)]);
const DRAW = stateOf([["home", "goal", 1, 300], ["away", "goal", 2, 700], ["home", "behind", 3, 1_500], ["away", "behind", 4, 1_700]]);
/** Stopped in the third quarter, after the connection was lost. */
export const STOPPED = stateOf([...inPlay("playing", 3, 970).plays.map(({ side, kind, to }): Point => [side, kind, to.quarter, to.clock]), ["home", "goal", 3, 400]], {
  phase: "playing", quarter: 3, clock: 970, lengths: [1_850, 1_910, null, null], isConfirmed: false, gapFrom: at(3, 970),
});

export const ANSWERS = {
  "final": finalAnswer(),
  "final-no-board": finalAnswer(SCRIPT.state, { standings: null }),
  "final-draw": finalAnswer(DRAW),
  "abandoned": matchAnswer("abandoned", STOPPED, { standings: STANDINGS, result: { players: 12, picks: 88, correct: 31 } }),
  "abandoned-before": matchAnswer("abandoned", null, { players: 1 }),
  "live": matchAnswer("live", inPlay("playing", 3, 970)),
  "hold": matchAnswer("hold", inPlay("playing", 3, 970)),
  "hold-no-score": matchAnswer("hold", null, {}, { startAt: SERVER_NOW }),
  "checking": matchAnswer("checking", { ...SCRIPT.state, isConfirmed: false }),
  "open": matchAnswer("open", null, {}, { startAt: SERVER_NOW + 25 * 60_000, localTime: "2027-01-15T19:25" }),
  "scheduled": matchAnswer("scheduled", null, { players: 0 }, LATER),
  "postponed": matchAnswer("postponed", null, { players: 0 }, LATER),
  "skipped": matchAnswer("scheduled", null, { players: 0 }, { ...LATER, follow: "skipped", overlaps: { home: "Greater Western Sydney", away: "Brisbane Lions" } }),
  "unconfirmed": matchAnswer("scheduled", null, { players: 0 }, { ...LATER, follow: "unconfirmed" }),
  "withdrawn": matchAnswer("scheduled", null, { players: 0 }, { ...LATER, follow: "withdrawn" }),
  "widest": finalAnswer(WIDEST, { players: 1_234, standings: LONG_BOARD, result: { players: 1_234, picks: 25_914, correct: 12_957 } }, LONG_NAMES),
} satisfies Record<string, LiveReply>;
export type MatchState = keyof typeof ANSWERS;

/** "": no label. */
export const LABELS: Record<MatchState, string> = {
  "final": "Full time", "final-no-board": "Full time", "final-draw": "Full time", "widest": "Full time", "checking": "Full time",
  "abandoned": "Abandoned", "abandoned-before": "Abandoned", "live": "Live", "hold": "On hold", "hold-no-score": "On hold", "open": "Picks open",
  "scheduled": "Next match", "postponed": "Next match", "skipped": "Next match", "unconfirmed": "Next match", "withdrawn": "",
};

// ---------- Opening the page ----------

/** An address that no other test uses. */
export const newSlug = () => `2027-01-15-${randomUUID()}`;
/** The answer for an address: a match is always at its own. */
export const withSlug = (reply: LiveReply, slug: string): LiveReply =>
  (typeof reply === "object" && "match" in reply && typeof reply.match === "object" ? { ...reply, match: { ...reply.match, slug } } : reply);

type Replies = { host: LiveReply; browser?: LiveReply; room?: MatchRoom; slug?: string; isHidden?: boolean; beforeOpening?: () => Promise<unknown> };
/** Opens the page of a match, at a new address by default, in front of a room, and waits for nothing. */
export async function openAnswer(page: Page, { host, browser = host, slug = newSlug(), ...options }: Replies) {
  const { server, room } = await openWithRoom(page, withSlug(host, slug), { slug, browser: withSlug(browser, slug), ...options });
  return { server, room, slug, reply: (answer: LiveReply) => { server.home = withSlug(answer, slug); } };
}
export async function openMatch(page: Page, state: MatchState) {
  const opened = await openAnswer(page, { host: ANSWERS[state] });
  await expect(chip(page)).toHaveText(LABELS[state] ? [LABELS[state]] : []);
  // The leaderboard of the room comes after the page.
  if (state === "open" || state === "hold-no-score") await expect(leaderboard(page).getByRole("listitem").first()).toBeVisible();
  return opened;
}

export const MATCH_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  ...Object.fromEntries((Object.keys(ANSWERS) as MatchState[]).map((state) => [`match-${state}`, (page: Page) => openMatch(page, state)])),
  "match-all-plays": async (page) => {
    await openMatch(page, "final");
    await page.getByRole("button", { name: /^Show all \d+ scoring plays$/ }).click();
    await expect(page.locator("[data-block=plays] li")).toHaveCount(SCRIPT.state.plays.length);
  },
  "match-loading": async (page) => {
    await openAnswer(page, { host: "status-500", browser: "silent" });
    await expect(page.getByText("Loading match times…")).toBeVisible();
  },
  "match-down": async (page) => {
    await openAnswer(page, { host: "status-500" });
    await expect(chip(page)).toHaveText("Unavailable");
  },
};
