// The messages about the connection: their symbol, their place, and when they come. And the form while the first connection opens.
import { expect, test, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectCanJoin, expectConnecting, expectFontsLoaded, expectJoined, expectPoints, expectRejoining, expectRetryAfter, joinAsLee,
  leaderboard, notice, noticesSeen, openPage, openSynced, sharedLoop, standingRows, untilRejoining,
} from "./app";
import { NOTICE_STATES, NOTICE_TEXTS, openRanked } from "./noticeStates";
import { LEE } from "./panelStates";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const { rejoining: REJOINING, reconnecting: RECONNECTING, "solo-offline": SOLO } = NOTICE_TEXTS;
const PHONE = { width: 390, height: 844 }, DESKTOP = { width: 1440, height: 900 };

for (const [state, open] of Object.entries(NOTICE_STATES)) {
  test(`${state}: its symbol and its text, which is not an error`, async ({ page }) => {
    await open(page);
    await expect(notice(page)).toHaveText(NOTICE_TEXTS[state]);
    const symbols = notice(page).locator("svg");
    await expect(symbols).toHaveCount(1);
    await expect(symbols).toBeVisible();
    await expect(symbols).toHaveAttribute("aria-hidden", "true");
    await expect(symbols).toHaveAttribute("data-mark", state === "reconnecting" ? "alert" : "info");
    // The bar of the "!" is above its dot, the one of the "i" below.
    const [first, second] = (await symbols.locator("path").getAttribute("d"))!.match(/v[\d.]+/g)!.map((v) => Number(v.slice(1)));
    expect(first > second).toBe(state === "reconnecting");
    await expect(notice(page)).toHaveCSS("color", "rgb(13, 27, 22)");
    await expect(symbols).toHaveCSS("stroke", "rgb(13, 27, 22)");
    await expect(page.locator("[role=status]").filter({ hasText: NOTICE_TEXTS[state] })).toHaveCount(1);
    await expect(page.getByRole("banner").getByText("Replay", { exact: true })).toBeVisible();
    await expect(page.getByText("France v Australia, 2019 bronze medal game")).toHaveCount(0);
  });
}

// ---------- When ----------

test("getting my spot back: nothing for 400 ms after the loading", async ({ page }) => {
  await openPage(page, START, { storage: LEE, door: "stuck" });
  await untilRejoining(page);
  await page.clock.runFor(399);
  await expect(notice(page)).toHaveText("");
  await page.clock.runFor(1);
  await expect(notice(page)).toHaveText(REJOINING);
  expect((await noticesSeen(page)).filter(Boolean)).toEqual([REJOINING]);
});

test("getting my spot back: the message about the cut stays for 400 ms, and each one is said once", async ({ page }) => {
  const { room } = await openSynced(page, START);
  await joinAsLee(page);
  room.joinAnswer = "silent";
  // The same element from the beginning: a screen reader hears its changes.
  const zone = await notice(page).elementHandle();
  await room.cutConnection();
  await expect(notice(page)).toHaveText(RECONNECTING); // at once
  await expectRetryAfter(page, "socket", 2000);
  await untilRejoining(page);
  await page.clock.runFor(399);
  await expect(notice(page)).toHaveText(RECONNECTING);
  await page.clock.runFor(1);
  await expect(notice(page)).toHaveText(REJOINING);
  room.sendJoined("Lee");
  await expectJoined(page);
  await expect(notice(page)).toHaveText("");
  expect((await noticesSeen(page)).filter(Boolean)).toEqual([RECONNECTING, REJOINING]);
  expect(await zone!.evaluate((e) => e.isConnected && e.getAttribute("role") === "status")).toBe(true);
});

test("a quick return after a cut goes from the cut to nothing", async ({ page }) => {
  const { room } = await openSynced(page, START);
  await joinAsLee(page);
  await room.cutConnection();
  await expect(notice(page)).toHaveText(RECONNECTING);
  await expectRetryAfter(page, "socket", 2000);
  await expectJoined(page);
  await expect(notice(page)).toHaveText("");
  await page.clock.runFor(1000);
  expect((await noticesSeen(page)).filter(Boolean)).toEqual([RECONNECTING]);
});

