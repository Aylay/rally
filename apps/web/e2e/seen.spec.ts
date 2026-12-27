// The message that tells the server that the prediction of the sponsor has been seen: when, how many times, and who asks for the leaderboard after it.
import { mock } from "node:test";
import { PREDICTIONS } from "@rally/engine";
import { expect, test, type Page } from "@playwright/test";
import { createSeen } from "../app/seen";
import {
  MAX_RANDOM, checkConsoleAfterEachTest, expectCanJoin, expectJoined, expectRetryAfter, joinAsLee, msBetween, nameField, notice, openLocal, openPage, openSynced,
  panel, setTabHidden, sharedLoop, untilArmed, type Room,
} from "./app";
import { LEE } from "./panelStates";

checkConsoleAfterEachTest();

// pred_h1_topscorer: opens at 17, locks at 24, resolves at 31. A sequence lasts 1,500 ms, and a jump goes to its middle.
const at = (sequence: number, loop = 1) => ({ loop, sequence });
const seen = (cycleIndex = 1) => ({ action: "seen", cycleIndex });
const VIEW_MS = 1_000;
const SENT_MS = VIEW_MS + 1; // with the shortest delay: a timer of 0 ms takes 1 ms

type App = Awaited<ReturnType<typeof openSynced>>;

async function expectSeen(room: Room, messages: object[]) {
  await room.handled();
  expect(room.seens).toEqual(messages);
}

/** Jumps, and waits until the second on screen has started. */
const jumpAndWatch = (page: Page, { jumpTo }: App, sequence: number, loop = 1) =>
  untilArmed(page, VIEW_MS, () => jumpTo(at(sequence, loop)));

/** The page has been told whether the content of the panel is on screen: this observer comes after its own. */
const untilOnScreen = (page: Page, isOnScreen: boolean) => panel(page).locator("> :nth-child(2)").evaluate((zone, expected) =>
  new Promise<void>((resolve) => {
    const observer = new IntersectionObserver((entries) => {
      if (entries.at(-1)!.intersectionRatio >= .5 !== expected) return;
      observer.disconnect();
      resolve();
    }, { threshold: .5 });
    observer.observe(zone);
  }), isOnScreen);

/** Scrolls until this share of the content of the panel is left at the top of the window. */
const leaveOnScreen = (page: Page, share: number) => panel(page).locator("> :nth-child(2)").evaluate((zone, left) => {
  const { bottom, height } = zone.getBoundingClientRect();
  scrollTo(0, scrollY + bottom - height * left);
}, share);

// ---------- When ----------

for (const [title, random, delay] of [["the shortest", 0, 1], ["the longest", MAX_RANDOM, 1500]] as const) {
  test(`one second on screen, then ${title} delay, and only once`, async ({ page }) => {
    const app = await openSynced(page, at(16), { random });
    await jumpAndWatch(page, app, 17);
    await app.run(VIEW_MS + delay - 1);
    await expectSeen(app.room, []);
    await app.run(1);
    await expectSeen(app.room, [seen()]);
    await app.run(25_000); // past the result
    await expectSeen(app.room, [seen()]);
  });
}

test("nothing before the opening, and nothing when the page loads", async ({ page }) => {
  const { room, run } = await openSynced(page, at(13));
  await expectSeen(room, []);
  await run(5_000); // still at 16
  await expect(page.locator('[data-now="16"]')).toBeVisible();
  await expectSeen(room, []);
});

test("the result is still in time", async ({ page }) => {
  const app = await openSynced(page, at(16), { random: .5 });
  await jumpAndWatch(page, app, 30);
  await app.run(1_749);
  await expect(page.locator('[data-now="31"]')).toBeVisible();
  await expectSeen(app.room, []);
  await app.run(1);
  await expectSeen(app.room, [seen()]);
});

test("nothing if the window closes during the delay, then once in the next loop", async ({ page }) => {
  const app = await openSynced(page, at(16), { random: MAX_RANDOM });
  await untilArmed(page, VIEW_MS, () => app.jumpToTime(msBetween(1, 32) - 2_250));
  await app.run(2_400); // the last 100 ms of the delay are left
  await expect(page.locator('[data-now="32"]')).toBeVisible();
  await app.run(3_600);
  await expectSeen(app.room, []);
  await jumpAndWatch(page, app, 17, 2);
  await app.run(2_500);
  await expectSeen(app.room, [seen(2)]);
  await app.run(5_000);
  await expectSeen(app.room, [seen(2)]);
});

