// The states of the page of the campaign, shared by its checks and by the screenshots.
import { expect, type Page } from "@playwright/test";
import { openCampaign, type Day } from "./app";

export const CAMPAIGN_TEXTS = {
  loading: "Loading the numbers…",
  empty: "No views yet. The numbers will show up here.",
  error: "The numbers are unavailable right now. Try again later.",
};

export const dayOf = (day: string, views = 0, players = 0, entries = 0, correct = 0): Day => ({ day, views, players, entries, correct });
/** `count` days in a row, from 1 January 2027. */
export const daysFrom = (count: number, numbersOf: (i: number) => [number, number, number, number]) =>
  Array.from({ length: count }, (_, i) => dayOf(new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10), ...numbersOf(i)));

const WEEK: [number, number, number, number][] = [[212, 38, 21, 9], [187, 31, 19, 6], [9, 0, 0, 0], [240, 44, 30, 13], [166, 1, 0, 0], [201, 36, 23, 11], [219, 40, 24, 8]];

export const campaignStatus = (page: Page) => page.getByRole("main").getByRole("status");
/** The title, the number and the detail of each of the three numbers. */
export const tiles = (page: Page) => page.locator("dl > div");
export const dayRows = (page: Page) => page.getByRole("table", { name: "Day by day" }).locator("tbody tr");

const openMessage = (reply: Parameters<typeof openCampaign>[1], message: string) => async (page: Page) => {
  await openCampaign(page, reply);
  await expect(campaignStatus(page)).toHaveText(message);
};
const openNumbers = (days: Day[]) => async (page: Page) => {
  await openCampaign(page, { days });
  await expect(tiles(page)).toHaveCount(3);
};

export const CAMPAIGN_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "campaign-numbers": openNumbers(daysFrom(7, (i) => WEEK[i])),
  "campaign-widest": openNumbers([dayOf("2027-01-20", 123_455, 123_456, 123_456, 123_456), dayOf("2027-01-21", 1)]),
  "campaign-no-players": openNumbers([dayOf("2027-01-07", 12)]),
  "campaign-no-picks": openNumbers([dayOf("2027-01-07", 12, 3)]),
  "campaign-empty": openMessage({ days: [] }, CAMPAIGN_TEXTS.empty),
  "campaign-error": openMessage("status-500", CAMPAIGN_TEXTS.error),
  "campaign-loading": openMessage("silent", CAMPAIGN_TEXTS.loading),
};
