// What the page says of a result that may still change: provisional, corrected, then official. The messages come from the script.
import { feedOf, type FeedMessage, type FeedSend } from "@rally/engine";
import { expect, test, type Page } from "@playwright/test";
import { matchOf } from "../app/match";
import {
  TIMING, checkConsoleAfterEachTest, expectFontsLoaded, expectJoined, expectMarks, expectStandings, joinAsLee, lastResult, leaderboard, line, loadingMain,
  notice, openLocal, openPage, openSynced, panel, panelTitle, panelTop, pick, pickStatus, plays, recapLines, score, sharedLoop, submitName,
  type Choices,
} from "./app";
import { BRONZE, H1, LONG, Q1, picksOf } from "./boardStates";
import {
  CORRECTED_AT, CORRECTION, GAIN, HIT, LOSE, OFFICIAL_AT, WAITING_TITLE, isEvent, openFeed, openFeedPicked, openTopScorerFeed, plannedAt, startOf,
} from "./feedStates";
import { PICK_IDS, halfBand, type Pick } from "./halfTimeStates";
import { LEE } from "./panelStates";

checkConsoleAfterEachTest();

const REPAINT_MS = 200; // the shared clock is read again that often
const NONE = "No pick from you this time.", SAME = "Your points don't change.";
const NEXT_AT = startOf(32); // the third question opens
const at = (sequence: number, loop = 1) => ({ loop, sequence });
const allOf = (loop: number) => feedOf(loop, TIMING).map(({ message }) => message);

/** Next to the title of the leaderboard. The first text is not announced, the second one is. */
const boardNote = (page: Page) => leaderboard(page).locator("p").first();
const provisionalMarks = (page: Page) => page.locator("[data-provisional]");
const windowMark = (page: Page, id: string) => line(page).locator(`[data-window=${id}] [data-mark]`);
const traces = (page: Page) => plays(page).getByText(/^Corrected, was/);

/** Lee comes back in the middle of a loop, with picks that the server knows. `isKnown`: it has given them back. */
async function openBack(page: Page, { loop = 1, ms, picks, others = {}, isKnown = true }:
{ loop?: number; ms: number; picks: Choices; others?: Record<string, Choices>; isKnown?: boolean }) {
  const room = await openPage(page, at(1, loop), { isFeedOn: true, openedAt: ms, storage: LEE, door: "stuck" });
  await expect(sharedLoop(page, loop)).toBeVisible();
  room.savedPicks = picks;
  room.knows({ Lee: picks, ...others });
  if (!isKnown) return room;
  room.unblock("open");
  await expectJoined(page);
  await room.handled();
  return room;
}

// ---------- The half-time of an odd loop ----------

