// What the checks of the two pages of football share: the time that passes, the reads, and the layout.
import { expect, type Page } from "@playwright/test";
import { expectFontsLoaded, settle, type LiveServer } from "./app";

export async function run(page: Page, ms: number) {
  await settle(page);
  await page.clock.runFor(ms);
  await settle(page);
}
export async function expectNextRead(page: Page, server: LiveServer, ms: number) {
  const before = server.homeReads;
  await run(page, ms - 1);
  expect(server.homeReads).toBe(before);
  await run(page, 1);
  await expect.poll(() => server.homeReads).toBe(before + 1);
}

/**
 * Texts that touch each other, are cut, leave their place, or go under the clock, the lead or the time. What is fixed
 * at the bottom of the screen, above the page, is only compared with itself.
 */
const flawsOf = (page: Page) => page.evaluate(() => {
  // What only a screen reader reads takes no room on screen.
  const hidden = [...document.querySelectorAll<HTMLElement>(".sr")];
  for (const e of hidden) e.style.display = "none";
  const flaws: string[] = [], context = document.createElement("canvas").getContext("2d")!;
  if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  type Ink = { node: Node; e: Element; left: number; right: number; top: number; bottom: number };
  /** What is drawn of each line of a text: the letters alone, as the boxes of large letters are higher than their line. */
  const inks: Ink[] = [], texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode, e = node.parentElement!;
    if (!node.textContent!.trim() || e.closest(".sr, script, style, header, next-route-announcer") || !e.checkVisibility()) continue;
    const style = getComputedStyle(e), range = document.createRange();
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const { fontBoundingBoxAscent: ascent, actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = context.measureText(node.textContent!);
    range.selectNodeContents(node);
    for (const { left, right, top, width } of range.getClientRects()) if (width > 1) inks.push({ node, e, left, right, top: top + ascent - up, bottom: top + ascent + down });
  }
  const touches = (a: Omit<Ink, "node" | "e">, b: Omit<Ink, "node" | "e">) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  const fixed = [...document.querySelectorAll(".prediction")].filter((e) => getComputedStyle(e).position === "fixed");
  const isApart = (a: Element, b: Element) => fixed.some((e) => e.contains(a) !== e.contains(b));
  const over = [...document.querySelectorAll("[data-over]")];
  for (const ink of inks) {
    const words = `"${ink.node.textContent}"`, zone = (ink.e.closest("[data-side], [data-over], [data-fixture] > p") ?? ink.e.closest("section, main, footer")!).getBoundingClientRect();
    if (ink.left < 0 || ink.right > innerWidth) flaws.push(`${words} leaves the screen`);
    if (ink.left < zone.left - 0.5 || ink.right > zone.right + 0.5 || ink.top < zone.top - 1 || ink.bottom > zone.bottom + 1) flaws.push(`${words} leaves its place`);
    for (const e of over) if (!e.contains(ink.node) && !isApart(e, ink.e) && touches({ ...ink, left: ink.left - 6, right: ink.right + 6 }, e.getBoundingClientRect())) flaws.push(`${words} is under "${e.textContent}", or less than 6 px from it`);
    for (const other of inks) if (other.node !== ink.node && !isApart(ink.e, other.e) && touches(ink, other)) flaws.push(`${words} is on "${other.node.textContent}"`);
  }
  for (const a of over) for (const b of over) if (a !== b && touches(a.getBoundingClientRect(), b.getBoundingClientRect())) flaws.push("two boxes touch");
  for (const e of document.querySelectorAll<HTMLElement>("main *:not(.sr, svg *)")) if (e.clientWidth > 0 && e.scrollWidth > e.clientWidth) flaws.push(`"${e.textContent}" is cut`);
  for (const e of hidden) e.style.display = "";
  return flaws;
});
export const WIDTHS = [320, 360, 374, 375, 390, 430, 600, 768, 899, 900, 980, 1024, 1199, 1200, 1280, 1440];

export async function expectNoFlaw(page: Page, title = "") {
  await expectFontsLoaded(page);
  for (const width of WIDTHS) for (const height of [844, 700]) {
    await page.setViewportSize({ width, height });
    expect.soft([...new Set(await flawsOf(page))], `${title} ${width} x ${height}`).toEqual([]);
  }
}
