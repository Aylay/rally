// After a reload, until the server gives my picks back: a pick that the page does not know is never called missing.
import { expect, test, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectJoined, expectRejoining, expectRetryAfter, joinAsLee, lastResult, line, notice, openPage, openSynced, option, panelTitle, pick,
  pickStatus, recapLines, sharedLoop, untilRejoining,
} from "./app";
import { Q1 } from "./boardStates";
import { LEE, TEXTS } from "./panelStates";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const TICK_MS = 1500;
const QUICK_RETRIES = [2000, 4000, 8000, 15000]; // 29 seconds: 19 events later, almost 20, or 9 with the half-time
type Mark = "correct" | "missed" | "none" | "unknown" | null;

const expectTrack = (page: Page, marks: Mark[]) => expect.poll(() => line(page).locator("[data-window]").evaluateAll((windows) =>
  windows.map((e) => e.querySelector("[data-mark]")?.getAttribute("data-mark") ?? null))).toEqual(marks);
const expectSequence = (page: Page, sequence: number) => expect(line(page).locator(`[data-now="${sequence}"]`)).toBeVisible();

/** Lee comes back, and the page is in this state at `sequence`, in the first loop. */
const OPENS = {
  "rejoining": async (page: Page, sequence: number) => {
    const room = await openPage(page, at(sequence), { storage: LEE, door: "stuck" });
    await expectRejoining(page);
    return room;
  },
  "reconnecting": async (page: Page, sequence: number) => {
    const room = await openPage(page, at(sequence), { storage: LEE, door: "refused" });
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    return room;
  },
  "solo-offline": async (page: Page, sequence: number) => {
    const room = await openPage(page, at(sequence - (sequence === 33 ? 9 : 19)), { storage: LEE, door: "refused" });
    for (const delay of QUICK_RETRIES) await expectRetryAfter(page, "socket", delay);
    await expect(notice(page)).toContainText("Shared play is unavailable.");
    return room;
  },
};

for (const [state, open] of Object.entries(OPENS)) {
  test.describe(state, () => {
    test("picks closed: a dot, and nothing is said", async ({ page }) => {
      await open(page, 27);
      await expectSequence(page, 27);
      await expectTrack(page, ["unknown", null, null]);
      await expect(pickStatus(page)).toHaveText("");
    });

    test("result known: the same", async ({ page }) => {
      await open(page, 31);
      await expectSequence(page, 31);
      await expectTrack(page, ["unknown", "unknown", null]);
      await expect(pickStatus(page)).toHaveText("");
    });

    test("the last result is not recalled", async ({ page }) => {
      await open(page, 33);
      await expectSequence(page, 33);
      await expect(panelTitle(page)).toHaveText("Who wins the bronze medal?");
      await expect(lastResult(page)).toHaveCount(0);
      await expectTrack(page, ["unknown", "unknown", null]);
    });

    test("the break: three dots, without a word for a screen reader", async ({ page }) => {
      await open(page, 76);
      await expect(recapLines(page)).toHaveText(["Q1 leader: Australia", "Top scorer: InglesCuppledown CoffeeFictional brandCampaign results", "Bronze medal: France"]);
      expect(await recapLines(page).locator("> svg").evaluateAll((marks) => marks.map((mark) =>
        [mark.getAttribute("data-mark"), mark.getAttribute("aria-hidden"), mark.getAttribute("role"), mark.getAttribute("aria-label")])))
        .toEqual(Array(3).fill(["unknown", "true", null, null]));
      await expectTrack(page, ["unknown", "unknown", "unknown"]);
      await expect(panelTitle(page)).toHaveText(TEXTS.noPick);
      await expect(pickStatus(page)).toHaveText("");
    });

    test("once my picks are back, everything is known", async ({ page }) => {
      const room = await open(page, 27);
      room.savedPicks = { [Q1]: "team_aus" };
      if (state === "rejoining") room.unblock("open");
      else {
        room.door = "open";
        await expectRetryAfter(page, "socket", state === "reconnecting" ? 2000 : 60_000);
      }
      await expectJoined(page);
      if (state === "solo-offline") await page.clock.runFor(10 * TICK_MS); // the half-time has taken 10 of the events of this minute
      await expectTrack(page, ["correct", state === "solo-offline" ? "none" : null, null]); // a minute later, the second result too
      await expect(pickStatus(page)).toHaveText(TEXTS.lockedNone);
    });

    test("in the next loop, everything is known again", async ({ page }) => {
      await openPage(page, at(76), { storage: LEE, door: state === "rejoining" ? "stuck" : "refused" });
      await expect(sharedLoop(page, 1)).toBeVisible();
      await expectTrack(page, ["unknown", "unknown", "unknown"]);
      if (state === "rejoining") await page.clock.runFor(19 * TICK_MS);
      else {
        for (const delay of QUICK_RETRIES.slice(0, 3)) await expectRetryAfter(page, "socket", delay);
        if (state === "reconnecting") await page.clock.runFor(14_500);
        else await expectRetryAfter(page, "socket", 15_000);
      }
      await expect(sharedLoop(page, 2)).toBeVisible();
      await expectSequence(page, 12);
      await expect(notice(page)).toContainText({ "rejoining": "Getting", "reconnecting": "Connection lost", "solo-offline": "Shared play" }[state]!);
      await expect(pickStatus(page)).toHaveText(TEXTS.lockedNone);
      if (state === "reconnecting") return; // the last quick retry comes too soon
      await page.clock.runFor(4 * TICK_MS);
      await expectSequence(page, 16);
      await expect(pickStatus(page)).toHaveText("Australia. No pick from you this time.");
      await expectTrack(page, ["none", null, null]);
    });
  });
}