/** From now on, how many times the status of the panel changes. */
async function countAnnouncements(page: Page) {
  await pickStatus(page).evaluate((status) => {
    const counter = Object.assign(window, { announced: 0 });
    new MutationObserver(() => { counter.announced += 1; }).observe(status, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { announced: number }).announced);
}

for (const [choice, before, after] of [
  ["Mills", `${HIT} Equal 1st so far.`, LOSE],
  ["Ingles", "You picked Ingles. Equal 4th so far.", GAIN],
  ["Fournier", "You picked Fournier. Equal 4th so far.", `${CORRECTION} ${SAME}`],
  [null, NONE, `${CORRECTION} ${NONE}`],
] as [Pick | null, string, string][]) {
  test(`odd loop, ${choice ?? "a visitor without a pick"}: provisional, corrected, then official`, async ({ page }) => {
    const { runToTime } = choice ? await openTopScorerFeed(page, choice) : await openFeed(page, 18);
    await runToTime(startOf(31) + 1_000);
    await expect(panelTitle(page)).toHaveText("Top scorer: Mills Provisional");
    await expect(pickStatus(page)).toHaveText(before);
    await expect(boardNote(page)).toHaveText("Provisional points");
    await runToTime(CORRECTED_AT - 1);
    await expect(pickStatus(page)).toHaveText(before);
    await expect(provisionalMarks(page)).not.toHaveCount(0);

    await runToTime(CORRECTED_AT);
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Provisional");
    await expect(pickStatus(page)).toHaveText(after);
    await expect(boardNote(page)).toHaveText("Points corrected");
    const announced = await countAnnouncements(page);

    await runToTime(OFFICIAL_AT - 1);
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Provisional");
    await expect(page.getByText("great pick!")).toHaveCount(0);
    await runToTime(OFFICIAL_AT);
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Official");
    await expect(halfBand(page)).toHaveAttribute("data-sponsor", choice === "Ingles" ? "half-win" : "half-presented");
    await expect(page.getByText("great pick!")).toHaveCount(choice === "Ingles" ? 1 : 0);
    await expect(provisionalMarks(page)).toHaveCount(0);
    await runToTime(NEXT_AT - 1);
    await expect(pickStatus(page)).toHaveText(after);
    await expect(boardNote(page)).toHaveText("Points corrected");
    expect(await announced()).toBe(0);

    await runToTime(NEXT_AT + REPAINT_MS);
    await expect(panelTitle(page)).toHaveText("Who wins the bronze medal?");
    await expect(pickStatus(page)).toHaveText("All picks stay hidden until they close.");
    await expect(boardNote(page)).toHaveText("This loop");
  });
}

for (const [label, picks, message] of [["Mills", { [H1]: PICK_IDS.Mills }, LOSE], ["Ingles", { [H1]: PICK_IDS.Ingles }, GAIN]] as const) {
  test(`opened at 52 seconds, ${label}: nothing about my pick until it is known, then the same message and the same note`, async ({ page }) => {
    const room = await openBack(page, { ms: 52_000, picks, isKnown: false });
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Provisional");
    await expect(pickStatus(page)).toHaveText("");
    await expect(boardNote(page)).toHaveText("Points corrected");
    const height = await contentHeight(page);
    room.unblock("open");
    await expectJoined(page);
    await expect(pickStatus(page)).toHaveText(message);
    await expect(boardNote(page)).toHaveText("Points corrected");
    expect(await contentHeight(page)).toBe(height);
  });
}

test("opened at 52 seconds, a visitor: the same message and the same note", async ({ page }) => {
  await openFeed(page, 31, 1, { openedAt: 52_000 });
  await expect(pickStatus(page)).toHaveText(`${CORRECTION} ${NONE}`);
  await expect(boardNote(page)).toHaveText("Points corrected");
});

/** Every text of the page, one element at a time, and the number of provisional marks, from the start. */
async function watchTexts(page: Page) {
  await page.addInitScript(() => {
    const texts = new Set<string>();
    Object.assign(window, { texts });
    const read = (root: Element | Document) => {
      for (const e of root.querySelectorAll("p, h2, span, b, svg")) {
        if (e.hasAttribute("data-provisional")) texts.add("data-provisional");
        for (const text of [e.textContent, e.getAttribute("aria-label")]) if (text) texts.add(text);
      }
    };
    new MutationObserver(() => read(document)).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  return () => page.evaluate(() => [...(window as unknown as { texts: Set<string> }).texts]);
}

test("even loop: no correction at half time", async ({ page }) => {
  const textsOf = await watchTexts(page);
  const { runToTime } = await openFeedPicked(page, { sequence: 18, loop: 2, id: H1, label: "Ingles", choice: PICK_IDS.Ingles });
  await runToTime(startOf(31) + 1_000, 2);
  await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Provisional");
  await expect(boardNote(page)).toHaveText("Provisional points");
  await runToTime(OFFICIAL_AT - 1, 2);
  await expect(page.getByText("great pick!")).toHaveCount(0);
  await runToTime(OFFICIAL_AT, 2);
  await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Official");
  await expect(page.getByText("great pick!")).toBeVisible();
  await expect(boardNote(page)).toHaveText("This loop");
  await runToTime(NEXT_AT - 1, 2);
  await expect(pickStatus(page)).toHaveText(new RegExp(`^${HIT.replace("+", "\\+")} (Equal )?\\w+ so far\\.$`));
  const texts = (await textsOf()).join("\n");
  expect(texts).toContain("Provisional");
  expect(texts).not.toMatch(/Correction:|Points corrected|You (gain|lose)/);
});

test("the server answers late: each mark stays the one of its points, and dashed, even once the result is official", async ({ page }) => {
  const { room, runToTime } = await openTopScorerFeed(page, "Mills", {}, { Zed: { [H1]: PICK_IDS.Ingles } });
  await runToTime(startOf(31) + 2_000);
  const before = ["1 Chalk 10", "1 Flip 10", "1 Lee 10", "1 Rebel 10", "5 Zed 0"];
  const marks = { Lee: "none correct~ toCome", Zed: "none missed~ toCome", Chalk: "missed correct~ toCome", Rebel: "correct missed~ toCome" } as const;
  await expectStandings(page, before);
  await expectMarks(page, marks);
  room.syncAnswer = "silent";
  for (const time of [CORRECTED_AT, OFFICIAL_AT - 1, OFFICIAL_AT + 200]) {
    await runToTime(time);
    await expectStandings(page, before);
    await expectMarks(page, marks);
  }
  await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Official");
  room.knows({ Lee: { [H1]: PICK_IDS.Mills }, Zed: { [H1]: PICK_IDS.Ingles } });
  room.sendStandings();
  await expectMarks(page, { Lee: "none missed toCome", Zed: "none correct toCome", Chalk: "missed missed toCome", Rebel: "correct missed toCome" });
});

// ---------- The first quarter and the end ----------

test("the first quarter: dashed in the recall, on the track and in the leaderboard, then solid", async ({ page }) => {
  const { runToTime } = await openFeedPicked(page, { sequence: 5, id: Q1, label: "Australia", choice: "team_aus" });
  await expect(boardNote(page)).toHaveText("This loop");
  await runToTime(startOf(16) + 700);
  await expect(panelTop(page)).toHaveText("Prediction 1 of 3Provisional");
  await expect(boardNote(page)).toHaveText("Provisional points");
  for (const time of [startOf(17) + 700, startOf(22) - 1]) {
    await runToTime(time);
    await expect(lastResult(page)).toHaveText("Q1 leader: Australia. You got it, +10 pts.");
    await expect(lastResult(page).locator("[data-mark=correct][data-provisional]")).toBeVisible();
    await expect(windowMark(page, Q1)).toHaveAttribute("data-provisional", "");
    await expectMarks(page, { Lee: "correct~ toCome toCome", Chalk: "missed~ toCome toCome", Zed: "none toCome toCome" });
    await expect(boardNote(page)).toHaveText("Provisional points");
  }
  await runToTime(startOf(22)); // official: 9 seconds after the result, when the recall ends
  await expect(windowMark(page, Q1)).toBeVisible();
  await expect(provisionalMarks(page)).toHaveCount(0);
  await expectMarks(page, { Lee: "correct toCome toCome", Chalk: "missed toCome toCome" });
  await expect(boardNote(page)).toHaveText("This loop");
  await runToTime(startOf(22) + REPAINT_MS);
  await expect(lastResult(page)).toHaveCount(0);
});

const ALL = picksOf("team_aus", PICK_IDS.Ingles, "team_fra");
const END_AT = startOf(74), END_OFFICIAL_AT = startOf(72) + 9_000;
for (const [title, picks, others, soFar, finished] of [
  ["alone", ALL, {}, "Full time. 1st so far.", "Full time. You finished 1st."],
  ["with someone else", ALL, { Zed: ALL }, "Full time. Equal 1st so far.", "Full time. You finished equal 1st."],
  ["without a pick", {}, {}, WAITING_TITLE, "Full time. France win bronze."],
] as const) {
  test(`the end, ${title}: my rank so far, then the final one`, async ({ page }) => {
    const room = await openBack(page, { ms: END_AT + 1_000, picks, others });
    await expect(panelTitle(page)).toHaveText(soFar);
    await expect(boardNote(page)).toHaveText("Provisional points");
    const mark = recapLines(page).last().locator("[data-mark]"), isPicked = Object.keys(picks).length > 0;
    if (isPicked) await expect(mark).toHaveAttribute("aria-label", "Correct, provisional");
    else await expect(mark).toHaveAttribute("aria-label", "No pick");
    await page.clock.runFor(END_OFFICIAL_AT - END_AT - 1_000 - 1);
    room.time = END_OFFICIAL_AT;
    await expect(panelTitle(page)).toHaveText(soFar);
    await page.clock.runFor(1);
    room.receiveFeed();
    await expect(panelTitle(page)).toHaveText(finished);
    await expect(provisionalMarks(page)).toHaveCount(0);
    if (isPicked) await expect(mark).toHaveAttribute("aria-label", "Correct");
    await expect(boardNote(page)).toHaveText("This loop");
  });
}

test("the end, while my rank is not known: the title waits, then says it", async ({ page }) => {
  const { room, runToTime } = await openFeedPicked(page, { sequence: 58, id: BRONZE, label: "France", choice: "team_fra" });
  await runToTime(startOf(72));
  room.syncAnswer = "silent";
  await runToTime(END_AT + 1_000);
  await expect(panelTitle(page)).toHaveText(WAITING_TITLE);
  room.knows({ Lee: { [BRONZE]: "team_fra" } });
  room.sendStandings();
  await expect(panelTitle(page)).toHaveText("Full time. 2nd so far.");
});

// ---------- A corrected basket ----------

const LOOP = 2; // the basket 44 is given with 2 points instead of 3
const WRONG_AT = plannedAt("event#044#1", LOOP), FIXED_AT = plannedAt("event#044#2", LOOP), SHOWN_MS = 4_500;
const CORRECTED = "Score corrected";
const GAP = /^(France by \d+|Australia by \d+|Scores level)$/;
const gapLine = (page: Page) => score(page).locator("> p");
const isCorrection = ({ message }: FeedSend) => isEvent({ message } as FeedSend, 44) && message.kind === "event" && message.rev === 2;

test("a wrong value: the score says that it is corrected, for 4.5 seconds, and the list until the next loop", async ({ page }) => {
  const { runToTime } = await openFeed(page, 43, LOOP);
  await runToTime(WRONG_AT + 100, LOOP);
  const row = plays(page).getByRole("listitem").filter({ hasText: "Q3 04:46" });
  await expect(row).toContainText("Batum, 2 pts+2");
  await runToTime(FIXED_AT - 1, LOOP);
  await expect(gapLine(page)).toHaveText(GAP);
  await expect(traces(page)).toHaveCount(0);
  await runToTime(FIXED_AT, LOOP);
  await expect(gapLine(page)).toHaveText(CORRECTED);
  await expect(row).toContainText("Batum, 3 pts Corrected, was 2 pts+3");
  await runToTime(FIXED_AT + SHOWN_MS - 1, LOOP);
  await expect(gapLine(page)).toHaveText(CORRECTED);
  await runToTime(FIXED_AT + SHOWN_MS, LOOP);
  await expect(gapLine(page)).toHaveText(GAP);
  await expect(traces(page)).toHaveCount(1);
  await runToTime(startOf(48), LOOP + 1); // a list that has the basket 44 again
  await expect(row).toContainText("Batum, 3 pts+3");
  await expect(plays(page).getByText("Corrected, was 2 pts")).toHaveCount(0);
});

test("a correction that never comes: the page completes it 3 seconds late, and says so for the 1.5 seconds left", async ({ page }) => {
  const { runToTime } = await openFeed(page, 43, LOOP, { feedDelay: (send) => (isCorrection(send) ? null : 0) });
  await runToTime(FIXED_AT + 3_000 - 1, LOOP);
  await expect(gapLine(page)).toHaveText(GAP);
  await runToTime(FIXED_AT + 3_000, LOOP);
  await expect(gapLine(page)).toHaveText(CORRECTED);
  await runToTime(FIXED_AT + SHOWN_MS - 1, LOOP);
  await expect(gapLine(page)).toHaveText(CORRECTED);
  await runToTime(FIXED_AT + SHOWN_MS, LOOP);
  await expect(gapLine(page)).toHaveText(GAP);
});

for (const [late, isShown] of [[SHOWN_MS - 1_000, true], [SHOWN_MS + 1, false]] as const) {
  test(`opened ${late} ms after the correction: ${isShown ? "only for the time that is left" : "nothing in the score"}, and the trace`, async ({ page }) => {
    const textsOf = await watchTexts(page);
    const { runToTime } = await openFeed(page, 50, LOOP, { openedAt: FIXED_AT + late });
    await expect(traces(page)).toHaveText(["Corrected, was 2 pts"]);
    await expect(gapLine(page)).toHaveText(isShown ? CORRECTED : GAP);
    await runToTime(FIXED_AT + SHOWN_MS + 500, LOOP);
    await expect(gapLine(page)).toHaveText(GAP);
    expect((await textsOf()).includes(CORRECTED)).toBe(isShown);
  });
}

test("a wrong player: a trace on the two baskets, and nothing in the score", async ({ page }) => {
  const textsOf = await watchTexts(page);
  const { runToTime } = await openFeed(page, 28);
  await runToTime(CORRECTED_AT - 1);
  await expect(plays(page).getByText("Mills, 2 pts")).toHaveCount(2);
  await expect(traces(page)).toHaveCount(0);
  await runToTime(CORRECTED_AT);
  await expect(traces(page)).toHaveText(["Corrected, was Mills", "Corrected, was Mills"]);
  await expect(plays(page).getByRole("listitem").nth(0)).toContainText("Ingles, 2 pts Corrected, was Mills");
  await runToTime(startOf(33) + 1_000);
  await expect(traces(page)).toHaveCount(2);
  expect(await textsOf()).not.toContain(CORRECTED);
  await runToTime(startOf(31) + 6_000, 2);
  await expect(plays(page).getByText("Ingles, 2 pts").first()).toBeVisible();
  await expect(plays(page).getByText("Corrected, was Mills")).toHaveCount(0);
});

test("a lead of 17: the column and the outline stop at 16, and the sentence tells the real one", async ({ page }) => {
  const loop = 63, moment = 74_000;
  const { state } = matchOf(allOf(loop).filter((message) => message.at <= moment), 40, TIMING);
  expect([state.scoreByTeam.team_aus - state.scoreByTeam.team_fra, state.lastSequence]).toEqual([17, 40]);
  const { runToTime } = await openFeed(page, 38, loop);
  await runToTime(moment, loop);
  await expect(line(page).getByRole("paragraph")).toContainText("Australia lead by 17");
  await expect(gapLine(page)).toHaveText("Australia by 17");
  const column = line(page).locator('[data-sequence="40"]');
  await expect(column).toHaveAttribute("style", /height: 50%/);
  const drawn = await line(page).locator("path[d^=M0]").evaluate((path) => [...path.getAttribute("d")!.matchAll(/V(-?\d+)H/g)].map(([, y]) => Number(y)));
  expect([drawn.at(-1), Math.max(...drawn)]).toEqual([16, 16]);
});

// ---------- The mention and the header ----------

const MENTION = "Simulated feed";
const headerMention = (page: Page) => page.getByRole("banner").getByText(MENTION, { exact: true });

/** At the bottom of the page, the header is on top of everything and says it. */
async function expectMentionAtBottom(page: Page) {
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  expect(await headerMention(page).evaluate((e) => {
    const { left, top, width, height } = e.getBoundingClientRect();
    return e === document.elementFromPoint(left + width / 2, top + height / 2) && top >= 0 && e.closest("header")!.getBoundingClientRect().top === 0;
  })).toBe(true);
}

for (const width of [360, 390, 1440]) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height: 700 } });
    test("the mention stays in view, in the room, alone and in the local replay", async ({ page, browser }) => {
      await openFeed(page, 40);
      await expect(page.getByRole("banner")).toContainText(/Replay\s*Simulated feed/);
      await expect(plays(page).getByText(MENTION, { exact: true })).toBeVisible();
      await expect(plays(page).getByText("Latest first")).toHaveCount(0);
      await expectMentionAtBottom(page);
      for (const open of [
        async (other: Page) => {
          await openPage(other, at(40), { isFeedOn: true, door: "refused" });
          await expect(notice(other)).toContainText("Shared play is unavailable.");
        },
        async (other: Page) => {
          await openLocal(other);
          await expect(notice(other)).toContainText("Playing a local replay.");
        },
      ]) {
        const other = await (await browser.newContext({ viewport: { width, height: 700 } })).newPage();
        await open(other);
        await expectMentionAtBottom(other);
        await expect(notice(other)).toBeInViewport();
      }
    });
  });
}

