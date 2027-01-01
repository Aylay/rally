// The visual foundation: fonts, themes, structure of the page and keyboard.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectFontsLoaded, expectMark, expectStandings, joinAsLee, leaderboard, line, nameField, nameStatus, notice, nowLabel,
  openLocal, openPage, openSynced, option, panel, pick, pickStatus, plays, requestedHosts, score, standingRows, submitName, homeLink,
} from "./app";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const PHONE = { width: 390, height: 844 };

async function boxOf(zone: Locator) {
  const box = await zone.boundingBox();
  if (!box) throw new Error("The zone is not displayed");
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}

/** The panel slides: its position is read until it is the expected one. */
const expectPanelTop = (page: Page, isShown: boolean) =>
  expect.poll(async () => (await boxOf(panel(page))).y < page.viewportSize()!.height).toBe(isShown);

test("the two fonts are served by the site, and no other host is contacted", async ({ page }) => {
  await openSynced(page, START);
  await joinAsLee(page);
  await expectFontsLoaded(page);
  expect([...requestedHosts()].sort()).toEqual(["anchor.test", "localhost"]);
  for (const [element, name] of [[page.getByRole("heading", { level: 1 }), "--font-display"], [page.locator("body"), "--font-text"]] as const) {
    const [used, expected] = await element.evaluate((e, variable) => {
      const style = getComputedStyle(e);
      return [style.fontFamily, style.getPropertyValue(variable)].map((value) => value.split(",")[0].replaceAll(/["']/g, "").trim());
    }, name);
    expect(used).toBe(expected);
  }
});

for (const [colorScheme, paper, ink] of [
  ["light", "rgb(255, 255, 255)", "rgb(13, 27, 22)"],
  ["dark", "rgb(11, 21, 18)", "rgb(238, 241, 234)"],
] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });
    test("follows the setting of the system", async ({ page }) => {
      await openSynced(page, START);
      const body = page.locator("body");
      await expect(body).toHaveCSS("background-color", paper);
      await expect(body).toHaveCSS("color", ink);
      await expect(page.locator("html")).toHaveCSS("color-scheme", colorScheme);
    });
  });
}

test.describe("structure", () => {
  test("the headings: Rally alone at the first level, then the question, the leaderboard and the plays", async ({ page }) => {
    await openSynced(page, START);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Rally"]);
    await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Who leads at quarter time?", "Leaderboard", "Scoring plays"]);
    await expect(page.getByRole("heading")).toHaveCount(4);
    await expect(page.locator("html")).toHaveAttribute("lang", "en-AU");
  });

  for (const viewport of [PHONE, { width: 899, height: 900 }]) {
    test.describe(`${viewport.width} px`, () => {
      test.use({ viewport });
      test("one column, with the prediction fixed at the bottom and nothing left behind it", async ({ page }) => {
        await openSynced(page, { loop: 1, sequence: 18 }); // three options
        await expectPanelTop(page, true);
        await expect(panel(page)).toHaveCSS("position", "fixed");
        await expect.poll(async () => Math.round((await boxOf(panel(page))).bottom)).toBe(viewport.height);

        const zones = [page.getByRole("banner"), score(page), line(page), leaderboard(page), plays(page)];
        const boxes = await Promise.all(zones.map(boxOf));
        for (const [i, box] of boxes.entries()) {
          expect(box.x).toBe(0);
          expect(box.width).toBe(viewport.width);
          if (i > 0) expect(box.y).toBeGreaterThanOrEqual(boxes[i - 1].bottom - 1);
        }

        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        const last = await boxOf(plays(page).getByRole("listitem").last());
        expect(last.bottom).toBeLessThanOrEqual((await boxOf(panel(page))).y);
      });
    });
  }

  test.describe("1024 px", () => {
    test.use({ viewport: { width: 1024, height: 900 } });
    test("the prediction on the whole width, then two columns", async ({ page }) => {
      await openSynced(page, START);
      const [above, prediction, board, feed] = await Promise.all([line, panel, leaderboard, plays].map((zone) => boxOf(zone(page))));
      expect(prediction.y).toBeCloseTo(above.bottom, 0);
      expect([prediction.x, prediction.width]).toEqual([0, 1024]);
      expect(board.y).toBeCloseTo(prediction.bottom, 0);
      expect(feed.y).toBeCloseTo(board.y, 0);
      expect(board.x).toBe(0);
      expect(feed.x).toBeCloseTo(board.right, 0);
      expect(feed.right).toBeCloseTo(1024, 0);
      expect(board.width / feed.width).toBeCloseTo(1.2, 1);
    });
  });

  test.describe("1440 px", () => {
    test.use({ viewport: { width: 1440, height: 900 } });
    test("three columns under the line", async ({ page }) => {
      await openSynced(page, START);
      const [above, prediction, board, feed] = await Promise.all([line, panel, leaderboard, plays].map((zone) => boxOf(zone(page))));
      for (const { y } of [prediction, board, feed]) expect(y).toBeCloseTo(above.bottom, 0);
      expect(prediction.x).toBe(0);
      expect(board.x).toBeCloseTo(prediction.right, 0);
      expect(feed.x).toBeCloseTo(board.right, 0);
      expect(feed.right).toBeCloseTo(1440, 0);
      expect(prediction.width / feed.width).toBeCloseTo(1.18 / .92, 1);
      expect(board.width / feed.width).toBeCloseTo(1.2 / .92, 1);
    });
  });
});

