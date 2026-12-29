// The score and the scoring plays.
import { SEED_EVENTS } from "@rally/engine";
import { expect, test, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectJoined, expectPoints, expectScore, openLocal, openSynced, plays, score, sharedLoop, standings, submitName,
} from "./app";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const POINTS: Record<string, number> = { shot_2pts: 2, shot_3pts: 3, free_throw: 1 };
const BASKETS = SEED_EVENTS.filter((event) => POINTS[event.type]);

/** The rows expected at a sequence, the latest first. The dash of the data is written as a comma. */
const rowsAt = (sequence: number, count: number) =>
  BASKETS.filter((event) => event.sequence <= sequence).reverse().slice(0, count).map((event) => [
    `Q${event.period} ${event.gameClock}`, event.teamId === "team_fra" ? "France" : "Australia",
    event.descriptionEn!.replace(" \u2014 ", ", "), `+${POINTS[event.type]}`,
  ]);

const rowsOf = (page: Page) => plays(page).getByRole("listitem").evaluateAll((rows) =>
  rows.map((row) => [...row.children].map((cell) => cell.textContent)));

test.describe("scoring plays", () => {
  for (const [width, count] of [[1199, 12], [1200, 7]] as const) {
    test.describe(`${width} px`, () => {
      test.use({ viewport: { width, height: 900 } });
      test(`the ${count} latest, the others neither shown nor read`, async ({ page }) => {
        const { jumpTo } = await openSynced(page, at(3));
        await expect.poll(() => rowsOf(page)).toEqual([["Q1 08:35", "Australia", "Kay, 2 pts", "+2"]]);
        await jumpTo(at(73));
        await expect(plays(page).getByRole("listitem")).toHaveCount(count);
        const rows = await rowsOf(page);
        expect(rows).toEqual(rowsAt(73, count));
        expect(rows[0]).toEqual(["Q4 00:25", "France", "Batum, free throw", "+1"]);
        expect(rows.at(-1)).toEqual(count === 12 ? ["Q4 06:16", "Australia", "Bogut, floater", "+2"]
          : ["Q4 03:30", "France", "Albicy, 3 pts", "+3"]);
        expect(await plays(page).innerText()).not.toContain(count === 12 ? "06:57" : "03:50"); // the next one
      });
    });
  }

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 } });
    test("the 63 baskets, without any dash, in rows of 36 px", async ({ page }) => {
      expect(BASKETS).toHaveLength(63);
      const app = await openSynced(page, at(BASKETS[11].sequence));
      const seen = new Set<string>();
      for (const last of [11, 23, 35, 47, 59, 62]) {
        const { sequence } = BASKETS[last];
        if (last > 11) await app.jumpTo(at(sequence));
        await expect.poll(() => rowsOf(page)).toEqual(rowsAt(sequence, 12));
        for (const row of await rowsOf(page)) seen.add(row.join("|"));
        expect(await page.locator("body").innerText()).not.toMatch(/[\u2013\u2014]/);
        const heights = await plays(page).getByRole("listitem").evaluateAll((rows) => rows.map((row) => row.getBoundingClientRect().height));
        expect(new Set(heights)).toEqual(new Set([36]));
      }
      expect(seen).toEqual(new Set(rowsAt(73, 63).map((row) => row.join("|"))));
    });
  });

  test("a long text goes on two lines and is not cut", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 844 });
    await openSynced(page, at(59));
    const row = plays(page).getByRole("listitem").first();
    const text = row.locator(":scope > span").nth(2);
    await text.evaluate((e) => { e.style.maxWidth = "100px"; e.textContent = "Dellavedova, three from the corner"; });
    const lines = await text.evaluate((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      return new Set([...range.getClientRects()].map((rect) => rect.top)).size;
    });
    expect(lines).toBeGreaterThanOrEqual(2);
    expect(await text.evaluate((e) => e.getBoundingClientRect().bottom <= e.parentElement!.getBoundingClientRect().bottom)).toBe(true);
  });
});

/** Everything that the score says, in the order of a screen reader. */
const expectWholeScore = (page: Page, text: string) =>
  expect.poll(async () => (await score(page).innerText()).replaceAll(/\s+/g, " ").trim()).toBe(text);

