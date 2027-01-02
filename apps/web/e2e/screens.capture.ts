// Screenshots for review, written to tmp/captures/ at the root of the repository. Never committed.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  loadingMain, expectRejoining, checkConsoleAfterEachTest, expectConnecting, expectFontsLoaded, expectPicks, expectRetryAfter, joinAsLee, nameField,
  nameStatus, notice, openLocal, openPage, openSynced, pick, pickStatus, score, scoresStatus, sharedLoop, standings, submitName,
  untilArmed,
} from "./app";
import { BOARD_STATES } from "./boardStates";
import { CAMPAIGN_STATES } from "./campaignStates";
import { FEED_STATES } from "./feedStates";
import { FOOTBALL_STATES, openFootballPage } from "./footballStates";
import { HALF_TIME_STATES } from "./halfTimeStates";
import { LOG_STATES } from "./logStates";
import { HOME_STATES, openFootball } from "./liveStates";
import { MATCH_STATES } from "./matchStates";
import { ROOM_STATES } from "./roomStates";
import { LONG_NAME_STATES } from "./noticeStates";
import { PANEL_STATES, openResult } from "./panelStates";
import { SPONSOR_STATES } from "./sponsorStates";

checkConsoleAfterEachTest();

const OUTPUT = path.resolve(__dirname, "../../../tmp/captures");
const SIZES = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];

/** Lee has the first answer right, and the match goes on: a rank and 10 points. */
async function openRanked(page: Page, at: { loop: number; sequence: number }) {
  const { jumpTo } = await openResult(page, "Australia", "Australia. You got it: +10 pts.");
  await jumpTo(at);
  await expect(page.getByRole("banner").getByText(/^Rank \d$/)).toBeVisible();
}

/** Lee has answered everything: right, wrong, then France, whose result is still to come. */
async function openAllPicked(page: Page) {
  const app = await openResult(page, "Australia", "Australia. You got it: +10 pts.");
  await app.jumpTo({ loop: 1, sequence: 18 });
  await pick(page, "Fournier");
  await app.jumpTo({ loop: 1, sequence: 55 });
  await pick(page, "France");
  await app.jumpTo({ loop: 1, sequence: 62 });
  return app;
}

const EARLY = { loop: 1, sequence: 2 };
const SAVED = JSON.stringify({ name: "Lee", token: "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11" });

/** A name refused, by the page or by the server, with the reason. */
async function refuseName(page: Page, name: string, message: string) {
  await openSynced(page, EARLY);
  await submitName(page, name);
  await expect(nameStatus(page)).toHaveText(message);
}

/** The first question resolves, and the server does not answer the request for the scores. */
async function openSilentSync(page: Page, message: string, silence: number) {
  const { room, jumpTo, run } = await openSynced(page, { loop: 1, sequence: 5 });
  await joinAsLee(page);
  await pick(page, "Australia");
  await expect(pickStatus(page)).toHaveText("Pick saved. You can change it until picks close.");
  room.syncAnswer = "silent";
  await untilArmed(page, 400, () => jumpTo({ loop: 1, sequence: 16 }));
  await run(400 + silence);
  await expect(scoresStatus(page)).toHaveText(message);
}

