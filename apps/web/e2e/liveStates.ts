// The states of the card of football, shared by its checks and by the screenshots.
import type { FootballPhase, FootballTotals } from "@rally/engine";
import { expect, type Page } from "@playwright/test";
import { SERVER_NOW, openHome, type LiveReply } from "./app";

export const card = (page: Page, sport: "football" | "basketball") => page.locator(`[data-sport=${sport}]`);
/** Every text of the card of football, in order, as it is read: what is only drawn is left out. */
export const readCard = (page: Page) => card(page, "football").evaluate((e) => {
  const copy = e.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll("[aria-hidden=true]")) hidden.remove();
  const texts: string[] = [], walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) if (walker.currentNode.textContent!.trim()) texts.push(walker.currentNode.textContent!);
  return texts;
});
export const cta = (page: Page, sport: "football" | "basketball" = "football") => card(page, sport).getByRole("link");
export const order = (page: Page) => page.locator("[data-sport]").evaluateAll((cards) => cards.map((e) => (e as HTMLElement).dataset.sport));
export const ink = (page: Page) => page.locator("[data-ink]").evaluateAll((cards) => cards.map((e) => (e as HTMLElement).dataset.sport));

export const SLUG = "2027-03-17-north-melbourne-v-western-bulldogs";
export const totalsOf = (...[hg, hb, ag, ab]: number[]): FootballTotals => ({ home: { goal: hg, behind: hb }, away: { goal: ag, behind: ab } });
/** 64 to 57. */
export const TOTALS = totalsOf(9, 10, 8, 9);
export const scoreAt = (phase: FootballPhase, quarter: number, clock = 0, totals = TOTALS) => ({ phase, quarter, clock, totals });

type Changes = { players?: number; score?: object | null; startAt?: number; home?: string; away?: string; [key: string]: unknown };
/** The time in Melbourne in summer, as the server sends it. */
export const localTimeOf = (ms: number) => new Date(ms + 11 * 3_600_000).toISOString().slice(0, 16);
export const matchOf = (changes: Changes = {}) => ({
  id: "2027-40308", slug: SLUG, home: "North Melbourne", away: "Western Bulldogs", venue: "Docklands", roundName: "Round 1",
  startAt: SERVER_NOW, localTime: localTimeOf(changes.startAt ?? SERVER_NOW), follow: "followed", players: 12, score: null, ...changes,
});
export const answer = (status: string, match: object | null = matchOf()): Record<string, unknown> => ({ serverNow: SERVER_NOW, isLiveEnabled: true, status, match });
export const LIVE = answer("live", matchOf({ score: scoreAt("playing", 3, 970) }));

const MINUTE = 60_000;
export const ANSWERS = {
  "live": LIVE,
  "hold": answer("hold", matchOf({ score: scoreAt("playing", 3, 970) })),
  "checking": answer("checking", matchOf({ score: scoreAt("full", 4, 1_900) })),
  "open": answer("open", matchOf({ startAt: SERVER_NOW + 25 * MINUTE })),
  "next": answer("next", matchOf({ startAt: SERVER_NOW + 3 * 24 * 60 * MINUTE, players: 0 })),
  "none": answer("none", null),
  "down": answer("down", null),
  "hold-no-score": answer("hold"),
  "unconfirmed": answer("next", matchOf({ startAt: SERVER_NOW + 3 * 24 * 60 * MINUTE, players: 0, follow: "unconfirmed" })),
  "postponed": answer("postponed", matchOf({ startAt: SERVER_NOW + 3 * 24 * 60 * MINUTE, players: 0 })),
  "widest": answer("live", matchOf({ players: 1_234, score: scoreAt("break", 3, 1_900, totalsOf(15, 10, 15, 10)) })),
} satisfies Record<string, LiveReply>;