// ---------- The page does not move ----------

/** Records where the zones are, at every change of the page, down to the top of the leaderboard. The first record is the one of the call. */
async function watchPlaces(page: Page) {
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { places: seen });
    const record = () => {
      const zones = [...document.querySelectorAll("h1, header, main, main > section, section[aria-labelledby=board-title]")];
      const places = zones.map((e) => { const { x, y } = e.getBoundingClientRect(); return `${e.tagName} ${Math.round(x)} ${Math.round(y)}`; }).join(", ");
      if (places !== seen.at(-1)) seen.push(places);
    };
    record();
    new MutationObserver(record).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  return () => page.evaluate(() => (window as unknown as { places: string[] }).places);
}

test.describe("1440 px", () => {
  test.use({ viewport: DESKTOP });
  test("the page never moves, whatever the message", async ({ page }) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 40 });
    await joinAsLee(page);
    await expectPoints(page, 0);
    const placesSeen = await watchPlaces(page);
    room.door = "refused";
    await room.cutConnection();
    for (const delay of [2000, 4000, 8000, 15000]) await expectRetryAfter(page, "socket", delay);
    await expect(notice(page)).toHaveText(SOLO);
    room.door = "open";
    room.joinAnswer = "silent";
    await expectRetryAfter(page, "socket", 60_000);
    await expect.poll(() => room.joins.length).toBe(2);
    await expectRejoining(page);
    room.sendJoined("Lee");
    await expectJoined(page);
    await expect(notice(page)).toHaveText("");
    expect(await placesSeen()).toHaveLength(1);
  });
});

test.describe("390 px", () => {
  test.use({ viewport: PHONE });

  test("a return in less than 400 ms after the loading moves nothing", async ({ page }) => {
    const room = await openPage(page, START, { storage: LEE, door: "stuck" });
    await untilRejoining(page);
    const placesSeen = await watchPlaces(page);
    await page.clock.runFor(399);
    room.unblock("open");
    await expectJoined(page);
    await page.clock.runFor(350); // the same event
    expect(await placesSeen()).toHaveLength(1);
    expect((await noticesSeen(page)).filter(Boolean)).toEqual([]);
  });

  test("after a cut, a quick return moves the page twice: the message comes, then goes", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    await page.evaluate(() => scrollTo(0, 0)); // the focus of the nickname field has scrolled the page
    const placesSeen = await watchPlaces(page);
    await room.cutConnection();
    await expectRetryAfter(page, "socket", 2000);
    await expectJoined(page);
    await expect(notice(page)).toHaveText("");
    const tops = (await placesSeen()).map((places) => places.match(/MAIN \d+ (\d+)/)![1]);
    expect(tops.filter((top, i) => top !== tops[i - 1])).toEqual(["48", "84", "48"]);
  });
});

// ---------- Place ----------

const LEAST_ROOM = 4; // px. The width of the letters changes a little from one system to another

