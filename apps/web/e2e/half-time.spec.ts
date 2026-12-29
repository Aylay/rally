// The half-time: the result of the second prediction and its three players, then the third prediction before the match resumes.
import { SEED_EVENTS, deriveState } from "@rally/engine";
import { expect, test, type Page } from "@playwright/test";
import {
  TIMING, checkConsoleAfterEachTest, expectFontsLoaded, expectJoined, expectRejoining, expectScore, finalLabel, joinAsLee, lastResult, localClock,
  msBetween, notice, openLocal, openPage, openSynced, panel, panelTitle, panelTop, pick, pickStatus, score, violationsOf,
} from "./app";
import { BRONZE, H1, Q1 } from "./boardStates";
import { HALF_TIME_STATES, halfBand, openHalfTime, openTopScorerKnown } from "./halfTimeStates";
import { LEE, TEXTS } from "./panelStates";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const startOf = (sequence: number) => msBetween(1, sequence);
const REPAINT_MS = 200; // the shared clock is read again that often
const BRAND = "Cuppledown Coffee", FICTIONAL = "Fictional brand", QUESTION = "Who wins the bronze medal?", RESULT = "Top scorer: Ingles";

const barWidth = (page: Page) => panel(page).locator("[data-bar]").evaluate((bar) => parseFloat((bar as HTMLElement).style.width) / 100);
const gameClockOf = (sequence: number) => {
  const { period, gameClock } = deriveState(SEED_EVENTS, sequence);
  return `Q${period}${gameClock}`;
};

/** The three players, in order: the name, the points on screen, the mark, then the length of the bar and how it is filled. */
const raceOf = (page: Page) => panel(page).evaluate((zone) => {
  const probe = zone.appendChild(document.createElement("i"));
  const colorOf = (name: string) => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
  const colors = { fra: colorOf("--fra"), aus: colorOf("--aus") }, clear = colorOf("--on-panel");
  const race = [...zone.querySelectorAll("li")].map((li) => {
    const [mark, name, lane, points] = li.children, bar = lane.firstElementChild as HTMLElement;
    const { backgroundColor } = getComputedStyle(bar);
    const fill = Object.entries(colors).find(([, color]) => color === backgroundColor)?.[0] ?? (backgroundColor === "rgba(0, 0, 0, 0)" ? "empty" : backgroundColor);
    const tone = getComputedStyle(name).color === clear ? "clear" : "soft";
    const isHidden = [mark, lane, points.firstElementChild!].every((e) => e.getAttribute("aria-hidden") === "true");
    return [name.textContent, points.firstElementChild!.textContent, mark.getAttribute("data-mark") ?? "team",
      `${Math.round(bar.getBoundingClientRect().width / lane.getBoundingClientRect().width * 100)}% ${fill} ${tone}`, isHidden ? "" : "not hidden"].filter(Boolean).join(" ");
  });
  probe.remove();
  return race;
});
const raceWith = (marks: Partial<Record<"Ingles" | "Fournier" | "Mills", string>> = {}) => [
  `Ingles 12 ${marks.Ingles ?? "team"} 100% aus clear`,
  `Fournier 8 ${marks.Fournier ?? "team"} 67% empty soft`,
  `Mills 8 ${marks.Mills ?? "team"} 67% empty soft`,
];

/** The band with its exact text, labelled, outside of any link and of any announced zone. */
async function expectHalfBand(page: Page, activation: "presented" | "win") {
  await expect(page.locator("[data-sponsor]")).toHaveCount(1);
  await expect(halfBand(page)).toHaveAttribute("data-sponsor", `half-${activation}`);
  await expect(halfBand(page).locator("> *"))
    .toHaveText(["", "Half time presented by", activation === "win" ? `${BRAND}: great pick!` : BRAND, FICTIONAL]);
  await expect(halfBand(page).locator("b")).toHaveText(BRAND);
  await expect(halfBand(page).locator("> svg[aria-hidden=true]")).toBeVisible();
  await expect(page.locator("a [data-sponsor], [data-sponsor] a")).toHaveCount(0);
  await expect(page.locator(":is([role=status], [role=alert], [aria-live]) [data-sponsor]")).toHaveCount(0);
  await expect(page.locator("[role=status], [role=alert], [aria-live]").filter({ hasText: new RegExp(`${BRAND}|${FICTIONAL}`) })).toHaveCount(0);
}

