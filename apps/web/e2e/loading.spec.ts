// Before the match: what each zone shows until the first answer about the shared clock, and how it ends.
import { loopMsOf } from "@rally/engine";
import { expect, test, type Page } from "@playwright/test";
import {
  TIMING,
  checkConsoleAfterEachTest, countAttempts, expectCanJoin, expectScore, leaderboard, line, loadingMain, localClock, nameField, notice,
  noticesSeen, openLocal, openPage, panel, panelTitle, panelTop, pickStatus, plays, score, sharedLoop, standingRows,
} from "./app";
import { GAME_PATH } from "../app/paths";
import { LEE } from "./panelStates";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const LOCAL_REPLAY = "Playing a local replay. Not synced with other visitors.";
const LOOP_MS = loopMsOf(TIMING); // of the shared clock

const textOf = async (page: Page, selector: string) => (await page.locator(selector).innerText()).replaceAll(/\s+/g, " ").trim();

/** Everything on the page, zone by zone. */
async function expectLoading(page: Page) {
  await expect(loadingMain(page)).toBeVisible();
  const isWide = page.viewportSize()!.width >= 900;
  expect(await textOf(page, "header")).toBe(`Rally Replay${isWide ? " France v Australia, 2019 bronze medal game" : ""}`);
  await expect(notice(page)).toBeAttached();
  await expect(notice(page)).toHaveText("");
  await expect(score(page)).toHaveText("FranceAustralia");

  await expect(line(page).getByRole("paragraph")).toHaveText("Loading the game.");
  await expect(line(page).locator("[data-quarter]")).toHaveText(["Q1", "Q2", "Q3", "Q4"]);
  for (const quarter of await line(page).locator("[data-quarter] > span").all()) await expect(quarter).toBeVisible();
  await expect(line(page).locator("[data-now], [data-lock], [data-lead], [data-mark], path")).toHaveCount(0);
  const { width } = page.viewportSize()!, gutter = isWide ? 40 : 16;
  for (const side of ["France ahead", "Australia ahead"]) {
    const box = (await line(page).getByText(side).boundingBox())!;
    expect(box.x + box.width).toBeCloseTo(width - gutter, 0);
  }
  const windows = line(page).locator("[data-window]");
  await expect(windows).toHaveText(["Q1 leader", "Top scorer", "Bronze medal"]);
  for (const window of await windows.all()) await expect(window).toHaveCSS("color", "rgb(70, 85, 78)"); // none is in progress

  await expect(panelTop(page)).toHaveText("Replay");
  await expect(panelTitle(page)).toHaveText("Syncing to the game…");
  await expect(panelTitle(page)).toBeInViewport({ ratio: 1 });
  await expect(panel(page).getByText("Everyone sees the same second.")).toBeInViewport({ ratio: 1 });
  await expect(panel(page).getByRole("button")).toHaveCount(0);
  await expect(panel(page).locator("[data-bar]")).toHaveCount(0);
  await expect(pickStatus(page)).toHaveText("");

  await expect(leaderboard(page)).toHaveText("LeaderboardThe leaderboard will show up here.");
  await expect(standingRows(page)).toHaveCount(0);
  await expect(nameField(page)).toHaveCount(0);
  await expect(plays(page)).toHaveText("Scoring playsLatest firstScoring plays will show up here.");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Syncing to the game…", "Leaderboard", "Scoring plays"]);

  // No other figure: neither a score, nor a time, a rank or points.
  expect((await page.locator("body").innerText()).replaceAll(/Q[1-4]\b|\b2019\b/g, "")).not.toMatch(/\d/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
}

for (const viewport of [{ width: 360, height: 844 }, { width: 390, height: 844 }, { width: 900, height: 900 }, { width: 1440, height: 900 }]) {
  test.describe(`${viewport.width} px`, () => {
    test.use({ viewport });

    test.describe("without JavaScript", () => {
      test.use({ javaScriptEnabled: false });
      test("the HTML of the server shows it", async ({ page }) => {
        await page.goto(GAME_PATH);
        await expectLoading(page);
      });
    });

    for (const [who, storage] of [["a visitor", undefined], ["a player who comes back", LEE]] as const) {
      test(`the page shows it until the first answer, for ${who}`, async ({ page }) => {
        const room = await openPage(page, START, { anchor: ["silent"], storage });
        await expect.poll(() => countAttempts(page, "fetch")).toBe(1);
        await expectLoading(page);
        await page.clock.runFor(4999); // the local replay would be at the fourth event
        await expectLoading(page);
        expect(new Set(await noticesSeen(page))).toEqual(new Set([""]));
        expect(room.connections).toBe(0);
      });
    }
  });
}

// ---------- The end of the loading ----------

type Places = Record<"clock" | "title" | "header" | "score" | "drawing" | "track", string>;
type Seen = { places: Places[]; moved: string[] };
declare const window: Window & typeof globalThis & { seen: Seen };

/** Records, at every change of the page, where the four zones of the top are, and what starts to move. To call before the page opens. */
async function watchTop(page: Page) {
  await page.addInitScript(() => {
    window.seen = { places: [], moved: [] };
    const record = () => {
      if (document.readyState === "loading") return;
      const clock = document.querySelector("main")!.getAttribute("data-clock")!;
      const place = (e: Element) => {
        const { x, y, width, height } = e.getBoundingClientRect();
        return [x, y, width, height].map((n) => Math.round(n * 10) / 10).join(" ");
      };
      const [score, line] = document.querySelectorAll("main > section");
      const [drawing, track] = line.querySelectorAll(":scope > div");
      // The width of the title depends on its font, which can come later.
      const places = { clock, title: place(document.querySelector("h1")!).split(" ").slice(0, 2).join(" "), header: place(document.querySelector("header")!), score: place(score), drawing: place(drawing), track: place(track) };
      if (JSON.stringify(places) !== JSON.stringify(window.seen.places.at(-1))) window.seen.places.push(places);
    };
    document.addEventListener("DOMContentLoaded", record);
    new MutationObserver(record).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    for (const type of ["animationstart", "transitionrun"]) {
      document.addEventListener(type, (e) => window.seen.moved.push(`${type} ${(e.target as Element).outerHTML.slice(0, 80)}`), true);
    }
  });
  return async () => {
    // Real time: the timers of the page belong to the clock of the test.
    await page.evaluate(async () => { for (let i = 0; i < 2; i++) await document.body.animate([], 20).finished; });
    return page.evaluate(() => window.seen);
  };
}

const ENDS = {
  "the clock": { replies: ["ok"], ms: 0, clock: "shared" },
  "a failure": { replies: ["network"], ms: 0, clock: "local" },
  "the time limit of 5 seconds": { replies: ["silent"], ms: 5000, clock: "local" },
} as const;

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe(`the end, ${viewport.width} px`, () => {
    test.use({ viewport });
    for (const [title, { replies, ms, clock }] of Object.entries(ENDS)) {
      test(`${title}: nothing is animated, and the top of the page keeps its place`, async ({ page }) => {
        const seenSoFar = await watchTop(page);
        await openPage(page, START, { anchor: [...replies] });
        await expect.poll(() => countAttempts(page, "fetch")).toBe(1);
        if (ms) {
          await expectLoading(page);
          await page.clock.runFor(ms);
        }
        if (clock === "shared") {
          await expect(sharedLoop(page, 1)).toBeVisible();
          await expectScore(page, 2, 5);
          await expectCanJoin(page);
        } else {
          await expect(localClock(page)).toBeVisible();
          await expect(notice(page)).toHaveText(LOCAL_REPLAY);
          await expect(line(page).locator('[data-now="1"]')).toBeVisible();
          await expectScore(page, 0, 0);
        }
        const { places, moved } = await seenSoFar();
        expect(moved).toEqual([]);
        expect(places.map((place) => place.clock)).toEqual(["loading", clock]);
        const [before, after] = places.map((place): Places => ({ ...place, clock: "" }));
        if (clock === "shared" || viewport.width >= 900) return expect(after).toEqual(before);

        // On a phone, the message pushes the page by its own height. Nothing else changes.
        const height = (await notice(page).boundingBox())!.height;
        const pushed = (place: string, dy: number, dh: number) => {
          const [x, y, w, h] = place.split(" ").map(Number);
          return [x, Math.round((y + dy) * 10) / 10, w, Math.round((h + dh) * 10) / 10].join(" ");
        };
        expect(after).toEqual({
          ...before, header: pushed(before.header, 0, height),
          ...Object.fromEntries((["score", "drawing", "track"] as const).map((zone) => [zone, pushed(before[zone], height, 0)])),
        });
      });
    }
  });
}

