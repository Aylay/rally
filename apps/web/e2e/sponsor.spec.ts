// The fictional sponsor of the second prediction: when it is shown, what it says, its place and its label.
import { expect, test, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectFontsLoaded, expectJoined, expectRejoining, joinAsLee, lastResult, notice, openLocal, openPage, openSynced, option, panel, panelTitle,
  pick, pickStatus, recapLines, violationsOf,
} from "./app";
import { LEE, PANEL_STATES, TEXTS } from "./panelStates";
import { SPONSOR_STATES, band, brandLine, openTopScorer } from "./sponsorStates";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const TICK_MS = 1500;
const H1 = "pred_h1_topscorer";
const BRAND = "Cuppledown Coffee", FICTIONAL = "Fictional brand";
const RESULTS = "Campaign results"; // the link at the end of the line of the break
const SENTENCES = { presented: `Presented by ${BRAND}`, win: `${BRAND}: great pick!` };

/**
 * The band at `sequence`, with its exact text, or its absence. Everywhere the brand is written, it is labelled,
 * outside of any link and of any announced zone.
 */
async function expectBand(page: Page, sequence: number, activation: keyof typeof SENTENCES | null) {
  await expect(page.locator(`[data-now="${sequence}"]`)).toBeVisible();
  await expect(band(page)).toHaveCount(activation ? 1 : 0);
  await expect(brandLine(page)).toHaveCount(0);
  if (activation) {
    await expect(band(page)).toHaveAttribute("data-sponsor", activation);
    await expect(band(page).locator("> *")).toHaveText(["", SENTENCES[activation], FICTIONAL]);
    await expect(band(page).locator("b")).toHaveText(BRAND);
    await expect(band(page).locator("> svg[aria-hidden=true]")).toBeVisible();
  }
  await expectLabelled(page, activation ? 1 : 0);
}

/** The brand is written `count` times on the page, each time next to its label. `links`: those of its zone, never on the brand. */
async function expectLabelled(page: Page, count: number, links: string[] = []) {
  const zones = page.locator("[data-sponsor]");
  await expect(zones).toHaveCount(count);
  for (const zone of await zones.all()) {
    await expect(zone.getByText(BRAND).first()).toBeVisible();
    await expect(zone.getByText(FICTIONAL, { exact: true })).toBeVisible();
  }
  const shown = await page.locator("body").innerText();
  expect(shown.split(BRAND)).toHaveLength(count + 1);
  expect(shown.split(FICTIONAL)).toHaveLength(count + 1);
  await expect(page.locator("a").filter({ hasText: BRAND })).toHaveCount(0);
  await expect(page.locator("a [data-sponsor], [data-sponsor] a")).toHaveText(links);
  await expect(page.locator("[role=status], [role=alert], [aria-live]").filter({ hasText: new RegExp(`${BRAND}|${FICTIONAL}`) })).toHaveCount(0);
  await expect(page.locator(":is([role=status], [role=alert], [aria-live]) [data-sponsor]")).toHaveCount(0);
}

// ---------- When ----------

test("from the opening of the second prediction to its result", async ({ page }) => {
  const { jumpTo } = await openSynced(page, at(16));
  await expectBand(page, 16, null);
  for (const sequence of [17, 24, 30]) {
    await jumpTo(at(sequence));
    await expectBand(page, sequence, "presented");
  }
});

test("a right pick: the message, until the fifth event of the third prediction", async ({ page }) => {
  const { jumpTo } = await openTopScorer(page, "Ingles", { halfTimeMs: 0 });
  await jumpTo(at(30));
  await expectBand(page, 30, "presented");
  for (const sequence of [31, 32, 36]) {
    await jumpTo(at(sequence));
    await expectBand(page, sequence, "win");
    if (sequence !== 32) continue;
    await expect(lastResult(page)).toHaveText("Top scorer: Ingles. You got it, +10 pts.");
    const [above, below] = [(await band(page).boundingBox())!, (await lastResult(page).boundingBox())!];
    expect(above.y + above.height).toBeLessThanOrEqual(below.y);
  }
  await jumpTo(at(37));
  await expectBand(page, 37, null);
});

for (const [title, choice] of [["a wrong pick", "Mills"], ["no pick", null]] as const) {
  test(`${title}: no message, and nothing in the third prediction`, async ({ page }) => {
    const { jumpTo } = await openTopScorer(page, choice, { halfTimeMs: 0 });
    await jumpTo(at(31));
    await expectBand(page, 31, "presented");
    await jumpTo(at(32));
    await expectBand(page, 32, null);
  });
}