const from = (quarter: number, clock: number | null) => ({ quarter, clock });
type Point = [side: "home" | "away", kind: "goal" | "behind", quarter: number, clock: number | null];
export const playsFrom = (points: Point[]) => points.map(([side, kind, quarter, clock], i) =>
  ({ n: i + 1, side, kind, from: from(quarter, clock), to: from(quarter, clock), receivedAt: SERVER_NOW }));
/** The answer about the points of a match. */
export const playsAnswer = (score: ReturnType<typeof scoreAt>, lengths: (number | null)[], points: Point[]) => ({
  serverNow: SERVER_NOW, isLiveEnabled: true, status: "live", players: 12, isFull: false, match: matchOf(), standings: null, result: null,
  live: { rev: 3, closed: {}, sourceAt: SERVER_NOW, heardAt: SERVER_NOW, state: { ...score, lengths }, plays: playsFrom(points) },
});

/** 64 to 57, with a lead that changes side. */
const POINTS: Point[] = [
  ["home", "goal", 1, 120], ["home", "behind", 1, 300], ["away", "goal", 1, 480], ["away", "goal", 1, 700], ["home", "behind", 1, 900],
  ["away", "behind", 1, 1_100], ["home", "goal", 1, 1_300], ["home", "goal", 1, 1_600], ["away", "behind", 1, 1_750],
  ["away", "goal", 2, 90], ["away", "goal", 2, 260], ["away", "behind", 2, 400], ["home", "behind", 2, 520], ["away", "goal", 2, 700], ["home", "goal", 2, 900],
  ["home", "behind", 2, 1_000], ["away", "behind", 2, 1_100], ["home", "goal", 2, 1_300], ["home", "behind", 2, 1_400], ["away", "goal", 2, 1_600], ["away", "behind", 2, 1_800],
  ["home", "goal", 3, 60], ["home", "goal", 3, 150], ["home", "behind", 3, 220], ["home", "goal", 3, 300], ["away", "behind", 3, 380], ["home", "goal", 3, 460],
  ["home", "behind", 3, 500], ["away", "goal", 3, 560], ["home", "behind", 3, 600], ["away", "behind", 3, 640], ["home", "behind", 3, 700], ["away", "behind", 3, 730],
  ["home", "behind", 3, 760], ["away", "goal", 3, 800], ["away", "behind", 3, 900],
];
const LENGTHS = [1_850, 1_910, null, null];
export const PLAYS: Record<string, Record<string, unknown>> = {
  "live": playsAnswer(scoreAt("playing", 3, 970), LENGTHS, POINTS),
  "hold": playsAnswer(scoreAt("playing", 3, 970), LENGTHS, POINTS),
  "checking": playsAnswer(scoreAt("full", 4, 1_900), [1_850, 1_910, 1_800, 1_900], POINTS),
};

/** The label of each state, once it is there. */
export const CHIPS: Record<keyof typeof ANSWERS, string> = {
  "live": "Live", "hold": "On hold", "checking": "Full time", "open": "Picks open", "next": "Next match", "none": "No match", "down": "Unavailable",
  "hold-no-score": "On hold", "unconfirmed": "Next match", "postponed": "Next match", "widest": "Live",
};

export async function openFootball(page: Page, state: keyof typeof ANSWERS) {
  const server = await openHome(page, ANSWERS[state], { plays: PLAYS[state] });
  await expect(card(page, "football").locator("[data-chip]")).toHaveText(CHIPS[state]);
  if (PLAYS[state] && page.viewportSize()!.width >= 900) await expect(card(page, "football").locator("[data-strip] path")).toHaveCount(1);
  return server;
}
export async function openHomeLoading(page: Page) {
  const server = await openHome(page, "silent");
  await expect.poll(() => server.homeReads).toBe(1);
  await expect(card(page, "football")).toContainText("Loading match times…");
  return server;
}

export const HOME_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "home-loading": openHomeLoading,
  ...Object.fromEntries((Object.keys(ANSWERS) as (keyof typeof ANSWERS)[]).map((state) => [`home-${state}`, (page: Page) => openFootball(page, state)])),
};
