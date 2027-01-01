// The page of the campaign: the real numbers, its states, its links and its layout.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { GAME_PATH } from "../app/paths";
import { text } from "../app/texts";
import {
  checkConsoleAfterEachTest, expectFontsLoaded, expectJoined, joinAsLee, openCampaign, openSynced, panel, requestedHosts, savedPlayer, simulateStats, violationsOf,
  type StatsReply,
} from "./app";
import { CAMPAIGN_STATES, CAMPAIGN_TEXTS, campaignStatus, dayOf, dayRows, daysFrom, tiles } from "./campaignStates";

checkConsoleAfterEachTest();

const BRAND = "Cuppledown Coffee", FICTIONAL = "Fictional brand";
const METHOD = [1, 2, 3, 4, 5].map((n) => text(`campaign.method.${n}` as "campaign.method.1"));

/** Three numbers: what is shown, then its detail. */
async function expectTiles(page: Page, expected: [value: string, detail: string][]) {
  await expect(tiles(page)).toHaveCount(3);
  await expect(tiles(page).locator("dt")).toHaveText(["Views", "Pick rate", "Correct picks"]);
  await expect(tiles(page).locator("dd > b")).toHaveText(expected.map(([value]) => value));
  await expect(tiles(page).locator("dd > span")).toHaveText(expected.map(([, detail]) => detail));
}

async function expectRows(page: Page, rows: string[][]) {
  await expect(dayRows(page)).toHaveCount(rows.length);
  expect(await dayRows(page).evaluateAll((all) => all.map((row) => [...row.children].map((cell) => cell.textContent)))).toEqual(rows);
}

/** A message, the method, and no number. */
async function expectMessage(page: Page, message: string) {
  await expect(campaignStatus(page)).toHaveText(message);
  await expect(page.locator("dl, table")).toHaveCount(0);
  await expect(page.getByRole("listitem")).toHaveText(METHOD);
}

// ---------- States ----------

test("the numbers: the totals, then the latest day first", async ({ page }) => {
  const countRequests = await openCampaign(page, { days: [
    dayOf("2027-01-05", 1000, 100, 60, 20), dayOf("2027-01-07", 200, 40, 24, 9), dayOf("2027-01-06", 34, 0, 0, 0), dayOf("2027-01-08"),
  ] });
  await expectTiles(page, [["1,234", "Times the prediction was seen"], ["60%", "84 picks from 140 player views"], ["35%", "29 of 84 picks"]]);
  await expect(page.getByRole("columnheader")).toHaveText(["Day", "Views", "Pick rate", "Correct picks"]);
  await expect(page.getByRole("rowheader")).toHaveCount(3);
  await expectRows(page, [
    ["Thu 7 Jan 2027", "200", "60%", "38%"],
    ["Wed 6 Jan 2027", "34", "No players", "No picks"],
    ["Tue 5 Jan 2027", "1,000", "60%", "33%"],
  ]);
  await expect(page.getByRole("listitem")).toHaveText(METHOD);
  await expect(campaignStatus(page)).toHaveCount(1);
  await expect(campaignStatus(page)).toHaveText("");
  expect((await campaignStatus(page).evaluate((e) => e.getBoundingClientRect().height))).toBe(0);
  await page.clock.runFor(60_000);
  expect(countRequests()).toBe(1);
});

test("loading, then the numbers are unavailable after 8 seconds", async ({ page }) => {
  await openCampaign(page, "silent");
  await expectMessage(page, CAMPAIGN_TEXTS.loading);
  await page.clock.runFor(7_999);
  await expectMessage(page, CAMPAIGN_TEXTS.loading);
  await page.clock.runFor(1);
  await expectMessage(page, CAMPAIGN_TEXTS.error);
});

const VALID = dayOf("2027-01-07", 3, 2, 1, 1);
const without = (name: keyof typeof VALID) => Object.fromEntries(Object.entries(VALID).filter(([key]) => key !== name));
const UNREADABLE: Record<string, StatsReply> = {
  "not JSON": { body: "{" }, "null": { body: "null" }, "a list": { body: "[]" }, "no days": { body: "{}" },
  "days that are not a list": { body: '{"days":{}}' },
  "a day that is null": { days: [VALID, null] },
  "a day without a date": { days: [without("day")] },
  "a day that is not a date": { days: [{ ...VALID, day: "today" }] },
  "a date with a time": { days: [{ ...VALID, day: "2027-01-07T00:00:00Z" }] },
  "a month that does not exist": { days: [{ ...VALID, day: "2027-13-01" }] },
  "a day that does not exist": { days: [{ ...VALID, day: "2027-02-30" }] },
  "a missing number": { days: [without("entries")] },
  "a negative number": { days: [{ ...VALID, views: -1 }] },
  "a number that is not whole": { days: [{ ...VALID, players: 1.5 }] },
  "a number as text": { days: [{ ...VALID, correct: "1" }] },
};
for (const [title, reply] of Object.entries({ "no network": "network", "a failure of the server": "status-500", ...UNREADABLE } as Record<string, StatsReply>)) {
  test(`unavailable: ${title}`, async ({ page }) => {
    await openCampaign(page, reply);
    await expectMessage(page, CAMPAIGN_TEXTS.error);
  });
}

