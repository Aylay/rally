// What the sponsor shows, shared by its checks and by the screenshots.
import { expect, type Page } from "@playwright/test";
import { joinAsLee, lastResult, openSynced, panel, panelTitle, pick, pickStatus } from "./app";
import { PANEL_STATES } from "./panelStates";

const at = (sequence: number, loop = 1) => ({ loop, sequence });

/** The band above the question, and the line of the break. */
export const band = (page: Page) => panel(page).locator("[data-sponsor=presented], [data-sponsor=win]");
export const brandLine = (page: Page) => panel(page).locator("[data-sponsor=recap]");

/** Lee joins while the second prediction is open, and picks, or not. */
export async function openTopScorer(page: Page, choice: string | null, options: Parameters<typeof openSynced>[2] = {}) {
  const app = await openSynced(page, at(18), options);
  await joinAsLee(page);
  if (choice) await pick(page, choice);
  return app;
}

/** Lee has picked, and the match is at `sequence`. Without a half-time: the result stays in the panel of the prediction. */
async function openAfter(page: Page, choice: string, sequence: number, activation: "presented" | "win") {
  const { jumpTo } = await openTopScorer(page, choice, { halfTimeMs: 0 });
  await jumpTo(at(sequence));
  await expect(band(page)).toHaveAttribute("data-sponsor", activation);
}

export const SPONSOR_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "sponsor-presented": async (page) => {
    await PANEL_STATES["last-result-hit"](page);
    await expect(band(page)).toHaveAttribute("data-sponsor", "presented");
  },
  "sponsor-win": async (page) => {
    await openAfter(page, "Ingles", 31, "win");
    await expect(pickStatus(page)).toHaveText("Ingles. You got it: +10 pts.");
  },
  "sponsor-missed": async (page) => {
    await openAfter(page, "Fournier", 31, "presented");
    await expect(pickStatus(page)).toHaveText("Ingles. You picked Fournier.");
  },
  "sponsor-win-next": async (page) => {
    await openAfter(page, "Ingles", 32, "win");
    await expect(panelTitle(page)).toHaveText("Who wins the bronze medal?");
    await expect(lastResult(page)).toHaveText("Top scorer: Ingles. You got it, +10 pts.");
  },
  "sponsor-break": async (page) => {
    await PANEL_STATES["break"](page);
    await expect(brandLine(page)).toBeVisible();
  },
};