test("no mention while the page loads", async ({ page }) => {
  await openPage(page, at(40), { isFeedOn: true, anchor: ["silent"] });
  await expect(loadingMain(page)).toBeVisible();
  await expect(page.getByText(MENTION)).toHaveCount(0);
  await expect(plays(page).getByText("Latest first")).toBeVisible();
});

test("the name of the game leaves the header from 900 to 1099 px, with the feed only", async ({ page, browser }) => {
  const other = await (await browser.newContext()).newPage();
  await openFeed(page, 40);
  await openSynced(other, at(40));
  for (const [width, isShown] of [[899, false], [900, false], [1099, false], [1100, true], [1440, true]] as const) {
    for (const opened of [page, other]) {
      await opened.setViewportSize({ width, height: 900 });
      const isExpected = opened === page ? isShown : width >= 900;
      await expect(opened.getByRole("banner").getByText("France v Australia"))[isExpected ? "toBeVisible" : "toBeHidden"]();
    }
  }
});

for (const [width, height] of [[390, 600], [1000, 500], [1440, 300]]) {
  test(`keyboard at ${width} x ${height} px: what takes the focus is never under the header`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { room } = await openFeed(page, 20);
    if (width < 900) { // with a message, the header is taller
      await joinAsLee(page);
      room.replace();
      await expect(notice(page)).toHaveText("You're now playing in another tab.");
    }
    // Each element is first scrolled under the header, then takes the focus from the one before it.
    const count = await page.evaluate(() => {
      const items = [...document.querySelectorAll<HTMLElement>("main button:enabled, main input:enabled, main a, main summary, footer a")]
        .filter((e) => e.checkVisibility()); // not what the closed log hides
      Object.assign(window, { items });
      return items.length;
    });
    let hidden = 0;
    for (let i = 1; i < count; i++) {
      const isUnder = () => page.evaluate((n) => {
        const { items } = window as unknown as { items: HTMLElement[] };
        return items[n].getBoundingClientRect().top < document.querySelector("header")!.getBoundingClientRect().bottom - 1;
      }, i);
      await page.evaluate((n) => {
        const { items } = window as unknown as { items: HTMLElement[] };
        items[n - 1].focus({ preventScroll: true });
        scrollBy(0, items[n].getBoundingClientRect().top - 5);
      }, i);
      if (await isUnder()) hidden += 1;
      await page.keyboard.press("Tab");
      const name = await page.evaluate((n) => {
        const { items } = window as unknown as { items: HTMLElement[] };
        return document.activeElement === items[n] ? items[n].textContent || items[n].tagName : null;
      }, i);
      expect(name, `the element ${i} has the focus`).not.toBeNull();
      await expect.poll(isUnder, `${name} is under the header`).toBe(false);
    }
    expect(hidden).toBeGreaterThan(0);
  });
}

