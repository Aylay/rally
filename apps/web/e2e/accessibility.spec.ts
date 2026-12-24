import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectConnecting, finalLabel, joinAsLee, leaderboard, nameStatus, notice, openLocal, openPage, openSynced, panel, pick, pickStatus,
  loadingMain, submitName,
} from "./app";
import { BOARD_STATES } from "./boardStates";
import { NOTICE_STATES, NOTICE_TEXTS } from "./noticeStates";
import { LEE, PANEL_STATES } from "./panelStates";

checkConsoleAfterEachTest();

const BRONZE = { loop: 1, sequence: 40 }, RESULT = { loop: 1, sequence: 72 };
const SAVED = "Pick saved. You can change it until picks close.";

/** Opens a state, and gives the check that the page is in it. */
type State = (page: Page) => Promise<() => Promise<void>>;

const openBronze = (choice: string, then: (app: Awaited<ReturnType<typeof openSynced>>) => Promise<unknown>, message: string): State =>
  async (page) => {
    const app = await openSynced(page, BRONZE);
    await joinAsLee(page);
    await pick(page, choice);
    await expect(pickStatus(page)).toHaveText(SAVED);
    await then(app);
    return () => expect(pickStatus(page)).toHaveText(message);
  };

const STATES: Record<string, State> = {
  "loading": async (page) => {
    await openPage(page, BRONZE, { anchor: ["silent"], storage: LEE });
    return () => expect(loadingMain(page)).toBeVisible();
  },
  "waiting": async (page) => {
    await openPage(page, { loop: 1, sequence: 2 }, { door: "stuck" });
    return () => expectConnecting(page);
  },
  "form": async (page) => {
    await openSynced(page, BRONZE);
    return () => expect(pickStatus(page)).toHaveText("All picks stay hidden until they close.");
  },
  "pick open and saved": openBronze("France", async () => {}, SAVED),
  "locked": openBronze("France", (app) => app.jumpTo({ loop: 1, sequence: 65 }), "Your pick: France. Waiting for the result."),
  "correct": openBronze("France", (app) => app.jumpTo(RESULT), "France. You got it: +10 pts."),
  "missed": openBronze("Australia", (app) => app.jumpTo(RESULT), "France. You picked Australia."),
  "break": async (page) => {
    const { jumpToBreak } = await openSynced(page, BRONZE);
    await jumpToBreak(1);
    return () => expect(finalLabel(page)).toBeVisible();
  },
  "local replay": async (page) => {
    const replay = await openLocal(page);
    await replay.playTo(5);
    return () => expect(notice(page)).toHaveText("Playing a local replay. Not synced with other visitors.");
  },
  "nickname refused": async (page) => {
    await openSynced(page, BRONZE);
    await submitName(page, "a");
    return () => expect(nameStatus(page)).toHaveText("Use 2 to 20 characters.");
  },
};

// Those of the panel check by themselves that they are there. Afterwards, the text of the panel must be the same.
for (const name of ["start", "pick-open-three", "last-result-hit", "last-result-miss", "last-result-none", "pick-sending", "pick-unconfirmed",
  "pick-late", "pick-late-kept", "unknown-result", "break", "break-equal", "break-no-pick", "unknown-break"]) {
  STATES[`panel, ${name}`] = async (page) => {
    await PANEL_STATES[name](page);
    const shown = await panel(page).innerText();
    return async () => expect(await panel(page).innerText()).toBe(shown);
  };
}

for (const name of ["loop-start", "name-taken", "name-empty", "joining", "alone", "busy", "pick-locked-three", "rejoining", "updating", "stale", "loop-end"]) {
  STATES[`leaderboard, ${name}`] = async (page) => {
    await BOARD_STATES[name](page);
    const shown = await leaderboard(page).innerText();
    return async () => expect(await leaderboard(page).innerText()).toBe(shown);
  };
}

for (const [name, open] of Object.entries(NOTICE_STATES)) {
  STATES[`message, ${name}`] = async (page) => {
    await open(page);
    return () => expect(notice(page)).toHaveText(NOTICE_TEXTS[name]);
  };
}

/** Every rule that axe runs by default. */
async function violationsOf(page: Page) {
  // By default axe ends in a blank page, where the controlled clock acts too: the legacy mode does without it.
  let isDone = false;
  const analysis = new AxeBuilder({ page }).setLegacyMode().analyze().finally(() => { isDone = true; });
  // axe waits for timers of the page, whose clock is stopped.
  while (!isDone) await page.clock.runFor(1);
  const { violations, passes } = await analysis;
  expect(passes.length).toBeGreaterThan(0);
  return violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.html).join(" ")}`);
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const [name, open] of Object.entries(STATES)) {
        test(`accessibility: ${name}`, async ({ page }) => {
          const expectState = await open(page);
          await expectState();
          // The end of the transitions: axe reads the colours and the positions on screen.
          await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
          expect(await violationsOf(page)).toEqual([]);
          await expectState(); // the state has not changed meanwhile
        });
      }
    });
  }
}