test("while my picks are not known: no message, then it comes with them", async ({ page }) => {
  const room = await openPage(page, at(31), { storage: LEE, door: "stuck", halfTimeMs: 0 });
  await expectRejoining(page);
  await expectBand(page, 31, "presented");
  await page.clock.runFor(2 * TICK_MS);
  await expectBand(page, 33, null);
  room.savedPicks = { [H1]: "player_ingles" };
  room.unblock("open");
  await expectJoined(page);
  await expectBand(page, 33, "win");
});

// ---------- For everyone ----------

test("a visitor", async ({ page }) => {
  const { jumpTo } = await openSynced(page, at(18), { halfTimeMs: 0 });
  await expectBand(page, 18, "presented");
  await pick(page, "Ingles");
  await jumpTo(at(31));
  await expectBand(page, 31, "win");
});

test("solo, without the room", async ({ page }) => {
  await openPage(page, at(18), { door: "refused" });
  await expect(notice(page)).toContainText("Shared play is unavailable.");
  await expectBand(page, 18, "presented");
});

test("the local replay, its break included", async ({ page }) => {
  const replay = await openLocal(page);
  await replay.playTo(16);
  await replay.untilMessage();
  await expectBand(page, 16, null);
  await replay.playTo(17);
  await replay.untilMessage();
  await expectBand(page, 17, "presented");
  await pick(page, "Ingles");
  await replay.playTo(31);
  await replay.untilMessage();
  await expect(page.locator("[data-sponsor]")).toHaveAttribute("data-sponsor", "half-presented"); // Mills, until the correction
  await replay.runInHalfTime(4_700);
  await expect(page.locator("[data-sponsor]")).toHaveAttribute("data-sponsor", "half-presented"); // Ingles, but not official yet
  await replay.runInHalfTime(4_000);
  await expect(page.locator("[data-sponsor]")).toHaveAttribute("data-sponsor", "half-win");
  await expect(page.locator("[data-sponsor]")).toContainText(SENTENCES.win);
  await expectLabelled(page, 1);
  await replay.playTo(73);
  await replay.untilMessage();
  await expectBand(page, 73, null);
  await replay.playToBreak();
  await expectBreak(page);
});

// ---------- Break ----------

/** The brand is under "Top scorer", at the end of its line, and nowhere else. */
async function expectBreak(page: Page) {
  await expect(recapLines(page)).toHaveCount(3);
  await expect(band(page)).toHaveCount(0);
  const line = recapLines(page).nth(1).locator("> [data-sponsor=recap]:last-child");
  await expect(line).toHaveText(`${BRAND}${FICTIONAL}${RESULTS}`);
  await expect(line.locator("> a:last-child")).toHaveAttribute("href", "/campaign");
  await expect(line.locator("b")).toHaveText(BRAND);
  await expect(line.locator("svg[aria-hidden=true]")).toBeVisible();
  await expectLabelled(page, 1, [RESULTS]);
  const [answer, brand] = [(await recapLines(page).nth(1).getByText("Top scorer: Ingles").boundingBox())!, (await line.boundingBox())!];
  expect(brand.y).toBeGreaterThanOrEqual(answer.y + answer.height);
}

for (const state of ["break", "break-no-pick", "unknown-break"]) {
  test(`the brand under "Top scorer": ${state}`, async ({ page }) => {
    await PANEL_STATES[state](page);
    await expectBreak(page);
  });
}

// ---------- The status of the panel ----------

test("the status says the same as without the sponsor", async ({ page }) => {
  const { jumpTo, jumpToBreak } = await openTopScorer(page, "Ingles", { halfTimeMs: 0 });
  await expect(pickStatus(page)).toHaveText(TEXTS.saved);
  for (const [sequence, activation, text] of [
    [24, "presented", "Your pick: Ingles. Waiting for the result."],
    [31, "win", "Ingles. You got it: +10 pts."],
    [32, "win", "All picks stay hidden until they close."],
  ] as const) {
    await jumpTo(at(sequence));
    await expectBand(page, sequence, activation);
    await expect(pickStatus(page)).toHaveText(text);
  }
  await jumpToBreak(1);
  await expect(pickStatus(page)).toHaveText("");
});

// ---------- Layout ----------

const LEAST_ROOM = 4; // px. The width of the letters changes a little from one system to another
const WIDTHS = [360, 375, 390, 412, 430, 600, 899, 900, 1024, 1199, 1200, 1280, 1366, 1439, 1440];

