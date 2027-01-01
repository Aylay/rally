// The bottom of the page: the other pages of Rally, then who built it and how it works.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectFontsLoaded, joinButton, lastResult, loadingMain, localClock, openLocal, openPage, openSynced, option, panel,
  requestedHosts,
} from "./app";
import { PANEL_STATES } from "./panelStates";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const LINKS = [
  ["All sports", "/"],
  ["Campaign results", "/campaign"],
  ["Lucas Attali (on lucas-attali.me)", "https://lucas-attali.me/en"],
  ["How it works (on lucas-attali.me)", "https://lucas-attali.me/en/projets/rally/write-up"],
] as const;

const footer = (page: Page) => page.getByRole("contentinfo");
const link = (page: Page, name: string) => footer(page).getByRole("link", { name, exact: true });

async function boxOf(zone: Locator) {
  const box = await zone.boundingBox();
  if (!box) throw new Error("The zone is not displayed");
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
}

const STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "loading": async (page) => {
    await openPage(page, START, { anchor: ["silent"] });
    await expect(loadingMain(page)).toBeVisible();
  },
  "in play": (page) => openSynced(page, START),
  "local replay": async (page) => {
    await openLocal(page);
    await expect(localClock(page)).toBeVisible();
  },
};

for (const [state, open] of Object.entries(STATES)) {
  test(`${state}: the links, their names and their addresses`, async ({ page }) => {
    await open(page);
    await expect(page.locator("body > main + footer")).toHaveCount(1);
    await expect(footer(page).locator("> *")).toHaveText(["All sportsCampaign results",
      "Built by Lucas Attali (on lucas-attali.me) · How it works (on lucas-attali.me)"]);
    await expect(footer(page).locator("span[aria-hidden=true]")).toHaveText("·");
    await expect(footer(page).locator("p > a > svg[aria-hidden=true]")).toHaveCount(2);
    await expect(footer(page).locator("svg")).toHaveCount(2);
    // What only a screen reader reads.
    for (const hidden of await footer(page).getByText("(on lucas-attali.me)", { exact: true }).all()) {
      expect((await hidden.boundingBox())!.width).toBe(1);
    }
    // The local replay follows the script of the feed: its two mentions are links too.
    const mentions = state === "local replay" ? ["#feed-log", "#feed-log"] : [];
    await expect.poll(() => page.getByRole("link").evaluateAll((links) => links.map((e) => e.getAttribute("href"))))
      .toEqual(["/", ...mentions, ...LINKS.map(([, address]) => address)]);
    for (const [name, address] of LINKS) {
      await expect(link(page, name)).toBeVisible();
      await expect(link(page, name)).toHaveAttribute("href", address);
      await expect(link(page, name)).not.toHaveAttribute("target");
    }
  });
}

for (const width of [360, 390, 899, 900, 1024, 1200, 1440]) {
  test(`${width} px, at the bottom of the page: ${width < 900 ? "two lines" : "one line"}, and nothing over it`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    // The question with three answers, and the last result above it: the highest panel.
    await PANEL_STATES["last-result-miss"](page);
    await expect(lastResult(page)).toBeVisible();
    await expect(panel(page).getByRole("button")).toHaveCount(3);
    await expectFontsLoaded(page);
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));

    const zone = await boxOf(footer(page)), links = await Promise.all(LINKS.map(([name]) => boxOf(link(page, name))));
    expect([zone.x, zone.width]).toEqual([0, width]);
    expect(zone.height).toBeLessThan(width < 900 ? 96 : 48);
    expect(links[0].y).toBe(links[1].y);
    expect(links[1].x - links[0].right).toBeCloseTo(18, 1);
    expect(links[2].y).toBe(links[3].y);
    if (width < 900) expect(links[1].bottom).toBeLessThanOrEqual(links[2].y);
    else expect(links[1].y).toBe(links[2].y);
    for (const { height } of links) expect(height).toBeGreaterThanOrEqual(24);

    // The text itself: it starts under the title, and stays on the screen.
    const text = await footer(page).evaluate((e) => {
      const rects: DOMRect[] = [], texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        if (texts.currentNode.parentElement!.closest(".sr")) continue; // read, not shown
        const range = document.createRange();
        range.selectNodeContents(texts.currentNode);
        rects.push(range.getBoundingClientRect());
      }
      return { left: Math.min(...rects.map((rect) => rect.left)), right: Math.max(...rects.map((rect) => rect.right)) };
    });
    expect(text.left).toBeCloseTo((await boxOf(page.getByRole("heading", { level: 1 }))).x, 0);
    expect(text.right).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

    if (width < 900) await expect.poll(async () => zone.bottom <= (await boxOf(panel(page))).y).toBe(true);
    else expect(zone.bottom).toBeCloseTo(844, 0);
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test(`keyboard, ${viewport.width} px: after the button to join, Tab reaches the links, in full view`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openSynced(page, { loop: 1, sequence: 18 });
    await joinButton(page).focus();
    for (const [name] of LINKS) {
      await page.keyboard.press("Tab");
      await expect(link(page, name)).toBeFocused();
      await expect(link(page, name)).toBeInViewport({ ratio: 1 });
      await expect(link(page, name)).toHaveCSS("outline-style", "solid");
      if (viewport.width < 900) {
        await expect(option(page, "Fournier")).toBeInViewport({ ratio: 1 }); // the panel is there
        await expect.poll(async () => (await boxOf(link(page, name))).bottom <= (await boxOf(panel(page))).y).toBe(true);
      }
    }
  });
}

test("the links load nothing in advance, not even under the pointer or with the focus", async ({ page }) => {
  await openSynced(page, START);
  for (const [name] of LINKS) {
    await link(page, name).hover();
    await link(page, name).focus();
  }
  await page.waitForLoadState("networkidle");
  expect([...requestedHosts()].sort()).toEqual(["anchor.test", "localhost"]);
  const hints = await page.locator("link[rel]").evaluateAll((all) =>
    (all as HTMLLinkElement[]).filter((e) => /prefetch|preconnect|preload|prerender/.test(e.rel) && new URL(e.href).origin !== location.origin).map((e) => e.outerHTML));
  expect(hints).toEqual([]);
});