// ---------- With the feed off ----------

for (const isFeedOn of [undefined, false]) {
  test(`the switch at ${isFeedOn}: a whole loop without any of the new texts, nor a provisional mark`, async ({ page }) => {
    test.slow();
    const textsOf = await watchTexts(page);
    const { room, run } = await openSynced(page, at(5), { isFeedOn });
    await joinAsLee(page);
    await pick(page, "Australia");
    room.knows({ Lee: { [Q1]: "team_aus" } });
    await run(startOf(18) - startOf(5));
    await pick(page, "Ingles");
    room.knows({ Lee: { [Q1]: "team_aus", [H1]: PICK_IDS.Ingles } });
    await run(startOf(31) + 2_000 - startOf(18) - 750);
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles");
    await expect(page.getByText("great pick!")).toBeVisible(); // at once: nothing is waited for
    await expect(plays(page).getByText("Latest first")).toBeVisible();
    await run(END_AT + 1_000 - startOf(31) - 2_000);
    await expect(panelTitle(page)).toHaveText("Full time. You finished equal 1st.");
    await expect(boardNote(page)).toHaveText("This loop");
    await run(TIMING.pauseMs);
    await expect(sharedLoop(page, 2)).toBeVisible();
    const texts = await textsOf();
    expect(texts.length).toBeGreaterThan(100);
    expect(texts.join("\n")).not.toMatch(/data-provisional|provisional|official|simulated|correction|corrected|You (gain|lose)|don't change/i);
    expect(texts.filter((text) => /^Full time\. .*so far/.test(text))).toEqual([]);
  });
}

// ---------- Layout ----------

const contentHeight = (page: Page) => pickStatus(page).evaluate((status) => status.parentElement!.getBoundingClientRect().height);

for (const [width, height] of [[360, 844], [390, 844], [899, 900], [900, 900], [1000, 700], [1200, 700], [1440, 900]]) {
  test(`${width} x ${height} px: the content of the panel keeps its height from the result to the next question`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { runToTime } = await openTopScorerFeed(page, "Ingles");
    await expectFontsLoaded(page);
    const heights = [];
    for (const time of [startOf(31) + 100, startOf(31) + 2_000, CORRECTED_AT - 1, CORRECTED_AT, OFFICIAL_AT - 1, OFFICIAL_AT, NEXT_AT - 1]) {
      await runToTime(time);
      await expect(panelTitle(page)).toContainText(time < OFFICIAL_AT ? "Provisional" : "Official");
      heights.push(await contentHeight(page));
    }
    expect(new Set(heights).size, heights.join()).toBe(1);
    if (width === 390) expect((await panel(page).boundingBox())!.height).toBe(296);
    if (width < 900) expect((await panel(page).boundingBox())!.height).toBeLessThanOrEqual(320);
  });
}