// ---------- The local replay ----------

test("the local replay starts at the first event, in every loop, and a loop lasts as long as the shared one", async ({ page }) => {
  await page.addInitScript(() => {
    const clocks: string[] = [];
    Object.assign(window, { clocks });
    new MutationObserver(() => {
      const main = document.querySelector("main"), now = main?.querySelector("[data-now]")?.getAttribute("data-now");
      if (!now) return;
      const text = `${main!.getAttribute("data-loop")}/${now} ${main!.querySelector("section")!.textContent!.match(/Q\d\d\d:\d\d|Final\d\d:\d\d/)}`;
      if (text !== clocks.at(-1)) clocks.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  const replay = await openLocal(page);
  const now = () => page.evaluate(() => Date.now());
  const expectStart = async (loop: number) => {
    await expect(localClock(page)).toHaveAttribute("data-loop", String(loop));
    await expect(line(page).locator('[data-now="1"]')).toBeVisible();
    await expect(score(page).getByText("10:00", { exact: true })).toBeVisible();
    await expect(page.getByText("Waiting for the first basket.")).toBeVisible();
  };
  await expectStart(1);
  let start = await now();
  for (const loop of [2, 3]) {
    await replay.playTo(73);
    await replay.playToBreak();
    await replay.playToNextLoop();
    await expectStart(loop);
    expect(await now() - start).toBe(LOOP_MS);
    start = await now();
  }
  const clocks = await page.evaluate(() => (window as unknown as { clocks: string[] }).clocks);
  expect(clocks.filter((text) => text.includes("/1 "))).toEqual(["1/1 Q110:00", "2/1 Q110:00", "3/1 Q110:00"]);
  expect(clocks.filter((text) => text.endsWith("Q100:00"))).toEqual(["1/16 Q100:00", "2/16 Q100:00"]);
  expect(clocks.filter((text) => text.includes("/0 "))).toEqual([]);
});
