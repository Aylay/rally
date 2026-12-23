import { expect, test } from "@playwright/test";
import {
  ANCHOR_FAILURES, bannersSeen, checkConsoleAfterEachTest, countAttempts, expectPoints, expectRetryAfter, expectStandings,
  openPage, option, pick, runUntilShown, setTabHidden, status, waitForRetryArmed,
} from "./app";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const LOCAL_REPLAY = "Playing a local replay. Not synced with other visitors.";

for (const failure of ANCHOR_FAILURES) {
  test(`anchor: a failure (${failure}) leads to the local replay and to a new request after 2 seconds`, async ({ page }) => {
    const room = await openPage(page, START, { anchor: [failure, "ok"] });
    await expect(status(page)).toHaveText(LOCAL_REPLAY);
    await expect(page.getByPlaceholder("your name")).toHaveCount(0);
    expect(room.connections).toBe(0);

    await expectRetryAfter(page, "fetch", 2000);
    await expect(page.getByText("LOOP #1 · SERVER-SYNCED")).toBeVisible();
    await expect(page.getByText("JOIN THE GAME")).toBeVisible();
    expect(await countAttempts(page, "fetch")).toBe(2);
    expect(room.connections).toBe(1);
  });
}

test("anchor: a request without an answer is given up after 5 seconds", async ({ page }) => {
  const aborted: string[] = [];
  page.on("requestfailed", (request) => aborted.push(`${request.url()} ${request.failure()?.errorText}`));
  const room = await openPage(page, START, { anchor: ["silent", "ok"] });
  await expect.poll(() => countAttempts(page, "fetch")).toBe(1);
  await expect(page.getByText("CONNECTING…")).toBeVisible();

  await page.clock.runFor(4999);
  await expect(page.getByText("CONNECTING…")).toBeVisible();
  await expect(status(page)).toHaveText("");
  expect(aborted.filter((line) => line.includes("anchor.test"))).toEqual([]);

  await page.clock.runFor(1);
  await expect(status(page)).toHaveText(LOCAL_REPLAY);
  await expect.poll(() => aborted.filter((line) => line.includes("anchor.test")))
    .toEqual(["https://anchor.test/state net::ERR_ABORTED"]);

  await expectRetryAfter(page, "fetch", 2000);
  await expect(page.getByText("SERVER-SYNCED")).toBeVisible();
  expect(await countAttempts(page, "fetch")).toBe(2);
  expect(room.connections).toBe(1);
});

test("anchor: retries after 2, 5 and 10 seconds, then every minute, without any WebSocket", async ({ page }) => {
  const room = await openPage(page, START, { anchor: ["network"] });
  for (const delay of [2000, 5000, 10000, 60000, 60000]) await expectRetryAfter(page, "fetch", delay);
  expect(await countAttempts(page, "fetch")).toBe(6);
  expect(await countAttempts(page, "socket")).toBe(0);
  expect(room.connections).toBe(0);
  await expect(page.getByText("SERVER-SYNCED")).toHaveCount(0);
});

test("anchor: success on the third request clears the choice, then nothing is requested again", async ({ page }) => {
  const room = await openPage(page, START, { anchor: ["network", "network", "ok"] });
  await expectRetryAfter(page, "fetch", 2000);
  await runUntilShown(page, "Who leads at the end of Q1?");
  await pick(page, "Australia");
  await runUntilShown(page, "LOOP #1 · SERVER-SYNCED");
  await expect(option(page, "Australia")).toBeEnabled();
  await expect(option(page, "Australia")).not.toContainText("✓");
  expect(room.connections).toBe(1);

  await page.clock.runFor(180_000);
  expect(await countAttempts(page, "fetch")).toBe(3);
  expect(room.connections).toBe(1);
});

test("anchor: the points of the local replay are cleared, and the same loop counts again", async ({ page }) => {
  await openPage(page, START, { anchor: ["network", "network", "network", "network", "ok"] });
  await expectRetryAfter(page, "fetch", 2000);
  await runUntilShown(page, "Who leads at the end of Q1?");
  await pick(page, "Australia");
  await runUntilShown(page, "Nailed it · +10 pts");
  await expectPoints(page, 10);
  await runUntilShown(page, "LOOP #1 · SERVER-SYNCED");
  await expectPoints(page, 0);
  await expect(option(page, "Australia")).not.toContainText("✓");
  await pick(page, "Australia");
  await runUntilShown(page, "Nailed it · +10 pts");
  await expectPoints(page, 10);
});

test("anchor: the retry of 60 seconds waits for a hidden tab to come back", async ({ page }) => {
  const room = await openPage(page, START, { anchor: ["network", "network", "network", "network", "ok"] });
  await expectRetryAfter(page, "fetch", 2000);
  await setTabHidden(page, true); // the quick retries do not depend on the tab
  await expectRetryAfter(page, "fetch", 5000);
  await expectRetryAfter(page, "fetch", 10000);
  await waitForRetryArmed(page, 60000);

  await page.clock.runFor(200_000);
  expect(await countAttempts(page, "fetch")).toBe(4);
  await setTabHidden(page, false);
  expect(await countAttempts(page, "fetch")).toBe(5);
  await expect(page.getByText("SERVER-SYNCED")).toBeVisible();
  expect(await countAttempts(page, "fetch")).toBe(5);
  expect(room.connections).toBe(1);
});

test("anchor: coming back before the 60 seconds does not request it early", async ({ page }) => {
  await openPage(page, START, { anchor: ["network"] });
  for (const delay of [2000, 5000, 10000]) await expectRetryAfter(page, "fetch", delay);
  await setTabHidden(page, true);
  await setTabHidden(page, false);
  await expectRetryAfter(page, "fetch", 60000);
  expect(await countAttempts(page, "fetch")).toBe(5);
});

test("a visitor waits for the first answer with a disabled form", async ({ page }) => {
  await openPage(page, START, { anchor: ["silent"] });
  await expect(page.getByText("CONNECTING…")).toBeVisible();
  await expect(page.getByPlaceholder("your name")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Join" })).toBeDisabled();
  await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Rebel 0", "1 You 0"]);
  expect(await bannersSeen(page)).not.toContain(LOCAL_REPLAY);
});