test("once in each loop", async ({ page }) => {
  const app = await openSynced(page, at(16));
  for (const loop of [1, 2]) {
    await jumpAndWatch(page, app, 17, loop);
    await app.run(SENT_MS);
  }
  await expectSeen(app.room, [seen(1), seen(2)]);
});

// ---------- On screen ----------

test("less than half of the panel on screen is not enough", async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 600 });
  const app = await openSynced(page, at(16));
  await leaveOnScreen(page, .45);
  await untilOnScreen(page, false);
  await app.jumpTo(at(18));
  await app.run(3_000);
  await expectSeen(app.room, []);
  await untilArmed(page, VIEW_MS, () => leaveOnScreen(page, .55));
  await app.run(SENT_MS);
  await expectSeen(app.room, [seen()]);
});

test("next to a long leaderboard, what counts is the content of the panel, not its empty column", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const app = await openSynced(page, at(16));
  app.room.others = Array.from({ length: 40 }, (_, i) => `Player ${i}`);
  await app.room.handled();
  expect((await panel(page).boundingBox())!.height).toBeGreaterThan(1_500);
  await jumpAndWatch(page, app, 17);
  await app.run(SENT_MS);
  await expectSeen(app.room, [seen()]);
});

test("a hidden tab does not count, its return does", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await setTabHidden(page, true);
  await app.jumpTo(at(18));
  await app.run(3_000);
  await expectSeen(app.room, []);
  await untilArmed(page, VIEW_MS, () => setTabHidden(page, false));
  await app.run(SENT_MS);
  await expectSeen(app.room, [seen()]);
});

test("less than one second on screen is not enough", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await app.jumpTo(at(17));
  await app.room.handled();
  await app.run(900);
  await setTabHidden(page, true);
  await app.run(3_000);
  await expectSeen(app.room, []);
});

test("an interruption starts the second again", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await jumpAndWatch(page, app, 17);
  await app.run(VIEW_MS - 1);
  await setTabHidden(page, true);
  await app.run(500);
  await untilArmed(page, VIEW_MS, () => setTabHidden(page, false));
  await app.run(SENT_MS - 1);
  await expectSeen(app.room, []);
  await app.run(1);
  await expectSeen(app.room, [seen()]);
});

test("on a phone, the panel that steps aside for the nickname does not count", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const app = await openSynced(page, at(16));
  await nameField(page).focus();
  await untilOnScreen(page, false);
  await app.jumpTo(at(18));
  await app.run(3_000);
  await expectSeen(app.room, []);
  await untilArmed(page, VIEW_MS, () => nameField(page).blur());
  await app.run(SENT_MS);
  await expectSeen(app.room, [seen()]);
});

// ---------- Who, and how many times ----------

test("a visitor who then takes a nickname: a second time, with it", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await jumpAndWatch(page, app, 17);
  await app.run(SENT_MS);
  await expectSeen(app.room, [seen()]);
  await untilArmed(page, VIEW_MS, () => joinAsLee(page));
  await app.run(SENT_MS);
  await expectSeen(app.room, [seen(), seen()]);
  expect(app.room.received.map(({ action }) => action)).toEqual(["sync", "seen", "join", "seen"]);
  await app.run(5_000);
  await expectSeen(app.room, [seen(), seen()]);
});

test("a nickname taken after the window: no second time", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await jumpAndWatch(page, app, 17);
  await app.run(SENT_MS);
  await app.jumpTo(at(33));
  await joinAsLee(page);
  await app.run(3_000);
  await expectSeen(app.room, [seen()]);
});

test("while the server has not answered the nickname, the view waits, and leaves once", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await jumpAndWatch(page, app, 17);
  app.room.joinAnswer = "silent";
  await nameField(page).fill("Lee");
  await untilOnScreen(page, true);
  await page.getByRole("button", { name: "Join the game" }).click();
  await expect.poll(() => app.room.joins.length).toBe(1);
  await app.run(3_000);
  await expectSeen(app.room, []);
  app.room.sendJoined("Lee");
  await expectJoined(page);
  await expect.poll(() => app.room.seens).toEqual([seen()]);
  await app.run(3_000);
  await expectSeen(app.room, [seen()]);
});

