// The half-time, shared by its checks and by the screenshots.
import { expect, type Page } from "@playwright/test";
import { joinAsLee, msBetween, openPage, openSynced, panel, panelTitle, pick, pickStatus, notice, score } from "./app";
import { BRONZE, H1 } from "./boardStates";
import { TEXTS } from "./panelStates";

const at = (sequence: number, loop = 1) => ({ loop, sequence });
export const PICK_IDS = { Ingles: "player_ingles", Fournier: "player_fournier", Mills: "player_mills" } as const;
export type Pick = keyof typeof PICK_IDS;

/** The band of the sponsor, on two lines. */
export const halfBand = (page: Page) => panel(page).locator("[data-sponsor^=half-]");

/** Lee joins while the second prediction is open, picks or not, and the server knows it. */
export async function openTopScorerKnown(page: Page, choice: Pick | null) {
  const app = await openSynced(page, at(18));
  await joinAsLee(page);
  if (choice) {
    await pick(page, choice);
    app.room.knows({ Lee: { [H1]: PICK_IDS[choice] } });
  }
  return app;
}

/** The same, and the half-time shows this message. */
export async function openHalfTime(page: Page, choice: Pick | null, message: string) {
  const app = await openTopScorerKnown(page, choice);
  await app.jumpTo(at(31));
  await app.run(1_500);
  await expect(pickStatus(page)).toHaveText(message);
  return app;
}

/** The third prediction is open, before the match resumes. */
async function openQuestion(page: Page) {
  const app = await openTopScorerKnown(page, "Ingles");
  await app.jumpToTime(msBetween(1, 32) + 1_000);
  await expect(panelTitle(page)).toHaveText("Who wins the bronze medal?");
  await expect(score(page)).toContainText("Half time0:04");
  return app;
}

export const HALF_TIME_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "half-hit": (page) => openHalfTime(page, "Ingles", "You got it: +10 pts. Equal 1st so far."),
  "half-miss": (page) => openHalfTime(page, "Fournier", "You picked Fournier. Equal 2nd so far."),
  "half-none": (page) => openHalfTime(page, null, "No pick from you this time."),
  "half-solo": async (page) => {
    await openPage(page, at(18), { door: "refused" });
    await expect(notice(page)).toContainText("Shared play is unavailable.");
    await pick(page, "Ingles");
    await page.clock.runFor(msBetween(18, 31));
    await expect(pickStatus(page)).toHaveText("You got it: +10 pts. Equal 1st so far.");
  },
  "half-question": openQuestion,
  "half-saved": async (page) => {
    const { room } = await openQuestion(page);
    await pick(page, "France");
    await expect(pickStatus(page)).toHaveText(TEXTS.saved);
    expect(room.picks.at(-1)).toMatchObject({ predictionId: BRONZE, choice: "team_fra" });
  },
  "half-resumed": async (page) => {
    const app = await openQuestion(page);
    await pick(page, "France");
    await app.jumpTo(at(33));
    await expect(score(page)).toContainText("Q3");
  },
};