for (const [title, days] of [["no day", []], ["only days at zero", [dayOf("2027-01-06"), dayOf("2027-01-07")]]] as const) {
  test(`no views yet: ${title}`, async ({ page }) => {
    await openCampaign(page, { days: [...days] });
    await expectMessage(page, CAMPAIGN_TEXTS.empty);
  });
}

// ---------- Numbers ----------

for (const [title, numbers, expected] of [
  ["no player", [12, 0, 0, 0], [["12"], ["No players", "0 picks from 0 player views"], ["No picks", "0 of 0 picks"]]],
  ["no pick", [12, 3, 0, 0], [["12"], ["0%", "0 picks from 3 player views"], ["No picks", "0 of 0 picks"]]],
  ["one of each", [1, 1, 1, 1], [["1"], ["100%", "1 pick from 1 player view"], ["100%", "1 of 1 pick"]]],
  ["rounded down", [9, 1000, 334, 1], [["9"], ["33%", "334 picks from 1,000 player views"], ["0%", "1 of 334 picks"]]],
  ["rounded up at a half", [9, 200, 1, 0], [["9"], ["1%", "1 pick from 200 player views"], ["0%", "0 of 1 pick"]]],
  ["millions", [1234567, 3000, 2000, 1000], [["1,234,567"], ["67%", "2,000 picks from 3,000 player views"], ["50%", "1,000 of 2,000 picks"]]],
] as const) {
  test(`numbers: ${title}`, async ({ page }) => {
    await openCampaign(page, { days: [dayOf("2027-01-07", ...numbers)] });
    await expectTiles(page, expected.map(([value, detail]) => [value, detail ?? "Times the prediction was seen"]));
  });
}

test("the 30 latest days are listed, all of them are counted", async ({ page }) => {
  const days = daysFrom(33, (i) => [i + 1, 0, 0, 0]);
  await openCampaign(page, { days: [...days.slice(10), ...days.slice(0, 10)] }); // in no order
  await expect(tiles(page).locator("b").first()).toHaveText("561");
  await expect(dayRows(page)).toHaveCount(30);
  expect(await dayRows(page).locator("td:nth-child(2)").allTextContents()).toEqual(Array.from({ length: 30 }, (_, i) => String(33 - i)));
  await expect(dayRows(page).first().locator("th")).toHaveText("Tue 2 Feb 2027");
});

for (const timezoneId of ["America/Los_Angeles", "Pacific/Auckland"]) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });
    test("the dates are in UTC", async ({ page }) => {
      const dates = ["2027-12-31", "2027-09-05", "2027-03-28", "2027-01-01"];
      await openCampaign(page, { days: dates.map((day) => dayOf(day, 1)) });
      await expect(page.getByRole("rowheader")).toHaveText(["Fri 31 Dec 2027", "Sun 5 Sep 2027", "Sun 28 Mar 2027", "Fri 1 Jan 2027"]);
    });
  });
}

// ---------- Links, hosts and storage ----------

/** Everything that the site keeps in the browser. */
const keptBy = async (page: Page) => ({
  ...await page.evaluate(async () => ({
    session: Object.keys(sessionStorage), local: Object.keys(localStorage), cookie: document.cookie,
    databases: (await indexedDB.databases()).length, caches: (await caches.keys()).length,
  })),
  cookies: await page.context().cookies(),
});
const NOTHING = { session: [], local: [], cookie: "", databases: 0, caches: 0, cookies: [] };

/** Follows a link, and checks that it loads the page again: with the router, the game would forget the saved player. */
async function follow(page: Page, link: Locator, address: string) {
  await page.evaluate(() => { (window as unknown as { isSamePage: boolean }).isSamePage = true; });
  await link.click();
  await expect(page).toHaveURL(address);
  await page.waitForLoadState();
  expect(await page.evaluate(() => "isSamePage" in window)).toBe(false);
}