const STATES: Record<string, (page: Page) => Promise<unknown>> = {
  ...PANEL_STATES,
  ...SPONSOR_STATES,
  ...HALF_TIME_STATES,
  ...FEED_STATES,
  "loading": async (page) => {
    await openPage(page, EARLY, { anchor: ["silent"] });
    await expect(loadingMain(page)).toBeVisible();
  },
  "last-basket-france": (page) => openSynced(page, { loop: 1, sequence: 57 }),
  "last-basket-australia": (page) => openSynced(page, { loop: 1, sequence: 51 }),
  "local-waiting": async (page) => {
    await openLocal(page);
    await expect(page.getByText("Waiting for the first basket.")).toBeVisible();
  },
  "local-replay": async (page) => {
    await openLocal(page);
    await expect(notice(page)).toHaveText("Playing a local replay. Not synced with other visitors.");
  },
  "connecting": async (page) => {
    await openPage(page, EARLY, { door: "stuck" });
    await expect(sharedLoop(page, 1)).toBeVisible();
    await expectConnecting(page);
  },
  "rejoining": async (page) => {
    await openPage(page, EARLY, { door: "stuck", storage: SAVED });
    await expect(sharedLoop(page, 1)).toBeVisible();
    await expectRejoining(page);
  },
  "reconnecting": async (page) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    await pick(page, "Australia");
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
  },
  "solo-offline": async (page) => {
    await openPage(page, EARLY, { door: "refused" });
    await expect(notice(page)).toHaveText("Shared play is unavailable. You're playing solo against the CPUs.");
  },
  "reconnecting-after-reload": async (page) => {
    await openPage(page, { loop: 1, sequence: 20 }, { door: "refused", storage: SAVED });
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
  },
  "solo-after-reload": async (page) => {
    await openPage(page, { loop: 1, sequence: 20 }, { door: "refused", storage: SAVED });
    for (const delay of [2000, 4000, 8000, 15000]) await expectRetryAfter(page, "socket", delay);
    await expect(notice(page)).toHaveText("Shared play is unavailable. You're playing solo against the CPUs.");
  },
  "name-taken-on-return": async (page) => {
    const room = await openPage(page, { loop: 1, sequence: 5 }, { door: "stuck", storage: SAVED });
    room.joinAnswer = { type: "name_taken", name: "Lee" };
    room.unblock("open");
    await expect(nameStatus(page)).toHaveText("That name is taken. Try another.");
  },
  "name-length": (page) => refuseName(page, "a", "Use 2 to 20 characters."),
  "name-charset": (page) => refuseName(page, "a--b", "Use letters and numbers, with single spaces or hyphens between them."),
  "name-reserved": (page) => refuseName(page, "Chalk", "That name is reserved. Try another."),
  "replaced": async (page) => {
    const { room } = await openSynced(page, EARLY);
    await joinAsLee(page);
    room.replace();
    await expect(notice(page)).toHaveText("You're now playing in another tab.");
  },
  "join": (page) => openSynced(page, { loop: 1, sequence: 2 }),
  "name-taken": (page) => refuseName(page, "Zed", "That name is taken. Try another."),
  // On a phone, the prediction steps aside.
  "name-typing": async (page) => {
    await openSynced(page, { loop: 1, sequence: 5 });
    await nameField(page).pressSequentially("Le");
  },
  "scores-updating": (page) => openSilentSync(page, "Updating points…", 400),
  "scores-stale": (page) => openSilentSync(page, "Points may be out of date.", 12_000),
  "others-picked": async (page) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    room.sendPicked("Zed", "pred_q1_leader");
    await expectPicks(page, { Lee: "", Zed: "Picked", Chalk: "", Flip: "", Rebel: "" });
    await page.evaluate(() => scrollTo(0, 300)); // on a phone, the card hides the last rows
  },
  "others-revealed": async (page) => {
    const { room, jumpTo } = await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    await jumpTo({ loop: 1, sequence: 12 });
    room.send(standings({ loop: 1, sequence: 12 }, ["1 Chalk 0", "1 Flip 0", "1 Rebel 0", "1 Zed 0"],
      { picks: { Zed: { pred_q1_leader: "team_aus" } } }));
    await expectPicks(page, { Lee: "", Zed: "Australia", Chalk: "France", Flip: "France", Rebel: "Australia" });
    await page.evaluate(() => scrollTo(0, 300)); // on a phone, the card hides the last rows
  },
  "nickname-filled": async (page) => {
    await page.addInitScript(() => localStorage.setItem("rally.nickname", "Lee"));
    await openSynced(page, EARLY);
    await expect(nameField(page)).toHaveValue("Lee");
    await nameField(page).scrollIntoViewIfNeeded();
  },
  "visitor": (page) => openSynced(page, { loop: 1, sequence: 6 }),
  "level": async (page) => {
    await openRanked(page, { loop: 1, sequence: 55 });
    await expect(score(page).getByText("Scores level")).toBeVisible();
  },
  "fourth-quarter": (page) => openRanked(page, { loop: 1, sequence: 56 }),
  "plays": async (page) => {
    await openRanked(page, { loop: 1, sequence: 56 });
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight)); // on a phone, they are below
  },
  "rejoining-late": async (page) => {
    await openPage(page, { loop: 1, sequence: 36 }, { door: "stuck", storage: SAVED });
    await expect(sharedLoop(page, 1)).toBeVisible();
    await expectRejoining(page);
  },
  "first-sequence": async (page) => {
    await openSynced(page, { loop: 1, sequence: 1 });
    await joinAsLee(page);
  },
  "second-quarter": (page) => openRanked(page, { loop: 1, sequence: 18 }),
  "widest-lead": (page) => openRanked(page, { loop: 1, sequence: 38 }),
  "last-sequence": (page) => openRanked(page, { loop: 1, sequence: 73 }),
  "bronze-locked": async (page) => {
    await openAllPicked(page);
    await expect(pickStatus(page)).toHaveText("Your pick: France. Waiting for the result.");
  },
};

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`900 px, ${colorScheme}`, () => {
    test.use({ viewport: { width: 900, height: 844 }, colorScheme });
    test("campaign-widest", async ({ page }) => {
      await CAMPAIGN_STATES["campaign-widest"](page);
      await expectFontsLoaded(page);
      await page.screenshot({ path: path.join(OUTPUT, `campaign-widest-900-${colorScheme}.png`), animations: "disabled", fullPage: true });
    });
    for (const [state, open] of Object.entries(LONG_NAME_STATES)) {
      test(`long name, ${state}`, async ({ page }) => {
        await open(page);
        await expectFontsLoaded(page);
        await page.evaluate(() => scrollTo(0, 0));
        await page.screenshot({ path: path.join(OUTPUT, `long-name-${state}-900-${colorScheme}.png`), animations: "disabled" });
      });
    }
  });
}