test.describe("last basket", () => {
  test("none before the first one, then the one of the match, on the side of its team, a free throw included", async ({ page }) => {
    const { jumpTo } = await openSynced(page, at(2));
    await expectWholeScore(page, "France 0 Australia 0 Q1 10:00 Scores level");
    await jumpTo(at(3));
    await expectWholeScore(page, "France 0 Australia 2 +2 Kay Q1 08:35 Australia by 2");
    await jumpTo(at(5));
    await expectWholeScore(page, "France 2 +2 Fournier Australia 5 Q1 07:45 Australia by 3");
    await jumpTo(at(8));
    await expectWholeScore(page, "France 4 Australia 8 +1 Mills Q1 05:31 Australia by 4");
    await jumpTo(at(55));
    await expectWholeScore(page, "France 46 +1 De Colo Australia 46 Q4 09:01 Scores level");
    await jumpTo(at(2, 2));
    await expectWholeScore(page, "France 0 Australia 0 Q1 10:00 Scores level");
  });

  test("at every event of a loop, only one, on the right side, with its points and its player", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { jumpTo, jumpToBreak } = await openSynced(page, at(1));
    /** The two sides: what follows the name and the points, and where these are. */
    const sidesOf = () => score(page).evaluate((zone) => [...zone.children].slice(0, 2).map((side) => {
      const [name, points, ...rest] = side.children;
      const places = [name, points].map((e) => { const { x, y, width, height } = e.getBoundingClientRect(); return [x, y, width, height].join(" "); });
      return { last: rest.map((e) => (e as HTMLElement).innerText.replaceAll(/\s+/g, " ")), places };
    }));
    const expectedAt = (sequence: number) => {
      const last = BASKETS.findLast((event) => event.sequence <= sequence);
      return ["team_fra", "team_aus"].map((team) => (last?.teamId === team
        ? [`+${POINTS[last.type]} ${last.descriptionEn!.split(" \u2014 ")[0]}`] : []));
    };
    const places = (await sidesOf()).map((side) => side.places);
    for (const { sequence } of SEED_EVENTS) {
      if (sequence > 1) await jumpTo(at(sequence));
      await expect(page.locator(`[data-now="${sequence}"]`)).toBeVisible();
      const sides = await sidesOf();
      expect(sides.map((side) => side.last), String(sequence)).toEqual(expectedAt(sequence));
      expect(sides.map((side) => side.places), String(sequence)).toEqual(places);
    }
    await jumpToBreak(1);
    expect((await sidesOf()).map((side) => side.last)).toEqual([["+1 Batum"], []]);
    await jumpTo(at(1, 2));
    await expect(sharedLoop(page, 2)).toBeVisible();
    expect((await sidesOf()).map((side) => side.last)).toEqual([[], []]);
  });

  test("not below 900 px", async ({ page }) => {
    await page.setViewportSize({ width: 899, height: 900 });
    await openSynced(page, at(8));
    await expectWholeScore(page, "France 4 Australia 8 Q1 05:31 Australia by 4");
    await page.setViewportSize({ width: 900, height: 900 });
    await expectWholeScore(page, "France 4 Australia 8 +1 Mills Q1 05:31 Australia by 4");
  });
});

test.describe("movement of the score", () => {
  /** Records the text of each element of the score whose animation starts, from the opening of the page. */
  async function watchMovements(page: Page) {
    await page.addInitScript(() => {
      const moved: string[] = [];
      Object.assign(window, { moved });
      document.addEventListener("animationstart", (e) => {
        const element = e.target as Element;
        if (element.closest("section[aria-label=Score]")) moved.push(element.textContent ?? "");
      }, true);
    });
  }
  /** What has moved, once the animations of the last render have had the time to start. */
  const movedOn = (page: Page) => page.evaluate(async () => {
    // Real frames: requestAnimationFrame belongs to the clock of the test.
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
    return (window as unknown as { moved: string[] }).moved;
  });

  test("none when the page opens on a basket, one when France scores, none with a new loop", async ({ page }) => {
    await watchMovements(page);
    const { jumpTo, run } = await openSynced(page, at(4)); // the local replay gives way to the shared clock
    await expectScore(page, 0, 5);
    expect(await movedOn(page)).toEqual([]);
    await jumpTo(at(5));
    await expectScore(page, 2, 5);
    const rising = score(page).getByText("2", { exact: true });
    await expect(rising).toHaveCSS("animation-duration", "0.32s");
    await expect(rising).toHaveCSS("animation-timing-function", "cubic-bezier(0.2, 0.8, 0.2, 1)");
    await expect.poll(() => movedOn(page)).toEqual(["2"]);
    await run(700); // the same basket
    expect(await movedOn(page)).toEqual(["2"]);
    await jumpTo(at(3, 2));
    await expect(sharedLoop(page, 2)).toBeVisible();
    await expectScore(page, 0, 2);
    expect(await movedOn(page)).toEqual(["2"]);
  });

  test("none when a tab catches up with the match", async ({ page }) => {
    await watchMovements(page);
    const { jumpTo } = await openSynced(page, at(4));
    await jumpTo(at(53));
    await expectScore(page, 42, 46);
    expect(await movedOn(page)).toEqual([]);
  });

  test("the local replay moves too", async ({ page }) => {
    await watchMovements(page);
    const replay = await openLocal(page);
    await replay.playTo(3);
    await replay.untilMessage();
    await expectScore(page, 0, 2);
    await expect.poll(() => movedOn(page)).toEqual(["2"]);
  });

  test("none with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await watchMovements(page);
    const { jumpTo } = await openSynced(page, at(4));
    await jumpTo(at(5));
    await expectScore(page, 2, 5);
    await expect(score(page).getByText("2", { exact: true })).toHaveCSS("animation-name", "none");
    expect(await movedOn(page)).toEqual([]);
  });
});

