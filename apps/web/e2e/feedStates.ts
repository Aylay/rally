// The match that follows the simulated feed, shared by its checks and by the screenshots.
import { feedIdOf, feedOf, loopStartOf, sequenceStartOf, type FeedSend, type PredictionId } from "@rally/engine";
import { expect, type Page } from "@playwright/test";
import { TIMING, joinAsLee, openSynced, panelTitle, panelTop, pick, pickStatus, plays, recapLines, score, type Choices } from "./app";
import { BRONZE, H1 } from "./boardStates";
import { PICK_IDS, type Pick } from "./halfTimeStates";

const at = (sequence: number, loop = 1) => ({ loop, sequence });

/** The start of a sequence, in ms since the start of its loop. */
export const startOf = (sequence: number) => sequenceStartOf(TIMING, sequence);
/** The time since the start of the first loop. */
export const timeIn = (loop: number, ms = 0) => loopStartOf({ ...TIMING, baseStartedAt: 0 }, loop) + ms;

/** The planned time of a message in its loop, by id. */
export const plannedAt = (id: string, loop: number) => feedOf(loop, TIMING).find(({ message }) => feedIdOf(message) === id)!.message.at;
/** The match of an odd loop is corrected, then its half is official. */
export const CORRECTED_AT = startOf(31) + 5_250, OFFICIAL_AT = startOf(31) + 9_000;

export const isEvent = ({ message }: FeedSend, sequence: number) => message.kind === "event" && message.event.sequence === sequence;
/** The server never gets this event. */
export const without = (sequence: number) => (send: FeedSend) => (isEvent(send, sequence) ? null : 0);

export const openFeed = (page: Page, sequence: number, loop = 1, options: Parameters<typeof openSynced>[2] = {}) =>
  openSynced(page, at(sequence, loop), { isFeedOn: true, ...options });

/** Lee joins while a prediction is open and picks, and the server knows it, with the picks of others. */
export async function openFeedPicked(
  page: Page, { sequence, loop = 1, id, label, choice, others = {}, options }:
  { sequence: number; loop?: number; id: PredictionId; label: string; choice: string; others?: Record<string, Choices>; options?: Parameters<typeof openSynced>[2] },
) {
  const app = await openFeed(page, sequence, loop, options);
  await joinAsLee(page);
  await pick(page, label);
  app.room.knows({ Lee: { [id]: choice }, ...others });
  return app;
}

/** The same, on the top scorer of an odd loop: Mills at first, then Ingles once two baskets are corrected. */
export const openTopScorerFeed = (page: Page, label: Pick, options: Parameters<typeof openSynced>[2] = {}, others: Record<string, Choices> = {}) =>
  openFeedPicked(page, { sequence: 18, id: H1, label, choice: PICK_IDS[label], others, options });

export const LOCKED = "Your pick: Mills. Waiting for the result.";
export const WAITING_TITLE = "Full time. Waiting for the official result.";

export const HIT = "You got it: +10 pts.";
export const CORRECTION = "Correction: two baskets go to Ingles, not Mills.";
export const GAIN = `${CORRECTION} You gain 10 pts.`, LOSE = `${CORRECTION} You lose 10 pts.`;

/** A state of the half-time: the choice, the time, then the title and the message. */
const halfState = (label: Pick, ms: number, title: string, message: string) => async (page: Page) => {
  const app = await openTopScorerFeed(page, label);
  await app.runToTime(ms);
  await expect(panelTitle(page)).toHaveText(title);
  await expect(pickStatus(page)).toHaveText(message);
  return app;
};

/** The basket 44 of the loop 2, given with 2 points instead of 3, has just been corrected. */
async function openScoreCorrected(page: Page) {
  const app = await openFeed(page, 43, 2);
  await app.runToTime(plannedAt("event#044#2", 2) + 500, 2);
  await expect(score(page)).toContainText("Score corrected");
  return app;
}

export const FEED_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  // The end of the second quarter has not come.
  "feed-half-waiting": async (page) => {
    const app = await openTopScorerFeed(page, "Mills", { feedDelay: without(31) });
    await app.runToTime(startOf(31) + 1_000);
    await expect(panelTop(page)).toHaveText("Prediction 2 of 3Locked");
    await expect(pickStatus(page)).toHaveText(LOCKED);
    return app;
  },
  "feed-half-provisional": halfState("Mills", startOf(31) + 2_000, "Top scorer: Mills Provisional", `${HIT} Equal 1st so far.`),
  "feed-half-corrected": halfState("Ingles", CORRECTED_AT + 500, "Top scorer: Ingles Provisional", GAIN),
  "feed-half-lost": halfState("Mills", CORRECTED_AT + 500, "Top scorer: Ingles Provisional", LOSE),
  "feed-half-official": halfState("Ingles", OFFICIAL_AT + 500, "Top scorer: Ingles Official", GAIN),
  "feed-score-corrected": openScoreCorrected,
  // Both kinds of error leave a trace: another player here, other points in the state before.
  "feed-plays-corrected": async (page) => {
    const app = await openTopScorerFeed(page, "Ingles");
    await app.runToTime(startOf(33) + 1_000);
    await expect(plays(page).getByText("Corrected, was Mills")).toHaveCount(2);
    await plays(page).getByRole("heading").evaluate((title) => title.scrollIntoView()); // on a phone, they are below
    return app;
  },
  "feed-recap-provisional": async (page) => {
    const app = await openFeedPicked(page, { sequence: 58, id: BRONZE, label: "France", choice: "team_fra" });
    await app.runToTime(startOf(74) + 2_000);
    await expect(panelTitle(page)).toHaveText(/^Full time\. (Equal )?\w+ so far\.$/);
    return app;
  },
  // The end of the match has not come. In the loop 4, it is completed 0.5 seconds after the start of the break.
  "feed-recap-waiting": async (page) => {
    const app = await openFeedPicked(page, { sequence: 58, loop: 4, id: BRONZE, label: "France", choice: "team_fra", options: { feedDelay: without(72) } });
    await app.runToTime(startOf(74) + 300, 4);
    await expect(panelTitle(page)).toHaveText(WAITING_TITLE);
    await expect(recapLines(page).last()).toHaveText("Bronze medal");
    return app;
  },
};