test("there and back from the footer: a player leaves the room, and gets their nickname back", async ({ page }) => {
  const { room } = await openSynced(page, { loop: 1, sequence: 5 });
  await simulateStats(page, { days: [dayOf("2027-01-07", 3, 2, 1, 1)] });
  await joinAsLee(page);
  const player = await savedPlayer(page);
  expect([...requestedHosts()].sort()).toEqual(["anchor.test", "localhost"]);

  await follow(page, page.getByRole("contentinfo").getByRole("link", { name: "Campaign results" }), "/campaign");
  await expect(tiles(page)).toHaveCount(3);
  await expect.poll(() => room.closedByPage).toBe(1);
  expect(await savedPlayer(page)).toEqual(player);
  expect(await keptBy(page)).toEqual({ ...NOTHING, session: ["rally.player"], local: ["rally.nickname"] });

  await follow(page, page.getByRole("contentinfo").getByRole("link", { name: "Back to the game" }), GAME_PATH);
  await expectJoined(page);
  expect(room.joins.map(({ name, token }) => ({ name, token }))).toEqual([player, player]);
  expect(await keptBy(page)).toEqual({ ...NOTHING, session: ["rally.player"], local: ["rally.nickname"] });
});

test("there from the break, and back from the header", async ({ page }) => {
  const { room, jumpToBreak } = await openSynced(page, { loop: 1, sequence: 40 });
  await simulateStats(page, { days: [] });
  await joinAsLee(page);
  await jumpToBreak(1);
  await follow(page, panel(page).getByRole("link", { name: "Campaign results" }), "/campaign");
  await expect(campaignStatus(page)).toHaveText(CAMPAIGN_TEXTS.empty);
  for (const name of ["Back to the game", "Rally"]) {
    await follow(page, page.getByRole("banner").getByRole("link", { name }), GAME_PATH);
    await expectJoined(page);
    await page.goto("/campaign");
  }
  expect(new Set(room.joins.map(({ token }) => token)).size).toBe(1);
});

test("the page only calls the site and the address of the numbers, and keeps nothing", async ({ page }) => {
  await CAMPAIGN_STATES["campaign-numbers"](page);
  await expectFontsLoaded(page);
  await page.waitForLoadState("networkidle");
  expect([...requestedHosts()].sort()).toEqual(["localhost", "stats.test"]);
  expect(await keptBy(page)).toEqual(NOTHING);
});

test("the links, their names and their addresses", async ({ page }) => {
  await CAMPAIGN_STATES["campaign-numbers"](page);
  const linksOf = (role: "banner" | "contentinfo") => page.getByRole(role).getByRole("link")
    .evaluateAll((links) => links.map((link) => [link.textContent, link.getAttribute("href")]));
  expect(await linksOf("banner")).toEqual([["Rally", "/basketball/replay"], ["Back to the game", "/basketball/replay"]]);
  expect(await linksOf("contentinfo")).toEqual([
    ["All sports", "/"],
    ["Back to the game", "/basketball/replay"],
    ["Lucas Attali (on lucas-attali.me)", "https://lucas-attali.me/en"],
    ["How it works (on lucas-attali.me)", "https://lucas-attali.me/en/projets/rally/write-up"],
  ]);
  await expect(page.getByRole("link")).toHaveCount(6);
  await expect(page.getByRole("banner").getByText("Replay", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Campaign results");
});

for (const state of ["campaign-numbers", "campaign-empty", "campaign-error", "campaign-loading"]) {
  test(`the brand is next to its label, and is not a link: ${state}`, async ({ page }) => {
    await CAMPAIGN_STATES[state](page);
    const zone = page.locator("[data-sponsor]");
    await expect(zone).toHaveCount(1);
    await expect(zone.locator("> *")).toHaveText(["", BRAND, FICTIONAL]);
    await expect(zone.locator("> svg[aria-hidden=true]")).toBeVisible();
    await expect(page.getByText(`${BRAND} is a made-up coffee roaster.`)).toBeVisible();
    await expect(page.locator("a").filter({ hasText: BRAND })).toHaveCount(0);
    await expect(page.locator("[data-sponsor] a")).toHaveCount(0);
  });
}

// ---------- Layout ----------

const LEAST_ROOM = 4; // px. The width of the letters changes a little from one system to another
const WIDTHS = [360, 375, 390, 412, 430, 600, 768, 899, 900, 988, 1024, 1099, 1100, 1200, 1440];

/** What is cut, goes past the screen, or is too close to what is next to it. */
const flawsOf = (page: Page) => page.evaluate((leastRoom) => {
  const flaws: string[] = [];
  if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  /** The lines of the text of an element, without what only a screen reader reads. */
  const boxes = (e: Element) => {
    const rects: DOMRect[] = [], texts = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      if (texts.currentNode.parentElement!.closest(".sr")) continue;
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      rects.push(...range.getClientRects());
    }
    return rects;
  };
  const isSameLine = (a: DOMRect, b: DOMRect) => Math.abs(a.top + a.bottom - b.top - b.bottom) < Math.min(a.height, b.height);
  for (const e of document.querySelectorAll<HTMLElement>("body *:not(.sr, svg *, script, next-route-announcer)")) {
    if (e.clientWidth > 0 && e.scrollWidth > e.clientWidth) flaws.push(`"${e.textContent}" is cut`);
    if (![...e.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim())) continue;
    for (const rect of boxes(e)) if (rect.left < 0 || rect.right > innerWidth) flaws.push(`"${e.textContent}" leaves the screen`);
  }
  const rows = [...document.querySelectorAll("tr, dl > div, header, footer, [data-sponsor], section > div")];
  for (const row of rows) {
    const items = [...row.querySelectorAll("th, td, dt, b, span:not(.sr), a, h2")].filter((e) => !e.querySelector("a, b, span:not(.sr)"));
    const rects = items.flatMap((e) => boxes(e).map((rect) => ({ e, rect })));
    for (const a of rects) for (const b of rects) {
      if (a.e === b.e || a.rect.left > b.rect.left || !isSameLine(a.rect, b.rect)) continue;
      const room = b.rect.left - a.rect.right;
      // The columns of the table share the width by themselves: their texts wrap, and never overlap.
      if (room < (row.matches("tr") ? 0 : leastRoom) && !(a.e.closest("p") && b.e.closest("p"))) flaws.push(`${room.toFixed(1)} px between "${a.e.textContent}" and "${b.e.textContent}"`);
    }
  }
  return flaws;
}, LEAST_ROOM);

for (const state of Object.keys(CAMPAIGN_STATES)) {
  test(`layout from 360 to 1440 px: ${state}`, async ({ page }) => {
    await CAMPAIGN_STATES[state](page);
    await expectFontsLoaded(page);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      expect.soft(await flawsOf(page), `${width} px`).toEqual([]);
      const { bottom, kept } = await page.evaluate(() => ({
        bottom: document.querySelector("footer")!.getBoundingClientRect().bottom + scrollY - document.documentElement.scrollHeight,
        kept: [getComputedStyle(document.body).paddingBottom, getComputedStyle(document.documentElement).scrollPaddingBottom],
      }));
      expect.soft(Math.abs(bottom), `${width} px, under the footer`).toBeLessThan(1);
      expect.soft(kept).toEqual(["0px", "auto"]); // no room for a prediction
      const [columns, method] = await Promise.all(["main > :last-child", "main > :last-child > :last-child"]
        .map(async (zone) => (await page.locator(zone).boundingBox())!));
      const isBeside = width >= 900 && await page.locator("table").count() > 0;
      expect.soft(method.width === columns.width, `${width} px, the method on the whole width`).toBe(!isBeside);
    }
  });
}

