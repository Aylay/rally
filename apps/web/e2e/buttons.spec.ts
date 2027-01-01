// The buttons of the home page and of the page of football, under the mouse and while they are pressed.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { checkConsoleAfterEachTest, expectFontsLoaded, violationsOf } from "./app";
import { openFootballPage } from "./footballStates";
import { openFootball } from "./liveStates";

checkConsoleAfterEachTest();

const PAGES: Record<string, (page: Page) => Promise<unknown>> = {
  "home, football first": (page) => openFootball(page, "live"),
  "home, basketball first": (page) => openFootball(page, "next"),
  "football": (page) => openFootballPage(page, "next"),
};

const buttons = (page: Page) => page.locator("[data-button]");

/** The colours on screen, its contrast and its box. */
const lookOf = (button: Locator) => button.evaluate(async (e) => {
  await Promise.all(e.getAnimations().map((animation) => animation.finished));
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  const rgb = (color: string) => { context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1); return [...context.getImageData(0, 0, 1, 1).data]; };
  let zone: Element = e;
  while (rgb(getComputedStyle(zone).backgroundColor)[3] === 0) zone = zone.parentElement!;
  const light = (color: string) => rgb(color).slice(0, 3).map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const style = getComputedStyle(e), [low, high] = [light(style.color), light(getComputedStyle(zone).backgroundColor)].sort((a, b) => a - b);
  const { x, y, width, height } = e.getBoundingClientRect();
  return { isFull: zone === e, text: rgb(style.color).join(), background: rgb(getComputedStyle(zone).backgroundColor).join(), contrast: (high + 0.05) / (low + 0.05), box: [x, y, width, height] };
});

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`with a mouse, ${colorScheme}`, () => {
    test.use({ colorScheme, viewport: { width: 1440, height: 900 } });
    for (const [name, open] of Object.entries(PAGES)) {
      test(`${name}: a button swaps its colours under the mouse and while it is pressed, and keeps its size`, async ({ page }) => {
        await open(page);
        await expectFontsLoaded(page);
        expect(await buttons(page).count()).toBe(2);
        for (const button of await buttons(page).all()) {
          await page.mouse.move(0, 0);
          const before = await lookOf(button);
          expect(before.isFull).toBe(await button.getAttribute("data-button") === "full");
          await button.hover();
          await expect.poll(async () => (await lookOf(button)).isFull).toBe(!before.isFull);
          const after = await lookOf(button);
          expect(after.box).toEqual(before.box);
          expect(after.contrast).toBeGreaterThanOrEqual(4.5);
          expect(before.isFull ? after.text : after.background).toBe(before.isFull ? before.background : before.text);
          expect(await violationsOf(page)).toEqual([]);
          await page.mouse.down();
          expect(await lookOf(button)).toEqual(after);
          await page.mouse.move(0, 0);
          await page.mouse.up();
          await expect.poll(() => lookOf(button)).toEqual(before);
        }
      });
    }
  });
}

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  for (const [name, open] of Object.entries(PAGES)) {
    test(`${name}: nothing stays under the finger, the press alone shows`, async ({ page }) => {
      await open(page);
      await expectFontsLoaded(page);
      expect(await page.evaluate(() => matchMedia("(hover: hover)").matches)).toBe(false);
      for (const button of await buttons(page).all()) {
        await button.scrollIntoViewIfNeeded();
        await page.mouse.move(0, 0);
        const before = await lookOf(button);
        await button.hover();
        expect(await button.evaluate((e) => e.matches(":hover"))).toBe(true);
        expect(await lookOf(button)).toEqual(before);
        await page.mouse.down();
        await expect.poll(async () => (await lookOf(button)).isFull).toBe(!before.isFull);
        expect((await lookOf(button)).contrast).toBeGreaterThanOrEqual(4.5);
        await page.mouse.move(0, 0);
        await page.mouse.up();
      }
    });
  }
});

test("a row that is a link: the line under the names gets thicker under the mouse, and the focus stays the same", async ({ page }) => {
  await openFootballPage(page, "next");
  for (const [row, names] of [
    [page.locator("[data-block=coming] a").first(), "> span:last-child > span"], [page.locator("[data-block=past] a").first(), "span:has(+ b)"],
  ] as const) {
    await expect(row.locator(names).first()).toHaveCSS("text-decoration-line", "underline");
    await expect(row.locator(names).first()).toHaveCSS("text-decoration-thickness", "auto");
    await row.hover();
    for (const name of await row.locator(names).all()) await expect(name).toHaveCSS("text-decoration-thickness", "2px");
  }
  // The names alone: neither the ground nor what holds them has a line.
  const ground = page.locator("[data-block=coming] a small").first();
  expect(await ground.evaluate((e) => { const lines: string[] = []; for (let zone: Element | null = e; zone; zone = zone.parentElement) lines.push(getComputedStyle(zone).textDecorationLine); return [...new Set(lines)]; })).toEqual(["none"]);
  const button = buttons(page).first();
  await button.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(button).toHaveCSS("outline-style", "solid");
  await expect(button).toHaveCSS("outline-width", "3px");
});