// Each button under the mouse.
for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`1440 px, ${colorScheme}`, () => {
    test.use({ viewport: { width: 1440, height: 900 }, colorScheme });
    for (const [name, open] of Object.entries({
      "home": (page: Page) => openFootball(page, "live"), "football": (page: Page) => openFootballPage(page, "next"),
    })) {
      for (const index of [0, 1]) {
        test(`hovered button ${index + 1}, ${name}`, async ({ page }) => {
          await open(page);
          await expectFontsLoaded(page);
          await page.locator("[data-button]").nth(index).hover();
          await page.screenshot({ path: path.join(OUTPUT, `hover-${name}-${index + 1}-1440-${colorScheme}.png`), animations: "disabled" });
        });
      }
    }
  });
}

test.describe("360 px, light", () => {
  test.use({ viewport: { width: 360, height: 844 }, colorScheme: "light" });
  test("sponsor-presented", async ({ page }) => {
    await SPONSOR_STATES["sponsor-presented"](page);
    await expectFontsLoaded(page);
    await page.screenshot({ path: path.join(OUTPUT, "sponsor-presented-360-light.png"), animations: "disabled" });
  });
});

for (const viewport of SIZES) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const [state, open] of Object.entries(STATES)) {
        test(state, async ({ page }) => {
          await open(page);
          await expectFontsLoaded(page);
          // No text goes past the edge of its element, nor of the screen.
          expect(await page.locator("[role=status]").evaluateAll((texts) =>
            texts.filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth).length)).toBe(0);
          await page.screenshot({ path: path.join(OUTPUT, `${state}-${viewport.width}-${colorScheme}.png`), animations: "disabled" });
        });
      }
      // The home page, without scrolling.
      for (const [state, open] of Object.entries(HOME_STATES)) {
        test(state, async ({ page }) => {
          await open(page);
          await expectFontsLoaded(page);
          await page.screenshot({ path: path.join(OUTPUT, `${state}-${viewport.width}-${colorScheme}.png`), animations: "disabled" });
        });
      }
      // The whole page of football, and the one of a match.
      for (const [state, open] of Object.entries({ ...FOOTBALL_STATES, ...MATCH_STATES, ...ROOM_STATES })) {
        test(state, async ({ page }) => {
          await open(page);
          await expectFontsLoaded(page);
          // On a screen as high as the page, the prediction of a phone is under everything else, where nothing is hidden by it.
          if (state in ROOM_STATES && viewport.width < 900) await page.setViewportSize({ width: viewport.width, height: await page.evaluate(() => document.documentElement.scrollHeight) });
          await page.screenshot({ path: path.join(OUTPUT, `${state}-${viewport.width}-${colorScheme}.png`), animations: "disabled", fullPage: true });
        });
      }
      // The whole page of the campaign: nothing is fixed there.
      for (const [state, open] of Object.entries(CAMPAIGN_STATES)) {
        test(state, async ({ page }) => {
          await open(page);
          await expectFontsLoaded(page);
          await page.screenshot({ path: path.join(OUTPUT, `${state}-${viewport.width}-${colorScheme}.png`), animations: "disabled", fullPage: true });
        });
      }
      test("footer", async ({ page }) => {
        await openSynced(page, { loop: 1, sequence: 18 });
        await expectFontsLoaded(page);
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        await page.screenshot({ path: path.join(OUTPUT, `footer-${viewport.width}-${colorScheme}.png`), animations: "disabled" });
      });
      // The whole page too, for the log, which is at the bottom.
      for (const [state, open] of Object.entries(LOG_STATES)) {
        test(state, async ({ page }) => {
          await open(page);
          await expectFontsLoaded(page);
          await page.evaluate(() => scrollTo(0, 0));
          if (viewport.width < 900) await page.addStyleTag({ content: ".prediction { visibility: hidden; }" });
          await page.screenshot({ path: path.join(OUTPUT, `${state}-${viewport.width}-${colorScheme}.png`), animations: "disabled", fullPage: true });
        });
      }
      // The whole page. On a phone, without the prediction: it is fixed, and would hide some rows.
      for (const [state, open] of Object.entries(BOARD_STATES)) {
        test(`leaderboard, ${state}`, async ({ page }) => {
          await open(page);
          await expectFontsLoaded(page);
          if (viewport.width < 900) await page.addStyleTag({ content: ".prediction { visibility: hidden; }" });
          await page.screenshot({ path: path.join(OUTPUT, `board-${state}-${viewport.width}-${colorScheme}.png`), animations: "disabled", fullPage: true });
        });
      }
    });
  }
}
