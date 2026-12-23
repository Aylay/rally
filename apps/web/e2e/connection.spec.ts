import { expect, test } from "@playwright/test";
import {
  SYNC, bannersSeen, checkConsoleAfterEachTest, countAttempts, expectRetryAfter, expectStandings, joinAsLee, openPage, openSynced,
  option, pick, setTabHidden, status, submitName, waitForRetryArmed,
} from "./app";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const MINUTE = 60_000;
const RECONNECTING = "Connection lost. Reconnecting…";
const REJOINING = "Getting your spot back…";
const SOLO = "Shared play is unavailable. You're playing solo against the CPUs.";
const TOKEN = "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11";
const LEE_SAVED = JSON.stringify({ name: "Lee", token: TOKEN });

const WITH_ZED = ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 Zed 0"];

test.describe("player", () => {
  test("retries after 2, 4, 8, 15 then 60 seconds, plays solo meanwhile, and gets the spot back", async ({ page }) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 3 });
    await joinAsLee(page);
    await pick(page, "Australia");
    room.sendPicked("Zed", "pred_q1_leader");
    await room.handled();
    room.door = "refused";
    await room.cutConnection();
    await expect(status(page)).toHaveText(RECONNECTING);
    await expectStandings(page, WITH_ZED);

    for (const delay of [2000, 4000, 8000]) {
      await expectRetryAfter(page, "socket", delay);
      await expect(status(page)).toHaveText(RECONNECTING);
    }
    await waitForRetryArmed(page, 15000);
    await expect(status(page)).toHaveText(RECONNECTING);
    await expectRetryAfter(page, "socket", 15000);
    await expect(status(page)).toHaveText(SOLO);
    // Sequence 22: Rebel and I had the first answer right. Zed is gone, my name and my points are not.
    await expectStandings(page, ["1 Lee 10", "1 Rebel 10", "3 Chalk 0", "3 Flip 0"]);

    await expectRetryAfter(page, "socket", MINUTE);
    room.door = "stuck";
    await expectRetryAfter(page, "socket", MINUTE);
    await expect.poll(() => room.connections).toBe(7);
    await expect(status(page)).toHaveText(SOLO); // an attempt is not a connection
    room.joinAnswer = "silent";
    room.unblock("open");
    await expect(status(page)).toHaveText(REJOINING);
    await expect.poll(() => room.joins.length).toBe(2);
    room.sendJoined("Lee");
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.joins[1]).toEqual(room.joins[0]);

    // Each state has been shown once, in this order, without blinking.
    const banners = await bannersSeen(page);
    const seen = banners.filter((text) => [RECONNECTING, SOLO, REJOINING].includes(text));
    expect(seen).toEqual([RECONNECTING, SOLO, REJOINING]);

    room.joinAnswer = "joined";
    await room.cutConnection();
    await expect(status(page)).toHaveText(RECONNECTING);
    await expectRetryAfter(page, "socket", 2000);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.connections).toBe(8);
  });

  test("keeps the last roster and the choice while reconnecting", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    await pick(page, "Australia");
    room.door = "stuck";
    await room.cutConnection();
    await expectRetryAfter(page, "socket", 2000);
    await expect.poll(() => room.connections).toBe(2);
    await expect(status(page)).toHaveText(RECONNECTING);
    await expectStandings(page, WITH_ZED);
    await expect(option(page, "Australia")).toContainText("✓");
    room.unblock("open");
    await expect(page.getByText("2 WATCHING")).toBeVisible();
  });

  test("a join cut before its answer is sent again with the same token", async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.joinAnswer = "silent";
    await submitName(page, "Lee");
    await expect.poll(() => room.joins.length).toBe(1);
    await room.cutConnection();
    await expect(status(page)).toHaveText(RECONNECTING);
    room.joinAnswer = "joined";
    await expectRetryAfter(page, "socket", 2000);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.joins).toEqual([1, 2].map(() => ({ action: "join", v: 2, name: "Lee", token: room.joins[0].token })));
    expect(room.connections).toBe(2);
  });

  test("a join without an answer closes the connection after 8 seconds, and does not reset the delays", async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.joinAnswer = "silent";
    await submitName(page, "Lee");
    await expect.poll(() => room.joins.length).toBe(1);
    await page.clock.runFor(7999);
    await expect(page.getByRole("button", { name: "Joining…" })).toBeVisible();
    expect(room.closedByPage).toBe(0);
    await page.clock.runFor(1);
    await expect(status(page)).toHaveText(RECONNECTING);
    await expect.poll(() => room.closedByPage).toBe(1);

    await expectRetryAfter(page, "socket", 2000);
    await expect.poll(() => room.joins.length).toBe(2);
    await expect(status(page)).toHaveText(REJOINING);

    // The first connection ends only now: the second one must not suffer from it.
    await room.endLate(1);
    await room.handled();
    await expect(status(page)).toHaveText(REJOINING);

    await page.clock.runFor(8000);
    await expect(status(page)).toHaveText(RECONNECTING);
    room.joinAnswer = "joined";
    await expectRetryAfter(page, "socket", 4000);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    await page.clock.runFor(MINUTE);
    expect(room.connections).toBe(3);
    expect(room.joins).toHaveLength(3);
    expect(new Set(room.joins.map((m) => m.token)).size).toBe(1);
  });

  test("a first connection refused after a reload keeps the name on screen", async ({ page }) => {
    const room = await openPage(page, START, { storage: LEE_SAVED, door: "refused" });
    await expect(status(page)).toHaveText(RECONNECTING);
    for (const delay of [2000, 4000, 8000, 15000]) await expectRetryAfter(page, "socket", delay);
    await expect(status(page)).toHaveText(SOLO);
    await expect(page.getByText("Lee (you)")).toBeVisible();
    room.door = "open";
    await expectRetryAfter(page, "socket", MINUTE);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.joins).toEqual([{ action: "join", v: 2, name: "Lee", token: TOKEN }]);
    expect(room.connections).toBe(6);
  });
});