/** The third prediction is open, with nothing about the one before. */
async function expectQuestion(page: Page) {
  await expect(panelTitle(page)).toHaveText(QUESTION);
  await expect(lastResult(page)).toHaveCount(0);
  await expect(page.locator("[data-sponsor]")).toHaveCount(0);
}

// ---------- When ----------

type Screen = { sequence: number; clock: string; title: string; top: string };
const question = (time: string) => ({ title: QUESTION, top: `Prediction 3 of 3Picks close in ${time}` });
const pause = (time: string) => ({ title: RESULT, top: `Next question in${time}` });
const locked = (n: number, title: string) => ({ title, top: `Prediction ${n} of 3Locked` });

const SCHEDULE: { ms: number; before: Screen; after: Screen }[] = [
  { ms: 45_000, before: { sequence: 30, clock: gameClockOf(30), ...locked(2, "Top scorer at half time?") }, after: { sequence: 31, clock: "Q200:00", ...pause("0:12") } },
  { ms: 46_500, before: { sequence: 31, clock: "Q200:00", ...pause("0:11") }, after: { sequence: 31, clock: "Half time0:15", ...pause("0:11") } },
  { ms: 57_000, before: { sequence: 31, clock: "Half time0:05", ...pause("0:01") }, after: { sequence: 32, clock: "Half time0:05", ...question("0:47") } },
  { ms: 61_500, before: { sequence: 32, clock: "Half time0:01", ...question("0:43") }, after: { sequence: 32, clock: "Q310:00", ...question("0:42") } },
  { ms: 63_000, before: { sequence: 32, clock: "Q310:00", ...question("0:41") }, after: { sequence: 33, clock: gameClockOf(33), ...question("0:41") } },
  { ms: 103_500, before: { sequence: 59, clock: gameClockOf(59), ...question("0:02") }, after: { sequence: 60, clock: gameClockOf(60), ...locked(3, QUESTION) } },
];

async function expectScreen(page: Page, { sequence, clock, title, top }: Screen) {
  await expect(page.locator(`[data-now="${sequence}"]`)).toBeVisible();
  await expect(score(page)).toContainText(clock);
  await expect(panelTitle(page)).toHaveText(title);
  await expect(panelTop(page)).toHaveText(top);
}

for (const { ms, before, after } of SCHEDULE) {
  test(`${ms / 1000} seconds after the start of the loop: just before, then just after`, async ({ page }) => {
    const { jumpToTime, run } = await openSynced(page, at(20), { clockError: 3_600_000 });
    await jumpToTime(ms - 1);
    await expectScreen(page, before);
    await run(REPAINT_MS);
    await expectScreen(page, after);
  });
}

test("the countdown of the first part goes from 0:12 to 0:01, and its bar follows the seconds", async ({ page }) => {
  const { jumpToTime } = await openSynced(page, at(20));
  for (let seconds = 12; seconds >= 1; seconds--) {
    await jumpToTime(startOf(32) - seconds * 1_000);
    await expect(panelTop(page)).toHaveText(`Next question in0:${String(seconds).padStart(2, "0")}`);
    expect(await barWidth(page)).toBeCloseTo(seconds / 12, 4);
  }
  await expect(panel(page).locator("[data-bar]")).toHaveCSS("transition-duration", "1s");
});

test("the time and the bar of the third prediction go on while the sequence 32 lasts", async ({ page }) => {
  const { jumpToTime } = await openSynced(page, at(20));
  for (const [ms, time] of [[57_000, "0:47"], [58_000, "0:46"], [59_500, "0:44"], [62_500, "0:41"], [63_000, "0:41"], [64_500, "0:39"]] as const) {
    await jumpToTime(ms);
    await expect(panelTop(page)).toContainText(time);
    expect(await barWidth(page)).toBeCloseTo((103_500 - ms) / 46_500, 4);
  }
});

test("a pick made during the half-time leaves and is saved", async ({ page }) => {
  const { room, jumpToTime } = await openSynced(page, at(20));
  await joinAsLee(page);
  await jumpToTime(58_000);
  await expect(score(page)).toContainText("Half time0:04");
  await pick(page, "France");
  await expect(pickStatus(page)).toHaveText(TEXTS.saved);
  expect(room.picks).toEqual([expect.objectContaining({ predictionId: BRONZE, choice: "team_fra", cycleIndex: 1 })]);
});

// ---------- The result ----------