/** Nothing goes past the edges of the screen, not even something that is cut or that does not scroll. */
async function expectNoOverflow(page: Page) {
  const { overflow, outside } = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - innerWidth,
    outside: [...document.body.querySelectorAll("*")].filter((e) => {
      const { left, right, width } = e.getBoundingClientRect();
      return width > 0 && (left < -1 || right > innerWidth + 1);
    }).map((e) => e.outerHTML.slice(0, 80)),
  }));
  expect(outside).toEqual([]);
  expect(overflow).toBeLessThanOrEqual(0);
}

for (const [width, height] of [[360, 844], [390, 844], [900, 844], [1024, 844], [1200, 844], [1440, 844], [1440, 680]]) {
  test.describe(`overflow at ${width} x ${height} px`, () => {
    test.use({ viewport: { width, height } });

    test("none, at the first sequence and during the break", async ({ page }) => {
      const { jumpToBreak } = await openSynced(page, { loop: 1, sequence: 1 });
      await expect(nowLabel(page)).toHaveText("1 playing");
      await expectNoOverflow(page);
      await jumpToBreak(1);
      await expectNoOverflow(page);
    });

    test("none, with the longest names and texts", async ({ page }) => {
      const { room, jumpTo } = await openSynced(page, { loop: 1, sequence: 2 });
      await expectNoOverflow(page);
      const long = "W".repeat(20);
      room.sendRoster(["Zed", long]);
      await submitName(page, "a--b");
      await expect(nameStatus(page)).not.toHaveText("");
      await expectNoOverflow(page);

      await submitName(page, "M".repeat(20));
      await expect(nameField(page)).toHaveCount(0);
      room.sendRoster([long, "M".repeat(20)]);
      await jumpTo({ loop: 1, sequence: 18 });
      await pick(page, "Fournier");
      await expect(standingRows(page)).toHaveCount(5);
      await expectNoOverflow(page);
      await jumpTo({ loop: 1, sequence: 72 });
      await expect(pickStatus(page)).toContainText("France.");
      await expectNoOverflow(page);
    });

    test("none, playing solo", async ({ page }) => {
      await openPage(page, START, { door: "refused" });
      await expect(notice(page)).toContainText("Shared play is unavailable.");
      await expectNoOverflow(page);
    });
  });
}

test("keyboard: Tab reaches the options before the nickname, and Enter picks", async ({ page }) => {
  await openSynced(page, START);
  await page.keyboard.press("Tab");
  await expect(homeLink(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(option(page, "France")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(option(page, "Australia")).toBeFocused();
  await page.keyboard.press("Enter");
  await expectMark(page, "Australia");
  await page.keyboard.press("Tab");
  await expect(nameField(page)).toBeFocused();
  await page.keyboard.type("Lee");
  await page.keyboard.press("Enter");
  await expect(nowLabel(page)).toHaveText("2 playing");
});

test.describe("on a phone", () => {
  test.use({ viewport: PHONE });

  test("the prediction steps aside while the nickname has the focus, then comes back", async ({ page }) => {
    await openSynced(page, START);
    await expectPanelTop(page, true);
    await nameField(page).focus();
    await expectPanelTop(page, false);
    await nameField(page).blur();
    await expectPanelTop(page, true);
  });

  test("a slow press on the button still joins", async ({ page }) => {
    await openSynced(page, START);
    await nameField(page).fill("Lee");
    await expectPanelTop(page, false);
    await page.getByRole("button", { name: "Join the game" }).click({ delay: 500 });
    await expect(nowLabel(page)).toHaveText("2 playing");
    await expectPanelTop(page, true);
  });

  test("the panel is there from the first sequence", async ({ page }) => {
    const replay = await openLocal(page);
    for (const sequence of [1, 2, 3]) {
      await replay.playTo(sequence);
      await expectPanelTop(page, true);
    }
  });
});

test.describe("state of the pick", () => {
  const OPEN_ALONE = "Pick now. You can change it until picks close.";
  const SOLO_ONLY = "Solo pick. You can change it until picks close.";

  test("nobody else in the room: nothing is said about the picks of the others", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await expect(pickStatus(page)).toHaveText("All picks stay hidden until they close.");
    await expect(nowLabel(page)).toHaveText("1 playing");
    room.sendRoster([]);
    await expect(pickStatus(page)).toHaveText(OPEN_ALONE);
    await expect(nowLabel(page)).toHaveText("Now");
    await joinAsLee(page);
    room.sendRoster(["Lee"]); // me, and only me
    await expect(pickStatus(page)).toHaveText(OPEN_ALONE);
    await expect(nowLabel(page)).toHaveText("1 playing");
  });

  test("without a connection, a visitor is not invited to join", async ({ page }) => {
    await openPage(page, START, { door: "refused" });
    await expect(notice(page)).toContainText("Shared play is unavailable.");
    await expect(pickStatus(page)).toHaveText(OPEN_ALONE);
    await pick(page, "France");
    await expect(pickStatus(page)).toHaveText(SOLO_ONLY);
  });

  test("neither in the local replay", async ({ page }) => {
    const replay = await openLocal(page);
    await replay.playTo(5);
    await expect(pickStatus(page)).toHaveText(OPEN_ALONE);
    await pick(page, "France");
    await expect(pickStatus(page)).toHaveText(SOLO_ONLY);
    await expect(nowLabel(page)).toHaveText("Now");
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Rebel 0", "1 You 0"]);
  });
});