/** Lee has the longest name and a rank of two digits: nine others are ahead. */
async function openLong(page: Page, sequence: number, loop: number, ms: number) {
  const app = await openFeed(page, sequence, loop), { room } = app;
  const best = picksOf("team_aus", PICK_IDS.Ingles, "team_fra");
  room.others = Array.from({ length: 12 }, (_, i) => `P${i}`);
  room.knows(Object.fromEntries(room.others.map((name) => [name, best])));
  await submitName(page, LONG);
  await expectJoined(page, 13);
  room.sendStandings();
  await app.runToTime(ms, loop);
  await expect(page.getByRole("banner").getByText(/^Rank \d\d$/)).toBeAttached();
  return app;
}
const LONG_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "provisional": (page) => openLong(page, 18, 1, startOf(31) + 2_000),
  "corrected": (page) => openLong(page, 18, 1, CORRECTED_AT + 3_000),
  "score corrected": (page) => openLong(page, 40, LOOP, FIXED_AT + 1_900),
  "the end": (page) => openLong(page, 58, 1, END_AT + 2_000),
  "reconnecting": async (page) => {
    const { room } = await openLong(page, 40, 1, startOf(42));
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
  },
};
const WIDTHS = [360, 375, 389, 390, 412, 600, 899, 900, 1024, 1099, 1100, 1199, 1200, 1366, 1440];