for (const [title, choice, message, mark, activation] of [
  ["a right pick", "Ingles", "You got it: +10 pts. Equal 1st so far.", { Ingles: "check" }, "win"],
  ["a wrong pick", "Fournier", "You picked Fournier. Equal 2nd so far.", { Fournier: "cross" }, "presented"],
  ["no pick", null, "No pick from you this time.", {}, "presented"],
] as const) {
  test(`${title}: the message, my mark, the three totals and the sponsor, then nothing of it`, async ({ page }) => {
    const { jumpTo, jumpToTime } = await openHalfTime(page, choice, message);
    await expect(pickStatus(page).locator("b")).toHaveText(message.replace(/(Equal )?\d\w+ so far\.$/, "").trim());
    await expect.poll(() => raceOf(page)).toEqual(raceWith(mark));
    await expectHalfBand(page, activation);
    await expect(panel(page).getByRole("status")).toHaveCount(1);
    await expect(panel(page).getByRole("button")).toHaveCount(0);
    for (const ms of [startOf(32), 60_000, 62_000]) {
      await jumpToTime(ms);
      await expectQuestion(page);
    }
    for (const sequence of [33, 36, 37]) {
      await jumpTo(at(sequence));
      await expect(page.locator(`[data-now="${sequence}"]`)).toBeVisible();
      await expectQuestion(page);
    }
  });
}

test("a visitor, whose pick stays on this page", async ({ page }) => {
  const { jumpTo } = await openSynced(page, at(18));
  await pick(page, "Mills");
  await jumpTo(at(31));
  await expect(pickStatus(page)).toHaveText(/^You picked Mills\.( Equal)? \d\w\w so far\.$/);
  await expect.poll(() => raceOf(page)).toEqual(raceWith({ Mills: "cross" }));
  await expectHalfBand(page, "presented");
});

test("solo, without the room", async ({ page }) => {
  await HALF_TIME_STATES["half-solo"](page);
  await expect.poll(() => raceOf(page)).toEqual(raceWith({ Ingles: "check" }));
  await expectHalfBand(page, "win");
});

test("solo without a known rank: the result alone", async ({ page }) => {
  const { room, jumpTo } = await openSynced(page, at(18));
  room.sendPicked("Zed", H1);
  await pick(page, "Ingles");
  room.syncAnswer = "silent";
  await jumpTo(at(31));
  await expect(panelTitle(page)).toHaveText(RESULT);
  await expect(pickStatus(page)).toHaveText("You got it: +10 pts.");
});

test("for a screen reader: a list with the names and the points, and no countdown in the announced zone", async ({ page }) => {
  await HALF_TIME_STATES["half-hit"](page);
  await expect(panel(page).getByRole("list")).toMatchAriaSnapshot(`
    - list:
      - listitem: Ingles 12 pts
      - listitem: Fournier 8 pts
      - listitem: Mills 8 pts
  `);
  await expect(panel(page).locator("[role=status], [aria-live]")).toHaveCount(1);
  const changes = await pickStatus(page).evaluateHandle((status) => {
    const seen: string[] = [];
    new MutationObserver(() => seen.push(status.textContent!)).observe(status, { subtree: true, childList: true, characterData: true });
    return seen;
  });
  const before = await panelTop(page).textContent();
  await page.clock.runFor(4_000);
  await expect(panelTop(page)).not.toHaveText(before!);
  expect(await changes.jsonValue()).toEqual([]);
});

// ---------- What is not known yet ----------

test("after a reload: nothing is said about my pick, then all of it comes with the server", async ({ page }) => {
  const room = await openPage(page, at(31), { storage: LEE, door: "stuck" });
  await expectRejoining(page);
  await expect(panelTitle(page)).toHaveText(RESULT);
  await expect(pickStatus(page)).toHaveText("");
  await expect.poll(() => raceOf(page)).toEqual(raceWith());
  await expectHalfBand(page, "presented");
  room.savedPicks = { [H1]: "player_ingles" };
  room.knows({ Lee: room.savedPicks });
  room.unblock("open");
  await expectJoined(page);
  await expect(pickStatus(page)).toHaveText("You got it: +10 pts. Equal 1st so far.");
  await expect.poll(() => raceOf(page)).toEqual(raceWith({ Ingles: "check" }));
  await expectHalfBand(page, "win");
});

const VIEWPORTS = [{ width: 390, height: 844 }, { width: 1024, height: 768 }, { width: 1440, height: 800 }, { width: 1440, height: 900 }];

