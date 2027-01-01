// The states of the page of football, shared by its checks and by the screenshots.
import { expect, type Page } from "@playwright/test";
import { SERVER_NOW, openSeason, type LiveReply } from "./app";
import { localTimeOf, matchOf, scoreAt, totalsOf } from "./liveStates";

const HOUR = 3_600_000, DAY = 24 * HOUR;

/** The page, by zone. */
export const chip = (page: Page) => page.locator("header [data-chip]");
export const block = (page: Page, name: "coming" | "past" | "wait") => page.locator(`[data-block=${name}]`);
export const blocks = (page: Page) => page.locator("[data-block]").evaluateAll((all) => all.map((e) => (e as HTMLElement).dataset.block));
/** What is on screen and read: each text, its white space joined. */
export const textOf = async (page: Page, selector: string) => (await page.locator(selector).innerText()).replaceAll(/\s+/g, " ").trim();

export const seasonMatch = (id: number, home: string, away: string, at: number, changes: object = {}) => ({
  id: `2027-${id}`, slug: `2027-${id}-v-x`, home, away, venue: "M.C.G.", roundName: "Round 1", startAt: at, localTime: localTimeOf(at), follow: "followed", ...changes,
});
export const pastMatch = (id: number, home: string, away: string, score: object, changes: object = {}) =>
  ({ ...seasonMatch(id, home, away, SERVER_NOW - id * DAY), score, isAbandoned: false, players: 24, ...changes });

export const UPCOMING = [
  seasonMatch(11, "Carlton", "Essendon", SERVER_NOW + 30 * HOUR),
  seasonMatch(12, "Greater Western Sydney", "Brisbane Lions", SERVER_NOW + 31 * HOUR, { follow: "skipped", overlaps: { home: "Carlton", away: "Essendon" }, venue: "Sydney Showground" }),
  seasonMatch(13, "West Coast", "Port Adelaide", SERVER_NOW + 55 * HOUR, { venue: "Perth Stadium" }),
  seasonMatch(14, "Hawthorn", "St Kilda", SERVER_NOW + 60 * HOUR, { follow: "unconfirmed", venue: "York Park" }),
  seasonMatch(15, "Fremantle", "Adelaide", SERVER_NOW + 61 * HOUR, { follow: "withdrawn" }),
];
export const PAST = [
  pastMatch(1, "Sydney", "Geelong", totalsOf(12, 9, 11, 10)),
  pastMatch(2, "Greater Western Sydney", "Western Bulldogs", totalsOf(20, 12, 20, 12), { players: 1 }),
  pastMatch(3, "Richmond", "Gold Coast", totalsOf(3, 2, 5, 4), { isAbandoned: true, players: 0 }),
];
export const NO_TOTALS = { matches: 0, joined: 0, picks: 0, correct: 0 };
export const SUMS = { matches: 3, joined: 1_025, picks: 12_340, correct: 6_170 };

type Season = { upcoming?: unknown; past?: unknown; totals?: unknown };
export const season = (status: string, match: object | null, { upcoming = UPCOMING, past = PAST, totals = SUMS }: Season = {}): Record<string, unknown> =>
  ({ serverNow: SERVER_NOW, isLiveEnabled: true, status, match, upcoming, past, totals });
const EMPTY = { past: [], totals: NO_TOTALS };
const LATER = { startAt: SERVER_NOW + 50 * HOUR, players: 0 };

export const SEASONS = {
  "live": season("live", matchOf({ score: scoreAt("playing", 3, 970) })),
  "break": season("live", matchOf({ score: scoreAt("break", 3, 1_900) })),
  "hold": season("hold", matchOf({ score: scoreAt("playing", 3, 970) })),
  "hold-no-score": season("hold", matchOf()),
  "checking": season("checking", matchOf({ score: scoreAt("full", 4, 1_900) })),
  "open": season("open", matchOf({ startAt: SERVER_NOW + 25 * 60_000 })),
  "open-late": season("open", matchOf()),
  "next-no-past": season("next", matchOf(LATER), EMPTY),
  "next": season("next", matchOf(LATER)),
  "postponed": season("postponed", matchOf(LATER)),
  "next-unconfirmed": season("next", matchOf({ ...LATER, follow: "unconfirmed" })),
  "none": season("none", null),
  "down": season("down", null),
  "down-no-past": season("down", null, EMPTY),
  "widest-score": season("live", matchOf({ players: 1_234, score: scoreAt("playing", 4, 2_150, totalsOf(20, 12, 20, 12)) })),
  "longest-fixture": season("next", matchOf({ ...LATER, home: "Greater Western Sydney", away: "Western Bulldogs", venue: "Sydney Showground Stadium" })),
} satisfies Record<string, LiveReply>;

const LABELS: Record<keyof typeof SEASONS, string> = {
  "live": "Live", "break": "Live", "hold": "On hold", "hold-no-score": "On hold", "checking": "Full time", "open": "Picks open", "open-late": "Picks open",
  "next-no-past": "Next match", "next": "Next match", "postponed": "Next match", "next-unconfirmed": "Next match", "none": "No match", "down": "Unavailable",
  "down-no-past": "Unavailable", "widest-score": "Live", "longest-fixture": "Next match",
};

export async function openFootballPage(page: Page, state: keyof typeof SEASONS) {
  const server = await openSeason(page, SEASONS[state]);
  await expect(chip(page)).toHaveText(LABELS[state]);
  return server;
}
export async function openSeasonLoading(page: Page) {
  const server = await openSeason(page, "silent");
  await expect.poll(() => server.homeReads).toBe(1);
  await expect(page.getByText("Loading match times…")).toBeVisible();
  return server;
}

export const FOOTBALL_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "football-loading": openSeasonLoading,
  ...Object.fromEntries((Object.keys(SEASONS) as (keyof typeof SEASONS)[]).map((state) => [`football-${state}`, (page: Page) => openFootballPage(page, state)])),
  "football-failure": async (page) => {
    await openSeason(page, "status-500");
    await expect(chip(page)).toHaveText("Unavailable");
  },
};