for (const state of ["campaign-no-players", "campaign-no-picks"]) {
  test(`900 px: the three details are on the same line, ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 844 });
    await CAMPAIGN_STATES[state](page);
    await expectFontsLoaded(page);
    await expect(tiles(page).locator("b").last()).toHaveText("No picks");
    const tops = await tiles(page).locator("dd > span").evaluateAll((details) => details.map((e) => e.getBoundingClientRect().top));
    expect(tops).toHaveLength(3);
    for (const top of tops) expect(top).toBeCloseTo(tops[0], 1);
  });
}

// ---------- Accessibility ----------

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const state of ["campaign-numbers", "campaign-no-players", "campaign-empty", "campaign-error"]) {
        test(`accessibility: ${state}`, async ({ page }) => {
          await CAMPAIGN_STATES[state](page);
          const shown = await page.locator("main").innerText();
          expect(await violationsOf(page)).toEqual([]);
          expect(await page.locator("main").innerText()).toBe(shown); // the state has not changed meanwhile
        });
      }
    });
  }
}

// ---------- The HTML of the server ----------

test.describe("the HTML of the server", () => {
  test.use({ javaScriptEnabled: false });

  /** Every tag that a browser tab or a shared link reads, by name. */
  const tagsOf = async (page: Page, address: string) => {
    await page.goto(address);
    return page.evaluate(() => ({
      title: [document.title],
      ...Object.fromEntries(Object.entries(Object.groupBy(
        [...document.head.querySelectorAll("meta")].filter((tag) => /^(description|og:|twitter:)/.test(tag.getAttribute("property") ?? tag.name)),
        (tag) => tag.getAttribute("property") ?? tag.name,
      )).map(([name, tags]) => [name, tags!.map((tag) => tag.content)])),
    } as Record<string, string[]>));
  };

  test("the title, the description and the address of the page, and the rest as on the home page", async ({ page }) => {
    const title = ["Rally: campaign results"];
    const description = ["Real numbers from a made-up sponsor: views, pick rate and correct picks for one Rally prediction."];
    const home = await tagsOf(page, "/"), campaign = await tagsOf(page, "/campaign");
    expect(Object.keys(home).length).toBeGreaterThan(15);
    expect(campaign).toEqual({
      ...home, title, description, "og:title": title, "og:description": description, "twitter:title": title, "twitter:description": description,
      "og:url": ["https://rally.lucas-attali.me/campaign"],
    });
  });
});