for (const [state, open] of Object.entries(LONG_STATES)) {
  test(`layout from 360 to 1440 px, with the longest name: ${state}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page);
    await expectFontsLoaded(page);
    for (const width of WIDTHS) {
      for (const height of width < 900 ? [844] : [900, 680]) {
        await page.setViewportSize({ width, height });
        const flaws = await page.evaluate(() => {
          const found: string[] = [], boxOf = (e: Element) => e.getBoundingClientRect();
          if (document.documentElement.scrollWidth > innerWidth) found.push("the page scrolls sideways");
          for (const e of document.querySelectorAll<HTMLElement>("header *, main section:not([aria-label='Lead over time']) *")) {
            const box = boxOf(e);
            if (box.width === 0 || e.closest(".sr") || e instanceof SVGElement) continue;
            if (box.left < -1 || box.right > innerWidth + 1) found.push(`"${e.textContent}" leaves the screen`);
            if (e.matches("p, h1, h2, li, span, b, button") && getComputedStyle(e).display !== "inline" && e.scrollWidth > e.clientWidth + 1) found.push(`"${e.textContent}" is cut`);
          }
          // In the header, two texts never touch.
          const items = [...document.querySelectorAll("header > *, header > p:last-child > *")]
            .filter((e) => !e.matches("p:last-child") && boxOf(e).width > 0 && e.textContent);
          for (const [i, a] of items.entries()) for (const b of items.slice(i + 1)) {
            const [p, q] = [boxOf(a), boxOf(b)];
            if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) found.push(`"${a.textContent}" touches "${b.textContent}"`);
          }
          return found;
        });
        expect.soft(flaws, `${width} x ${height}`).toEqual([]);
      }
    }
  });
}

test("reduced motion: nothing moves, from the result to the next question", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    const moved: string[] = [];
    Object.assign(window, { moved });
    for (const type of ["animationstart", "transitionrun"]) document.addEventListener(type, (e) => moved.push(`${type} ${(e.target as Element).className}`), true);
  });
  const { runToTime } = await openTopScorerFeed(page, "Ingles");
  for (const time of [startOf(31) + 2_000, CORRECTED_AT + 100, OFFICIAL_AT + 100, NEXT_AT + 1_000]) await runToTime(time);
  await expect(panelTitle(page)).toHaveText("Who wins the bronze medal?");
  expect(await page.evaluate(() => (window as unknown as { moved: string[] }).moved)).toEqual([]);
});

// ---------- The match, alone ----------

test("the results of the real match are official, those of the script once it says so", () => {
  const resultsAt = (messages: FeedMessage[], isFeedOn: boolean) =>
    [...matchOf(messages, 73, TIMING, isFeedOn).results.values()].map((result) => result?.isOfficial);
  const real = allOf(1).filter((message) => message.kind === "event");
  expect(resultsAt(real, false)).toEqual([true, true, true]);
  expect(resultsAt(real, true)).toEqual([false, false, false]);
  expect(resultsAt(allOf(1), true)).toEqual([true, true, true]);
});

for (const [label, message] of [["Mills", LOSE], ["Ingles", GAIN]] as const) {
  test(`one of the two corrections alone, ${label}: a tie, still provisional, and the message once both are there`, async ({ page }) => {
    const textsOf = await watchTexts(page);
    const isSecond = (send: FeedSend) => isEvent(send, 30) && send.message.kind === "event" && send.message.rev === 2;
    const { runToTime } = await openTopScorerFeed(page, label, { feedDelay: (send) => (isSecond(send) ? 500 : 0) });
    await expectFontsLoaded(page);
    await runToTime(CORRECTED_AT + 100);
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles, Mills Provisional");
    await expect(pickStatus(page)).toHaveText(HIT);
    await expect(boardNote(page)).toHaveText("Provisional points");
    expect((await textsOf()).filter((text) => text.startsWith("Correction:"))).toEqual([]);
    const height = await contentHeight(page);
    await runToTime(CORRECTED_AT + 500);
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Provisional");
    await expect(pickStatus(page)).toHaveText(message);
    await expect(boardNote(page)).toHaveText("Points corrected");
    expect(await contentHeight(page)).toBe(height);
  });
}
