// Screenshots for review, written to tmp/captures/ at the root of the repository. Never committed.
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { checkConsoleAfterEachTest, joinAsLee, openLocal, openPage, openSynced, pick, status, submitName } from "./app";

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

const EARLY = { loop: 1, sequence: 2 };
const SAVED = JSON.stringify({ name: "Lee", token: "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11" });

/** A name refused, by the page or by the server, with the reason. */
async function refuseName(page: Page, name: string, message: string) {
  await openSynced(page, EARLY, FONTS);
  await submitName(page, name);
  await expect(status(page)).toHaveText(message);
}

const STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "local-waiting": async (page) => {
    await openLocal(page, FONTS);
    await expect(page.getByText("Waiting for tip-off…")).toBeVisible();
  },
  "local-replay": async (page) => {
    await openLocal(page, FONTS);
    await expect(status(page)).toHaveText("Playing a local replay. Not synced with other visitors.");
  },
  "connecting": async (page) => {
    await openPage(page, EARLY, { ...FONTS, door: "stuck" });
    await expect(page.getByText("SERVER-SYNCED")).toBeVisible();
    await expect(page.getByText("CONNECTING…")).toBeVisible();
  },
  "rejoining": async (page) => {
    await openPage(page, EARLY, { ...FONTS, door: "stuck", storage: SAVED });
    await expect(page.getByText("SERVER-SYNCED")).toBeVisible();
    await expect(status(page)).toHaveText("Getting your spot back…");
  },
  "reconnecting": async (page) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 5 }, FONTS);
    await joinAsLee(page);
    await pick(page, "Australia");
    await room.cutConnection();
    await expect(status(page)).toHaveText("Connection lost. Reconnecting…");
  },
  "solo-offline": async (page) => {
    await openPage(page, EARLY, { ...FONTS, door: "refused" });
    await expect(status(page)).toHaveText("Shared play is unavailable. You're playing solo against the CPUs.");
  },
  "name-length": (page) => refuseName(page, "a", "Use 2 to 20 characters."),
  "name-charset": (page) => refuseName(page, "a--b", "Use letters and numbers, with single spaces or hyphens between them."),
  "name-reserved": (page) => refuseName(page, "Chalk", "That name is reserved. Try another."),
  "replaced": async (page) => {
    const { room } = await openSynced(page, EARLY, FONTS);
    await joinAsLee(page);
    room.replace();
    await expect(status(page)).toHaveText("You're now playing in another tab.");
  },
  "solo-pick": async (page) => {
    await openSynced(page, { loop: 1, sequence: 5 }, FONTS);
    await pick(page, "Australia");
    await expect(status(page)).toHaveText("Playing solo. Join to get on the shared board.");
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