/** The panel, its content and each of its parts: from the top, in px, and the height. */
const boxesOf = (page: Page) => panel(page).evaluate((zone) => [zone, zone.lastElementChild!, ...zone.lastElementChild!.children].map((e) => {
  const { top, height } = e.getBoundingClientRect();
  return `${e.tagName} ${top.toFixed(1)} ${height.toFixed(1)}`;
}));

for (const viewport of VIEWPORTS) {
  test.describe(`${viewport.width} x ${viewport.height}`, () => {
    test.use({ viewport });

    for (const [title, others, message] of [
      ["alone", { Lee: { [H1]: "player_ingles", [Q1]: "team_aus" } }, /^You got it: \+10 pts\. \d\w\w so far\.$/],
      ["shared", { Lee: { [H1]: "player_ingles" } }, /^You got it: \+10 pts\. Equal \d\w\w so far\.$/],
    ] as const) {
      test(`my rank comes late, ${title}: nothing moves from the start of the pause to its end`, async ({ page }) => {
        const { room, jumpTo, run } = await openTopScorerKnown(page, "Ingles");
        room.syncAnswer = "silent";
        await expectFontsLoaded(page);
        await jumpTo(at(31));
        await expect(pickStatus(page)).toHaveText("You got it: +10 pts.");
        const boxes = await boxesOf(page);
        await run(2_000);
        await expect(pickStatus(page)).toHaveText("You got it: +10 pts.");
        expect(await boxesOf(page)).toEqual(boxes);
        room.knows(others);
        room.sendStandings();
        await expect(pickStatus(page)).toHaveText(message);
        expect(await boxesOf(page)).toEqual(boxes);
        await run(8_000);
        await expect(panelTop(page)).toHaveText(/0:02|0:01/);
        expect(await boxesOf(page)).toEqual(boxes);
      });
    }

    test("my picks come back late: nothing moves either", async ({ page }) => {
      const room = await openPage(page, at(31), { storage: LEE, door: "stuck" });
      await expectRejoining(page);
      await expectFontsLoaded(page);
      await expect(pickStatus(page)).toHaveText("");
      const boxes = await boxesOf(page);
      expect(boxes).toHaveLength(7);
      room.savedPicks = { [H1]: "player_mills" };
      room.knows({ Lee: room.savedPicks });
      room.unblock("open");
      await expectJoined(page);
      await expect(notice(page)).toHaveText(""); // its line, above the score, is gone
      await expect(pickStatus(page)).toHaveText(/^You picked Mills\. .+ so far\.$/);
      const heightsOf = (all: string[]) => all.map((box) => box.replace(/ [\d.-]+ /, " "));
      expect(heightsOf(await boxesOf(page))).toEqual(heightsOf(boxes));
    });
  });
}

// ---------- The campaign is off ----------

/** The campaign is data, inlined by the build: the page gets the same script, with the campaign off. */
async function switchCampaignOff(page: Page) {
  let switched = 0;
  await page.route("**/_next/static/**/*.js*", async (route) => {
    const response = await route.fetch(), body = await response.text();
    const changed = body.replace(/(id:"cuppledown-halftime",predictionId:"pred_h1_topscorer",isActive:)!0/, (_, start) => { switched += 1; return `${start}!1`; });
    await route.fulfill({ response, body: changed });
  });
  return () => expect(switched).toBeGreaterThan(0);
}

test("the campaign is off: no band, and the rest is the same", async ({ page, context }) => {
  const read = async (tab: Page) => ({ text: await panel(tab).locator("> :last-child > :not([data-sponsor])").allInnerTexts(), race: await raceOf(tab) });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await HALF_TIME_STATES["half-hit"](page);
  await expectHalfBand(page, "win");
  const withSponsor = await read(page);

  const other = await context.newPage();
  await other.emulateMedia({ reducedMotion: "reduce" });
  const expectSwitched = await switchCampaignOff(other);
  await HALF_TIME_STATES["half-hit"](other);
  expectSwitched();
  await expect(other.locator("[data-sponsor]")).toHaveCount(0);
  expect(await other.locator("body").innerText()).not.toContain(BRAND);
  expect(await read(other)).toEqual(withSponsor);
});

// ---------- Without a half-time ----------

