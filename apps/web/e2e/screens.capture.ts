// Screenshots for review, written to tmp/captures/ at the root of the repository. Never committed.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectConnecting, expectFontsLoaded, expectPicks, joinAsLee, nameField, nameStatus, notice,
  openLocal, openPage, openSynced, option, pick, pickStatus, score, scoresStatus, sharedLoop, standings, submitName, untilArmed,
} from "./app";

checkConsoleAfterEachTest();

const OUTPUT = path.resolve(__dirname, "../../../tmp/captures");
const SIZES = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];

/** Lee joins, picks (or not), and the first prediction resolves. */
async function openResult(page: Page, choice: string | null, message: string) {
  const app = await openSynced(page, { loop: 1, sequence: 5 });
  await joinAsLee(page);
  if (choice) await pick(page, choice);
  await app.jumpTo({ loop: 1, sequence: 16 });
  await expect(pickStatus(page)).toHaveText(message);
  return app;
}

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

/** Lee has France saved, or nothing, then clicks on Australia: the server refuses. */
async function refusePick(page: Page, reason: string, kept: string | null, message: string) {
  const { room } = await openSynced(page, { loop: 1, sequence: 5 });
  await joinAsLee(page);
  if (kept) await pick(page, "France");
  room.pickAnswer = "silent";
  await option(page, "Australia").click();
  await expect.poll(() => room.picks.length).toBe(kept ? 2 : 1);
  room.refuse(reason, kept);
  await expect(pickStatus(page)).toHaveText(message);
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
    await expect(notice(page)).toHaveText("Getting your spot back…");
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
  "name-length": (page) => refuseName(page, "a", "Use 2 to 20 characters."),
  "name-charset": (page) => refuseName(page, "a--b", "Use letters and numbers, with single spaces or hyphens between them."),
  "name-reserved": (page) => refuseName(page, "Chalk", "That name is reserved. Try another."),
  "replaced": async (page) => {
    const { room } = await openSynced(page, EARLY);
    await joinAsLee(page);
    room.replace();
    await expect(notice(page)).toHaveText("You're now playing in another tab.");
  },
  "solo-pick": async (page) => {
    await openSynced(page, { loop: 1, sequence: 5 });
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText("Playing solo. Join to get on the shared board.");
  },
  "join": (page) => openSynced(page, { loop: 1, sequence: 2 }),
  "name-taken": (page) => refuseName(page, "Zed", "That name is taken. Try another."),
  // On a phone, the prediction steps aside.
  "name-typing": async (page) => {
    await openSynced(page, { loop: 1, sequence: 5 });
    await nameField(page).pressSequentially("Le");
  },
  "pick-saved": async (page) => {
    await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText("Pick saved. You can change it until picks close.");
  },
  "pick-sending": async (page) => {
    const { room, run } = await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "Australia");
    await run(400);
    await expect(pickStatus(page)).toHaveText("Saving your pick…");
  },
  "pick-unconfirmed": async (page) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText("Not saved yet. We'll retry if picks are still open.");
  },
  "pick-late": (page) => refusePick(page, "locked", null, "Too late. Picks were already closed."),
  "pick-late-kept": (page) => refusePick(page, "locked", "team_fra", "Too late to change. Your earlier pick stands."),
  "pick-limit": (page) => refusePick(page, "rate_limited", "team_fra", "Too many changes. Your last saved pick stands."),
  "pick-failed": (page) => refusePick(page, "not_open", null, "That pick didn't go through. Try again."),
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
  "pick-locked": async (page) => {
    const { jumpTo } = await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    await pick(page, "Australia");
    await jumpTo({ loop: 1, sequence: 12 });
    await expect(pickStatus(page)).toHaveText("Your pick: Australia. Waiting for the result.");
  },
  "result-correct": (page) => openResult(page, "Australia", "Australia. You got it: +10 pts."),
  "result-missed": (page) => openResult(page, "France", "Australia. You picked France."),
  "result-no-pick": (page) => openResult(page, null, "Australia. No pick from you this time."),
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
    await expect(notice(page)).toHaveText("Getting your spot back…");
  },
  "first-sequence": async (page) => {
    await openSynced(page, { loop: 1, sequence: 1 });
    await joinAsLee(page);
  },
  "second-quarter": (page) => openRanked(page, { loop: 1, sequence: 18 }),
  "widest-lead": (page) => openRanked(page, { loop: 1, sequence: 38 }),
  "bronze-locked": async (page) => {
    await openAllPicked(page);
    await expect(pickStatus(page)).toHaveText("Your pick: France. Waiting for the result.");
  },
  "break-all-picked": async (page) => {
    const { jumpToBreak } = await openAllPicked(page);
    await jumpToBreak(1);
    await expect(pickStatus(page)).toHaveText("France. You got it: +10 pts.");
  },
  "break-no-pick": async (page) => {
    const { jumpToBreak } = await openResult(page, null, "Australia. No pick from you this time.");
    await jumpToBreak(1);
    await expect(pickStatus(page)).toHaveText("France. No pick from you this time.");
  },
  "break": async (page) => {
    const { jumpToBreak } = await openResult(page, "Australia", "Australia. You got it: +10 pts.");
    await jumpToBreak(1);
  },
};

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
    });
  }
}