test.describe("visitor", () => {
  test("plays solo when the connection is refused, then gets the form", async ({ page }) => {
    const room = await openPage(page, START, { door: "refused" });
    await expect(status(page)).toHaveText(SOLO);
    await expect(page.getByPlaceholder("your name")).toHaveCount(0);
    await expectRetryAfter(page, "socket", 2000);
    await expectRetryAfter(page, "socket", 4000);
    room.door = "open";
    await expectRetryAfter(page, "socket", 8000);
    await expect(page.getByText("JOIN THE GAME")).toBeVisible();
    await expect(page.getByPlaceholder("your name")).toBeEnabled();
    expect(room.connections).toBe(4);

    // For a visitor, an open connection is enough to start again at 2 seconds.
    await room.handled();
    await room.cutConnection();
    await expect(status(page)).toHaveText(SOLO);
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Rebel 0", "1 You 0"]);
    await expectRetryAfter(page, "socket", 2000);
    await expect(page.getByText("JOIN THE GAME")).toBeVisible();
    expect(room.connections).toBe(5);
    expect(room.received).toEqual([SYNC, SYNC]);
  });
});

test.describe("hidden tab", () => {
  test("closes after 5 minutes, then opens a single connection on return", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    await setTabHidden(page, true);
    await page.clock.runFor(5 * MINUTE - 1);
    await room.handled();
    expect(room.closedByPage).toBe(0);
    await page.clock.runFor(1);
    await expect.poll(() => room.closedByPage).toBe(1);

    await page.clock.runFor(10 * MINUTE);
    await room.endLate(1);
    await page.clock.runFor(10 * MINUTE);
    expect(await countAttempts(page, "socket")).toBe(1);

    await setTabHidden(page, false);
    expect(await countAttempts(page, "socket")).toBe(2);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.joins).toEqual([room.joins[0], room.joins[0]]);
    await page.clock.runFor(5 * MINUTE);
    expect(room.connections).toBe(2);
    expect(await bannersSeen(page)).not.toContain(RECONNECTING); // nothing was lost
  });

  test("stops the retries after 5 minutes", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    room.door = "refused";
    await setTabHidden(page, true);
    await room.cutConnection();
    for (const delay of [2000, 4000, 8000, 15000]) await expectRetryAfter(page, "socket", delay);
    for (let i = 0; i < 4; i++) await expectRetryAfter(page, "socket", MINUTE);
    await expect.poll(() => room.connections).toBe(9);
    await page.clock.runFor(20 * MINUTE);
    expect(await countAttempts(page, "socket")).toBe(9);
    room.door = "open";
    await setTabHidden(page, false);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.connections).toBe(10);
  });

  test("a return before 5 minutes changes nothing, and the count starts again", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    for (let i = 0; i < 2; i++) {
      await setTabHidden(page, true);
      await page.clock.runFor(4 * MINUTE);
      await setTabHidden(page, false);
      await page.clock.runFor(MINUTE);
    }
    await room.handled();
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.closedByPage).toBe(0);
    expect(room.connections).toBe(1);
    expect(room.joins).toHaveLength(1);
  });

  test("a return before 5 minutes starts the pending retry at once, and only once", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    await setTabHidden(page, true);
    await room.cutConnection();
    await expect(status(page)).toHaveText(RECONNECTING);
    await page.clock.runFor(1000);
    expect(await countAttempts(page, "socket")).toBe(1);
    await setTabHidden(page, false);
    expect(await countAttempts(page, "socket")).toBe(2);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    await page.clock.runFor(MINUTE);
    expect(room.connections).toBe(2);
    expect(room.joins).toHaveLength(2);
  });

  test("a visitor finds the form again", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await setTabHidden(page, true);
    await page.clock.runFor(6 * MINUTE);
    await expect.poll(() => room.closedByPage).toBe(1);
    await setTabHidden(page, false);
    await expect(page.getByText("JOIN THE GAME")).toBeVisible();
    expect(room.connections).toBe(2);
    expect(room.received).toEqual([SYNC, SYNC]);
    expect(await bannersSeen(page)).not.toContain(SOLO);
  });
});

test("the header says REPLAY during the play, never that it is live", async ({ page }) => {
  const { jumpToBreak } = await openSynced(page, START);
  const word = page.getByText("REPLAY", { exact: true });
  await expect(word).toHaveCSS("color", "rgb(241, 239, 233)");
  await expect(word.locator("xpath=preceding-sibling::span")).toHaveCSS("background-color", "rgb(241, 239, 233)");
  await expect(word.locator("xpath=preceding-sibling::span")).toHaveCSS("animation-name", "rallyPulse");
  await jumpToBreak(1);
  await expect(word).toHaveCount(0);
  await expect(page.getByText("BREAK", { exact: true })).toHaveCSS("color", "rgb(130, 140, 156)");
});