for (const halfTimeMs of ["missing", 0] as const) {
  test(`half-time ${halfTimeMs}: the former screen`, async ({ page }) => {
    const { jumpTo } = await openSynced(page, at(18), { halfTimeMs });
    await joinAsLee(page);
    await pick(page, "Ingles");
    await jumpTo(at(31));
    await expect(panelTop(page)).toHaveText("Prediction 2 of 3Result");
    await expect(panelTitle(page)).toHaveText("Top scorer at half time?");
    await expect(pickStatus(page)).toHaveText("Ingles. You got it: +10 pts.");
    await expect(page.locator("[data-sponsor]")).toHaveAttribute("data-sponsor", "win");
    await expect(score(page)).toContainText("Q200:00");
    await jumpTo(at(32));
    await expect(panelTop(page)).toHaveText("Prediction 3 of 3Picks close in 0:42");
    await expect(lastResult(page)).toHaveText("Top scorer: Ingles. You got it, +10 pts.");
    await expect(page.locator("[data-sponsor]")).toHaveAttribute("data-sponsor", "win");
    await expect(score(page)).toContainText("Q310:00");
    expect(await barWidth(page)).toBe(1);
    await jumpTo(at(33));
    expect(await barWidth(page)).toBeCloseTo(27 / 28, 4);
    await expect(panelTop(page)).toContainText("0:41");
  });
}

// ---------- Layout ----------

const LEAST_ROOM = 4; // px. The width of the letters changes a little from one system to another
const WIDTHS = [360, 375, 390, 412, 430, 600, 899, 900, 1024, 1199, 1200, 1280, 1366, 1439, 1440];

const flawsOf = (page: Page) => panel(page).evaluate((zone, leastRoom) => {
  const flaws: string[] = [], outer = zone.getBoundingClientRect(), message = zone.querySelector("[role=status] > span")!;
  const linesOf = (e: Element) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    return [...range.getClientRects()];
  };
  if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  if (outer.bottom > innerHeight && innerWidth < 900) flaws.push("the panel leaves the screen");
  for (const e of zone.querySelectorAll<HTMLElement>("p, h2, li, span, b, svg")) {
    if (e.closest(".sr")) continue;
    const box = e.getBoundingClientRect(), name = `${e.tagName} "${e.textContent}"`;
    if (box.left < outer.left - 1 || box.right > outer.right + 1 || box.top < outer.top - 1 || box.bottom > outer.bottom + 1) flaws.push(`${name} leaves the panel`);
    if (!(e instanceof SVGElement) && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline") flaws.push(`${name} is cut`);
  }
  const linesIn = (e: Element) => new Set(linesOf(e).map((rect) => Math.round(rect.top))).size;
  if (linesIn(message) !== 1) flaws.push("the message is on several lines");
  if (linesIn(zone.querySelector("h2")!) !== 1) flaws.push("the title is on several lines");
  const [words, name, label] = zone.querySelectorAll("[data-sponsor] > span");
  const room = linesOf(label)[0].left - Math.max(...linesOf(words).map((rect) => rect.right));
  if (room < leastRoom) flaws.push(`${room.toFixed(1)} px before the label`);
  for (const e of [words, name, label]) if (linesIn(e) !== 1) flaws.push(`"${e.textContent}" is on several lines`);
  if (words.getBoundingClientRect().bottom > name.getBoundingClientRect().top + 1) flaws.push("the brand is not under the sentence");
  return flaws;
}, LEAST_ROOM);