/** The boxes of the texts of a zone that overlap, or that are cut by their zone. */
const collisionsIn = (page: Page, selector: string) => page.locator(selector).evaluate((zone) => {
  const outer = zone.getBoundingClientRect();
  // The smallest elements that hold a text, and the blocks astride the seam with their background.
  const isBox = (e: Element) => getComputedStyle(e).position === "absolute";
  const boxes = [...zone.querySelectorAll("*")].filter((e) => {
    if (e.getBoundingClientRect().width === 0 || e.parentElement!.closest("p, h1, span") || isBox(e.parentElement!)) return false;
    return isBox(e) || e.matches("p, h1, span");
  }).flatMap((e) => (!isBox(e) && e.children.length > 0 ? [...e.children] : [e])).filter((e) => e.getBoundingClientRect().width > 0)
    .map((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      const box = e.getBoundingClientRect(), text = range.getBoundingClientRect();
      const isInline = !isBox(e) && getComputedStyle(e).display === "block"; // a block is wider than its text
      return { name: e.textContent!, left: isInline ? text.left : box.left, right: isInline ? text.right : box.right, top: box.top, bottom: box.bottom };
    });
  const found = boxes.flatMap((a, i) => boxes.slice(i + 1)
    .filter((b) => a.left < b.right - .5 && b.left < a.right - .5 && a.top < b.bottom - .5 && b.top < a.bottom - .5)
    .map((b) => `${a.name} / ${b.name}`));
  const cut = boxes.filter((b) => b.left < outer.left - .5 || b.right > outer.right + .5 || b.top < outer.top - .5).map((b) => `cut: ${b.name}`);
  return { count: boxes.length, problems: [...found, ...cut] };
});

for (const [width, height] of [[360, 844], [390, 844], [899, 900], [900, 900], [900, 680], [980, 900], [1024, 844], [1200, 900], [1440, 900], [1440, 680]]) {
  test.describe(`${width} x ${height}`, () => {
    test.use({ viewport: { width, height } });
    test("nothing overlaps in the header nor in the score, with the longest contents", async ({ page }) => {
      const isWide = width >= 900, name = "W".repeat(20);
      const { room, jumpTo } = await openSynced(page, at(51));
      await submitName(page, name);
      await expectJoined(page);
      // The longest rank: a full table, shown as it is.
      const others = Array.from({ length: 99 }, (_, i) => `1 P${i} 40`);
      room.send(standings(at(51), [...others, `100 ${name} 30`], { picks: { [name]: { pred_q1_leader: "team_aus" } } }));
      await expect(page.getByRole("banner").getByText("Rank 100")).toBeVisible();
      await expectPoints(page, 30);

      const check = async () => {
        expect(await collisionsIn(page, "header")).toEqual({ count: isWide ? 6 : 4, problems: [] });
        expect(await collisionsIn(page, "section[aria-label=Score]")).toEqual({ count: isWide ? 7 : 6, problems: [] });
      };
      await expectScore(page, 42, 46);
      await check(); // Dellavedova, the longest name
      await jumpTo(at(73));
      await expectScore(page, 67, 59);
      await check();

      const { scrollWidth, scoreHeight, digits } = await page.evaluate(() => {
        const zone = document.querySelector("section[aria-label=Score]")!;
        return {
          scrollWidth: document.documentElement.scrollWidth, scoreHeight: zone.getBoundingClientRect().height,
          digits: Math.max(...[...zone.querySelectorAll("*")].map((e) => parseFloat(getComputedStyle(e).fontSize))),
        };
      });
      expect(scrollWidth).toBe(width);
      expect([scoreHeight, digits]).toEqual(!isWide ? [150, 112] : height < 840 ? [160, 152] : [228, 218]);

      if (!isWide) return;
      const label = page.getByRole("banner").getByText(name);
      const lines = await label.evaluate((e) => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight));
      expect(Math.round(lines)).toBeLessThanOrEqual(2);
      expect(await label.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
    });
  });
}
