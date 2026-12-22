// Screenshots for review, written to tmp/captures/ at the root of the repository. Never committed.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { checkConsoleAfterEachTest, joinAsLee, openLocal, openSynced, pick, submitName } from "./app";

checkConsoleAfterEachTest();

const OUTPUT = path.resolve(__dirname, "../../../tmp/captures");
const SIZES = [{ width: 390, height: 844 }, { width: 1440, height: 900 }];
const FONTS = { allowFonts: true };

/** Lee joins, picks (or not), and the first prediction resolves. */
async function openResult(page: Page, choice: string | null, message: string) {
  const app = await openSynced(page, { loop: 1, sequence: 5 }, FONTS);
  await joinAsLee(page);
  if (choice) await pick(page, choice);
  await app.jumpTo({ loop: 1, sequence: 16 });
  await expect(page.getByText(message)).toBeVisible();
  return app;
}

const STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "local-waiting": async (page) => {
    await openLocal(page, FONTS);
    await expect(page.getByText("Waiting for tip-off…")).toBeVisible();
  },
  "join": (page) => openSynced(page, { loop: 1, sequence: 2 }, FONTS),
  "name-taken": async (page) => {
    await openSynced(page, { loop: 1, sequence: 2 }, FONTS);
    await submitName(page, "Zed");
    await expect(page.getByText("that name is taken — try another.")).toBeVisible();
  },
  "pick-open": async (page) => {
    await openSynced(page, { loop: 1, sequence: 5 }, FONTS);
    await joinAsLee(page);
    await pick(page, "Australia");
  },
  "pick-locked": async (page) => {
    const { jumpTo } = await openSynced(page, { loop: 1, sequence: 5 }, FONTS);
    await joinAsLee(page);
    await pick(page, "Australia");
    await jumpTo({ loop: 1, sequence: 12 });
    await expect(page.getByText("PICKS CLOSED")).toBeVisible();
  },
  "result-correct": (page) => openResult(page, "Australia", "Nailed it · +10 pts"),
  "result-missed": (page) => openResult(page, "France", "Missed — Australia"),
  "result-no-pick": (page) => openResult(page, null, "No pick — Australia"),
  "break": async (page) => {
    const { jumpToBreak } = await openResult(page, "Australia", "Nailed it · +10 pts");
    await jumpToBreak(1);
  },
};

for (const viewport of SIZES) {
  test.describe(`${viewport.width} px`, () => {
    test.use({ viewport });
    for (const [state, open] of Object.entries(STATES)) {
      test(state, async ({ page }) => {
        await open(page);
        // The page asks for its fonts through an @import: wait for the faces, then for their files.
        await page.waitForFunction(() =>
          ["Archivo", "IBM Plex Mono"].every((family) =>
            [...document.fonts].some((f) => f.family.replaceAll('"', "") === family && f.status === "loaded"))
          && document.fonts.status === "loaded");
        await page.screenshot({ path: path.join(OUTPUT, `${state}-${viewport.width}.png`), animations: "disabled" });
      });
    }
  });
}