for (const state of ["half-hit", "half-miss", "half-none"]) {
  test(`layout from 360 to 1440 px: ${state}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // the positions are read at once
    await HALF_TIME_STATES[state](page);
    await expectFontsLoaded(page);
    for (const width of WIDTHS) {
      for (const height of width < 900 ? [844] : [900, 680]) {
        await page.setViewportSize({ width, height });
        expect.soft(await flawsOf(page), `${width} x ${height}`).toEqual([]);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    expect((await panel(page).boundingBox())!.height).toBe(278);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const part of [halfBand(page), panelTop(page), panelTitle(page), ...await panel(page).getByRole("listitem").all(), pickStatus(page)]) {
      await expect(part).toBeInViewport({ ratio: 1 });
    }
  });
}

for (const [reducedMotion, moving] of [["no-preference", ["Ingles", "Fournier", "Mills"]], ["reduce", []]] as const) {
  test(`what moves during the first part, reduced motion "${reducedMotion}": ${moving.length ? "each bar once, and nothing else" : "nothing"}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    const { room, jumpTo, run } = await openTopScorerKnown(page, "Ingles");
    room.syncAnswer = "silent";
    await jumpTo(at(28));
    await expect(panelTop(page)).toContainText("Locked");
    await page.evaluate(() => {
      const moved: string[] = [];
      Object.assign(window, { moved });
      const zone = document.querySelector("section[aria-label=Prediction]")!;
      zone.addEventListener("animationstart", (e) => moved.push((e.target as Element).closest("li")!.children[1].textContent!));
      // The countdown is left out, but not when the movement is reduced.
      zone.addEventListener("transitionrun", (e) => {
        if (!(e.target as Element).matches("[data-bar]") || matchMedia("(prefers-reduced-motion: reduce)").matches) moved.push((e as TransitionEvent).propertyName);
      });
    });
    await jumpTo(at(31));
    await expect(panelTitle(page)).toHaveText(RESULT);
    room.knows({ Lee: { [H1]: "player_ingles" } });
    room.sendStandings();
    await expect(pickStatus(page)).toContainText("so far.");
    await run(5_000);
    expect(await page.evaluate(async () => {
      await new Promise((resolve) => { const channel = new MessageChannel(); channel.port1.onmessage = resolve; channel.port2.postMessage(0); });
      await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
      return (window as unknown as { moved: string[] }).moved;
    })).toEqual(moving);
  });
}

// ---------- Accessibility ----------

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const state of ["half-hit", "half-miss", "half-none", "half-question"]) {
        test(`accessibility: ${state}`, async ({ page }) => {
          await HALF_TIME_STATES[state](page);
          const title = await panelTitle(page).innerText();
          // The end of the transitions: axe reads the colours on screen.
          await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
          expect(await violationsOf(page)).toEqual([]);
          await expect(panelTitle(page)).toHaveText(title); // the state has not changed meanwhile
        });
      }
    });
  }
}

// ---------- The local replay ----------

test("the local replay: a whole loop, with its half-time", async ({ page }) => {
  const replay = await openLocal(page);
  await replay.playTo(17);
  await pick(page, "Ingles");
  await replay.playTo(31);
  await expectScreen(page, { sequence: 30, clock: gameClockOf(30), ...locked(2, "Top scorer at half time?") });
  await replay.untilMessage();
  // In an odd loop, two baskets of Ingles are first given to Mills.
  const first = { ...pause("0:12"), title: "Top scorer: Mills Provisional" };
  await expectScreen(page, { sequence: 31, clock: "Q200:00", ...first });
  await expect(pickStatus(page)).toHaveText("You picked Ingles. 4th so far.");
  await expectHalfBand(page, "presented");
  await replay.runInHalfTime(1_000);
  await expectScreen(page, { sequence: 31, clock: "Half time0:15", ...first, top: pause("0:11").top });
  await replay.runInHalfTime(3_700);
  await expectScreen(page, { sequence: 31, clock: "Half time0:12", ...pause("0:07"), title: `${RESULT} Provisional` });
  await expect(pickStatus(page)).toHaveText("Correction: two baskets go to Ingles, not Mills. You gain 10 pts.");
  await expect.poll(() => raceOf(page)).toEqual(raceWith({ Ingles: "check" }));
  await expectHalfBand(page, "presented"); // until the result is official
  await replay.runInHalfTime(6_100);
  await expectScreen(page, { sequence: 31, clock: "Half time0:06", ...pause("0:01"), title: `${RESULT} Official` });
  await expectHalfBand(page, "win");
  await replay.playTo(32);
  await expectScreen(page, { sequence: 31, clock: "Half time0:05", ...question("0:47") });
  await expectQuestion(page);
  await replay.untilMessage();
  await replay.runInHalfTime(1_400);
  await expectScreen(page, { sequence: 32, clock: "Half time0:03", ...question("0:45") });
  await pick(page, "France");
  await replay.runInHalfTime(2_600);
  await expectScreen(page, { sequence: 32, clock: "Q310:00", ...question("0:42") });
  await replay.playTo(33);
  await replay.untilMessage();
  await expectScreen(page, { sequence: 33, clock: gameClockOf(33), ...question("0:41") });
  await replay.playTo(73);
  await replay.untilMessage();
  await expectScore(page, 67, 59);
  await replay.playToBreak();
  await expect(finalLabel(page)).toBeVisible();
  await replay.playToNextLoop();
  await expect(localClock(page)).toHaveAttribute("data-loop", "2");
  expect(TIMING.halfTimeMs).toBe(15_000);
});