/** What is wrong around the brand: something is cut, leaves its zone or touches the label, or the band is not against the edges. */
const flawsOf = (page: Page) => panel(page).evaluate((zone, leastRoom) => {
  const flaws: string[] = [], sponsor = zone.querySelector<HTMLElement>("[data-sponsor]")!;
  const boxOf = (e: Element) => e.getBoundingClientRect();
  const linesOf = (e: Element) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    return [...range.getClientRects()];
  };
  if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  const outer = boxOf(zone), inner = boxOf(sponsor);
  if (sponsor.scrollWidth > sponsor.clientWidth) flaws.push("the zone is cut");
  if (inner.bottom > outer.bottom || inner.bottom > innerHeight && innerWidth < 900) flaws.push("the zone leaves the panel");
  for (const e of [...sponsor.querySelectorAll("svg"), ...sponsor.querySelectorAll("span, a")]) {
    for (const rect of e instanceof SVGElement ? [boxOf(e)] : linesOf(e)) {
      if (rect.left < inner.left || rect.right > inner.right + .1 || rect.top < inner.top - 1 || rect.bottom > inner.bottom + 1) flaws.push(`"${e.textContent}" leaves its zone`);
    }
  }
  const [words, label] = [...sponsor.children].filter((e) => !e.matches("svg, a"));
  const right = Math.max(...linesOf(words).map((rect) => rect.right)), isBeside = boxOf(label).top < boxOf(words).bottom;
  if (isBeside && linesOf(label)[0].left - right < leastRoom) flaws.push(`${(linesOf(label)[0].left - right).toFixed(1)} px before the label`);
  if (new Set(linesOf(label).map((rect) => Math.round(rect.top))).size !== 1) flaws.push("the label is on several lines");
  if (sponsor.dataset.sponsor === "recap") return flaws;
  if (!isBeside) flaws.push("the label is not next to the brand");
  if (Math.abs(inner.left - outer.left) > .1 || Math.abs(inner.right - outer.right) > .1) flaws.push(`from ${inner.left - outer.left} to ${outer.right - inner.right} px`);
  const bar = boxOf(zone.firstElementChild!);
  if (Math.abs(inner.top - bar.bottom) > .1) flaws.push(`${inner.top - bar.bottom} px under the bar`);
  return flaws;
}, LEAST_ROOM);

for (const state of ["sponsor-presented", "sponsor-win", "sponsor-win-next", "sponsor-break"]) {
  test(`layout from 360 to 1440 px: ${state}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // the positions are read at once
    await SPONSOR_STATES[state](page);
    await expectFontsLoaded(page);
    for (const width of WIDTHS) {
      for (const height of width < 900 ? [844] : [900, 680]) {
        await page.setViewportSize({ width, height });
        expect.soft(await flawsOf(page), `${width} x ${height}`).toEqual([]);
      }
    }
  });
}

for (const [title, first, recalled] of [
  ["after a right pick", "Australia", "You got it, +10 pts."],
  ["after a wrong pick", "France", "You picked France."],
  ["after no pick", null, "No pick from you."],
] as const) {
  test(`360 px: with an error on two lines, the panel fits in the room that the page keeps, ${title}`, async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 844 });
    const { room, jumpTo } = await openSynced(page, at(5));
    await joinAsLee(page);
    if (first) await pick(page, first);
    await jumpTo(at(18));
    await expect(lastResult(page)).toHaveText(`Q1 leader: Australia. ${recalled}`);
    await pick(page, "Ingles");
    await expectFontsLoaded(page);
    room.pickAnswer = "silent";
    const sent = room.picks.length;
    await option(page, "Mills").click();
    await expect.poll(() => room.picks.length).toBe(sent + 1);
    room.refuse("rate_limited", "player_ingles");
    await expect(pickStatus(page)).toHaveText(TEXTS.limit);
    await expect(lastResult(page)).toBeVisible();
    await expectBand(page, 18, "presented");
    await expect(panelTitle(page)).toBeVisible();
    // On some systems the letters are a little narrower, and the error fits on one line: with less room, it takes two everywhere.
    await pickStatus(page).evaluate((status) => { status.style.paddingRight = "24px"; });
    const { lines, kept } = await pickStatus(page).evaluate((status) => {
      const range = document.createRange();
      range.selectNodeContents(status.querySelector("span")!);
      return {
        lines: new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size,
        kept: [getComputedStyle(document.body).paddingBottom, getComputedStyle(document.documentElement).scrollPaddingBottom],
      };
    });
    expect(lines).toBe(2);
    expect(kept).toEqual(["320px", "320px"]);
    expect((await panel(page).boundingBox())!.height).toBeLessThanOrEqual(320);
  });
}

// ---------- Accessibility ----------

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const state of ["sponsor-presented", "sponsor-win", "sponsor-break"]) {
        test(`accessibility: ${state}`, async ({ page }) => {
          await SPONSOR_STATES[state](page);
          const shown = await panel(page).innerText();
          // The end of the transitions: axe reads the colours on screen.
          await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
          expect(await violationsOf(page)).toEqual([]);
          expect(await panel(page).innerText()).toBe(shown); // the state has not changed meanwhile
        });
      }
    });
  }
}
