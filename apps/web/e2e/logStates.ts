// The log of the feed, shared by its checks and by the screenshots.
import type { FeedSend } from "@rally/engine";
import { expect, type Page } from "@playwright/test";
import { notice, openPage, plays } from "./app";
import { OFFICIAL_AT, openFeed, startOf } from "./feedStates";

export const log = (page: Page) => page.locator("details#feed-log");
export const logTitle = (page: Page) => log(page).getByRole("heading", { level: 2, name: "Feed log" });
export const logHead = (page: Page) => log(page).locator("summary");
export const logRows = (page: Page) => log(page).locator("ol > li");
export const showAllButton = (page: Page) => log(page).getByRole("button");
/** What stays on screen when the log is closed, next to the title. */
export const expectCounts = (page: Page, counts: string) => expect(logHead(page)).toHaveText(`Feed log${counts}`);

export const headerMention = (page: Page) => page.getByRole("banner").getByRole("link", { name: "Simulated feed", exact: true });
export const playsMention = (page: Page) => plays(page).getByRole("link", { name: "Simulated feed", exact: true });

export const NONE = "No messages received. This page is playing the same script by itself.";

/** The server gets nothing sent from `ms` on. */
export const silentFrom = (ms: number) => ({ sentAt }: FeedSend) => (sentAt >= ms ? null : 0);

async function openLog(page: Page) {
  await headerMention(page).click();
  await expect(log(page)).toHaveAttribute("open");
}

/** Half time of an odd loop: both corrections and the official result have come. */
async function openHalfTime(page: Page) {
  const app = await openFeed(page, 5);
  await app.runToTime(OFFICIAL_AT + 500);
  await expect(logRows(page).first()).toContainText("Official result, Top scorer");
  return app;
}

export const LOG_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "log-closed": async (page) => {
    await openHalfTime(page);
    await expect(log(page)).not.toHaveAttribute("open");
  },
  "log-open": async (page) => {
    await openHalfTime(page);
    await openLog(page);
  },
  "log-filled": async (page) => {
    const app = await openFeed(page, 5, 1, { feedDelay: silentFrom(startOf(26)) });
    await app.runToTime(OFFICIAL_AT + 3_500); // completed 3 seconds after its time
    await openLog(page);
    await expect(logRows(page).first()).toContainText("Filled in by this page");
  },
  "log-none": async (page) => {
    await openPage(page, { loop: 1, sequence: 30 }, { isFeedOn: true, door: "refused" });
    await expect(notice(page)).toContainText("Shared play is unavailable.");
    await openLog(page);
    await expectCounts(page, NONE);
  },
};