test("a pick that the page knows is shown as usual, next to one it does not know", async ({ page }) => {
  await openPage(page, at(20), { storage: LEE, door: "stuck", halfTimeMs: 0 });
  await untilRejoining(page);
  await pick(page, "Mills", null);
  await page.clock.runFor(11 * TICK_MS);
  await expectSequence(page, 31);
  await expect(pickStatus(page)).toHaveText("Ingles. You picked Mills.");
  await expectTrack(page, ["unknown", "missed", null]);
  await page.clock.runFor(2 * TICK_MS);
  await expect(lastResult(page)).toHaveText("Top scorer: Ingles. You picked Mills.");
});

test("a player who has really picked nothing: the dash and the sentences stay, through a cut and the return", async ({ page }) => {
  const { room, jumpTo } = await openSynced(page, at(5));
  await joinAsLee(page);
  room.door = "stuck";
  await room.cutConnection();
  await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
  await jumpTo(at(12));
  await expect(pickStatus(page)).toHaveText(TEXTS.lockedNone);
  await jumpTo(at(16));
  await expect(pickStatus(page)).toHaveText("Australia. No pick from you this time.");
  await expectTrack(page, ["none", null, null]);
  room.joinAnswer = "silent";
  room.unblock("open");
  await expect.poll(() => room.joins.length).toBe(2);
  await expectRejoining(page);
  await expect(pickStatus(page)).toHaveText("Australia. No pick from you this time.");
  await expectTrack(page, ["none", null, null]);
  await page.clock.runFor(2 * TICK_MS);
  await expect(lastResult(page)).toHaveText("Q1 leader: Australia. No pick from you.");
});

test("a visitor without a connection: nothing is unknown", async ({ page }) => {
  await openPage(page, at(16), { door: "refused" });
  await expect(notice(page)).toContainText("Shared play is unavailable.");
  await expect(option(page, "France")).toBeDisabled();
  await expect(pickStatus(page)).toHaveText("Australia. No pick from you this time.");
  await expectTrack(page, ["none", null, null]);
});