/** What is wrong around the message, once it says `text`: it touches something, it is cut, or it has less than 4 px left. */
const flawsOf = (page: Page, text: string) => page.evaluate(([shown, leastRoom]) => {
  const flaws: string[] = [], isWide = innerWidth >= 900;
  const header = document.querySelector("header")!, zone = header.querySelector("[role=status]")!, label = zone.querySelector("span")!;
  label.textContent = shown;
  const boxOf = (e: Element) => e.getBoundingClientRect();
  const linesOf = (e: Element) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    return [...range.getClientRects()];
  };
  const countLines = () => new Set(linesOf(label).map((rect) => Math.round(rect.top))).size;
  if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  if (countLines() > 2) flaws.push(`${countLines()} lines`);

  const inside = boxOf(zone), right = Math.max(...linesOf(label).map((rect) => rect.right));
  if (right > inside.right) flaws.push("the text leaves its zone");
  const top = Math.min(...linesOf(label).map((rect) => rect.top)), bottom = Math.max(...linesOf(label).map((rect) => rect.bottom));
  const me = header.querySelector(":scope > p:last-child")!, replay = header.querySelector("h1 + span")!;
  const parts = [...me.children].filter((e) => boxOf(e).width > 0);
  if (parts.length !== (isWide ? 3 : 2)) flaws.push(`${parts.length} parts on my side`);
  const starts = parts.flatMap((e) => linesOf(e).map((rect) => rect.left));

  for (const e of [header.querySelector("h1")!, replay]) {
    const { paddingLeft, borderLeftWidth } = getComputedStyle(e), edges = 2 * (parseFloat(paddingLeft) + parseFloat(borderLeftWidth));
    if (linesOf(e)[0].width + edges > boxOf(e).width + .5) flaws.push(`"${e.textContent}" is squeezed`);
  }

  if (isWide) {
    if (Math.min(...starts) - Math.max(right, inside.right) < leastRoom) flaws.push(`${(Math.min(...starts) - right).toFixed(1)} px before my name`);
    if (boxOf(zone.querySelector("svg")!).left - boxOf(replay).right < leastRoom) flaws.push("it touches the label of the replay");
    if (top < boxOf(header).top || bottom > boxOf(header).bottom) flaws.push("it leaves the header");
    if (boxOf(header).height !== (innerHeight <= 840 ? 52 : 60)) flaws.push(`the header is ${boxOf(header).height} px high`);
    const name = parts[0];
    if (new Set(linesOf(name).map((rect) => Math.round(rect.top))).size > 2) flaws.push("my name is on more than 2 lines");
    if (name.scrollWidth > name.clientWidth) flaws.push("my name is cut");
  } else {
    if (inside.left !== 0 || inside.right !== innerWidth || inside.top !== 48) flaws.push(`it is at ${inside.left}, ${inside.top}, ${inside.right}`);
    if (Math.abs(boxOf(document.querySelector("main")!).top - inside.bottom) > .1) flaws.push("it does not push the page");
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--court)";
    if (getComputedStyle(zone).backgroundColor !== getComputedStyle(probe).color) flaws.push("it is not on its background");
    probe.remove();
    const lefts = parts.map((e) => boxOf(e).left);
    if (Math.min(...lefts) - boxOf(replay).right < leastRoom) flaws.push("my side touches the label of the replay");
    if (Math.max(...parts.map((e) => boxOf(e).bottom)) > inside.top) flaws.push("it touches my side");
  }
  // With 4 px less, it would still be on two lines at most.
  (label as HTMLElement).style.width = `${boxOf(label).width - leastRoom}px`;
  if (countLines() > 2) flaws.push("two lines are barely enough");
  (label as HTMLElement).style.width = "";
  return flaws;
}, [text, LEAST_ROOM] as const);

for (const [width, height] of [[360, 844], [390, 844], [899, 900], [900, 900], [900, 680], [1200, 900], [1440, 900]]) {
  test(`place of each message next to the longest name and a rank of three digits, ${width} x ${height} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { room } = await openRanked(page);
    await expectFontsLoaded(page);
    room.door = "stuck";
    await room.cutConnection();
    await expect(notice(page)).toHaveText(RECONNECTING);
    await page.evaluate(() => scrollTo(0, 0)); // the focus of the nickname field has scrolled the page
    for (const text of Object.values(NOTICE_TEXTS)) expect.soft(await flawsOf(page, text), text).toEqual([]);
  });
}

// ---------- The first connection ----------

for (const viewport of [PHONE, { width: 1024, height: 900 }, DESKTOP]) {
  test(`the leaderboard keeps its place when the connection opens, ${viewport.width} px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const room = await openPage(page, START, { door: "stuck" });
    await expect(sharedLoop(page, 1)).toBeVisible();
    await expectConnecting(page);
    await expect(standingRows(page)).toHaveCount(4);
    const placesOf = () => leaderboard(page).evaluate((zone) => [zone, ...zone.querySelectorAll("h2, form, input, button, li:nth-child(-n + 4)")]
      .map((e) => { const { x, y, width } = e.getBoundingClientRect(); return `${e.tagName} ${x} ${y} ${width}`; }));
    const before = await placesOf();
    expect(before).toHaveLength(9);
    room.unblock("open");
    await expectCanJoin(page);
    await expect(standingRows(page)).toHaveCount(5); // Zed, below me
    expect(await placesOf()).toEqual(before);
  });
}