for (const [who, storage] of [["a known player", LEE], ["a visitor", undefined]] as const) {
  test(`${who}: once, even after a cut and the return`, async ({ page }) => {
    const room = await openPage(page, at(17), { storage });
    await expect(sharedLoop(page, 1)).toBeVisible();
    await (storage ? expectJoined(page) : expectCanJoin(page));
    await room.handled();
    await page.clock.runFor(SENT_MS);
    await expectSeen(room, [seen()]);
    await room.cutConnection();
    await expectRetryAfter(page, "socket", 2_000);
    await (storage ? expectJoined(page) : expectCanJoin(page));
    await room.handled();
    await page.clock.runFor(4_000);
    await expectSeen(room, [seen()]);
    expect(room.connections).toBe(2);
  });
}

test("a cut before the message: the second starts again on the next connection", async ({ page }) => {
  const app = await openSynced(page, at(16), { random: MAX_RANDOM });
  await jumpAndWatch(page, app, 17);
  await app.run(2_000);
  await app.room.cutConnection();
  await expectRetryAfter(page, "socket", 2_000);
  await expectCanJoin(page);
  await app.room.handled();
  await app.run(2_499);
  await expectSeen(app.room, []);
  await app.run(1);
  await expectSeen(app.room, [seen()]);
});

test("solo: nothing", async ({ page }) => {
  const room = await openPage(page, at(17), { door: "refused" });
  await expect(notice(page)).toContainText("Shared play is unavailable.");
  await page.clock.runFor(4_000);
  expect(room.received).toEqual([]);
});

test("the local replay: nothing", async ({ page }) => {
  const replay = await openLocal(page); // a connection would be a problem
  await replay.playTo(32);
  await expect(notice(page)).toHaveText("Playing a local replay. Not synced with other visitors.");
});

test("without a campaign: nothing", () => {
  const presented = PREDICTIONS.find((p) => p.id === "pred_h1_topscorer")!;
  const sent: object[] = [];
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    for (const shown of [null, presented]) {
      const seen = createSeen();
      seen.attach({ send: (message) => { sent.push(message); return true; } });
      seen.setMoment({ round: "shared:1", cycle: 1, seq: 18 }, shown);
      seen.show(true);
      seen.opened();
      mock.timers.tick(1_000);
      mock.timers.tick(1_500);
      expect(sent).toHaveLength(shown ? 1 : 0); // the same, with a campaign, does send
    }
  } finally {
    mock.timers.reset();
  }
});

// ---------- The leaderboard, at the result ----------

const expectSyncs = async ({ room }: App, count: number) => {
  await room.handled();
  expect(room.syncs).toBe(count);
};

test("nobody has answered: a player who has seen it asks for the leaderboard at the result, once", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await joinAsLee(page);
  await jumpAndWatch(page, app, 17);
  await app.run(SENT_MS);
  await expectSeen(app.room, [seen()]);
  await app.jumpTo(at(24));
  await app.run(2_000);
  await expectSyncs(app, 1); // nothing when picks close
  await untilArmed(page, 400, () => app.jumpTo(at(31)));
  await app.run(399);
  await expectSyncs(app, 1);
  await app.run(1);
  await expectSyncs(app, 2);
  for (const sequence of [60, 72]) {
    await app.jumpTo(at(sequence));
    await app.run(2_000);
  }
  await expectSyncs(app, 2); // nor for the other predictions
  await app.jumpTo(at(31, 2)); // not seen in this loop
  await app.run(2_000);
  await expectSyncs(app, 2);
});

test("nobody has answered: a visitor asks for nothing", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await jumpAndWatch(page, app, 17);
  await app.run(SENT_MS);
  await expectSeen(app.room, [seen()]);
  await app.jumpTo(at(31));
  await app.run(2_000);
  await expectSyncs(app, 1);
});

test("nobody has answered: neither does a player who has not seen it with their nickname", async ({ page }) => {
  const app = await openSynced(page, at(16));
  await jumpAndWatch(page, app, 17);
  await app.run(SENT_MS);
  await setTabHidden(page, true); // seen as a visitor, not as Lee
  await joinAsLee(page);
  await app.jumpTo(at(31));
  await app.run(2_000);
  await expectSeen(app.room, [seen()]);
  await expectSyncs(app, 1);
});
