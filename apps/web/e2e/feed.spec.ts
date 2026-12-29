// The match that follows the simulated feed: messages in any order, late, missing or corrected, and what the page asks for.
import { mock } from "node:test";
import { feedIdOf, feedOf, type ClockTiming, type FeedMessage } from "@rally/engine";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { createFeed } from "../app/feed";
import { matchOf } from "../app/match";
import { parseServerMessage } from "../app/messages";
import {
  MAX_RANDOM, TIMING, checkConsoleAfterEachTest, expectCanJoin, expectFontsLoaded, expectJoined, expectMarks, expectPicks, expectPoints,
  expectRetryAfter, expectScore, expectStandings, joinAsLee, lastResult, line, notice, openPage, openSynced, option, panel, panelTitle, panelTop, pick,
  pickStatus, plays, recapLines, score, scoresStatus, setTabHidden, sharedLoop, violationsOf, type Room,
} from "./app";
import { BRONZE, H1, Q1 } from "./boardStates";
import {
  CORRECTED_AT, FEED_STATES, GAIN, HIT, LOCKED, LOSE, WAITING_TITLE, isEvent, openFeed, openFeedPicked, openTopScorerFeed, plannedAt, startOf, timeIn, without,
} from "./feedStates";
import { halfBand } from "./halfTimeStates";

checkConsoleAfterEachTest();

const GRACE_MS = 3_000, MINUTE = 60_000;
const at = (sequence: number, loop = 1) => ({ loop, sequence });
const watch = (cycleIndex = 1, isActive = true) => ({ action: "watch", cycleIndex, isActive });

const expectWatches = async (room: Room, messages: object[]) => {
  await room.handled();
  expect(room.watches).toEqual(messages);
};
const expectSyncs = async (room: Room, count: number) => {
  await room.handled();
  expect(room.syncs).toBe(count);
};
const expectMoment = (page: Page, sequence: number) => expect(line(page).locator(`[data-now="${sequence}"]`)).toBeVisible();

/** Everything on screen, once nothing moves: the texts, the marks and the line. */
const screenOf = (page: Page) => page.evaluate(async () => (await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))), {
  text: document.body.innerText,
  marks: [...document.querySelectorAll("[data-mark]")].map((mark) => (mark as SVGElement).dataset.mark),
  outline: document.querySelector('[aria-label="Lead over time"] path[d^=M0]')?.getAttribute("d"),
  bold: [...document.querySelectorAll("[aria-labelledby=plays-title] li")].map((li) => getComputedStyle(li).fontWeight),
}));

/** Both are read again until they agree: the label of the moment is measured, then a quarter next to it may be hidden. */
const expectSameScreen = (page: Page, other: Page) =>
  expect(async () => expect(await screenOf(other)).toEqual(await screenOf(page))).toPass({ timeout: 5_000 });

/** Another visitor. The controlled clock belongs to a context: in the same one, two pages would share it. */
const openOtherClock = async (browser: Browser) => (await browser.newContext()).newPage();

/** The lead after each sequence, as the outline draws it. */
const leadsOf = (page: Page) => line(page).locator("path[d^=M0]").evaluate((path) =>
  [...path.getAttribute("d")!.matchAll(/V(-?\d+)H/g)].map(([, y]) => 0 - Number(y)));

// ---------- The match, whatever the order ----------

for (const loop of [1, 2, 3, 4]) {
  test(`loop ${loop}: the order of the messages and the duplicates change nothing, at any moment`, () => {
    const all = feedOf(loop, TIMING).map(({ message }) => message);
    for (const { at: now } of all) {
      const known = all.filter((message) => message.at <= now);
      for (let seq = 1; seq <= 73; seq += 8) {
        const mixed = [...known.filter((_, i) => i % 3 === 0), ...known.toReversed(), ...known.filter((_, i) => i % 2 === 0)];
        expect(matchOf(mixed, seq, TIMING)).toEqual(matchOf(known, seq, TIMING));
      }
    }
    const { state, isComplete } = matchOf(all, 73, TIMING);
    expect([state.scoreByTeam, isComplete]).toEqual([{ team_fra: 67, team_aus: 59 }, true]);
  });
}

for (const [loop, moments] of [
  // Never on the start of a sequence, nor of a second: each page reads the clock again within 200 ms.
  [1, [startOf(12) + 300, startOf(20) + 300, startOf(31) + 800, CORRECTED_AT, startOf(31) + 9_250, startOf(41) + 300, startOf(74) + 2_250]],
  [2, [startOf(12) + 300, startOf(31) + 800, startOf(44) + 700, startOf(49) + 300, startOf(66) + 300, startOf(74) + 2_250]],
] as const) {
  test(`loop ${loop}: two pages with the same messages, in another order and twice, show the same screen`, async ({ page, browser }) => {
    test.slow();
    const other = await openOtherClock(browser);
    const [first, second] = [await openFeed(page, 5, loop), await openFeed(other, 5, loop)];
    second.room.arrangeFeed = (messages) => [...messages.toReversed(), ...messages];
    for (const moment of moments) {
      await first.runToTime(moment, loop); // one by one, at their time
      second.room.feedStatus = "silent"; // nothing on the way
      await second.jumpToTime(moment, loop);
      second.room.feedStatus = "on";
      second.room.receiveFeed({ isSilent: true });
      second.room.sendFeed();
      await second.room.handled();
      await first.room.handled();
      await expectSameScreen(page, other);
      expect((await screenOf(page)).outline!.length).toBeGreaterThan(10);
    }
  });
}

test("a message slightly ahead of the clock shows nothing before it", async ({ page }) => {
  const { room, runToTime } = await openFeed(page, 15);
  await runToTime(startOf(16) - 300);
  await expectMoment(page, 15);
  const early = feedOf(1, TIMING).map(({ message }) => message).filter((message) => message.at <= startOf(17));
  room.sendFeed(early.map((message) => ({ ...message, receivedAt: 0, count: 1 })));
  await room.handled();
  await expectMoment(page, 15);
  await expect(panelTop(page)).toHaveText("Prediction 1 of 3Locked");
  await runToTime(startOf(16) + 50); // before the planned time of the event
  await expectMoment(page, 16);
  await expect(panelTop(page)).toHaveText("Prediction 1 of 3Provisional");
});

// ---------- The first render ----------

/** Every score on screen from the start, once the clock is shared. */
async function watchScores(page: Page) {
  await page.addInitScript(() => {
    const scores = new Set<string>();
    Object.assign(window, { scores });
    new MutationObserver(() => {
      const zone = document.querySelector("main[data-clock=shared] section[aria-label=Score]");
      if (zone) scores.add([...zone.querySelectorAll("p > span")].map((e) => e.textContent).join("-"));
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  });
  return () => page.evaluate(() => [...(window as unknown as { scores: Set<string> }).scores]);
}

for (const door of ["open", "refused"] as const) {
  test(`opened in the middle of the match, room ${door}: never a score at zero`, async ({ page }) => {
    const scoresSeen = await watchScores(page);
    await openPage(page, at(50), { isFeedOn: true, door });
    await expect(sharedLoop(page, 1)).toBeVisible();
    await expectScore(page, 42, 44);
    expect(await scoresSeen()).toEqual(["42-44"]);
  });
}

// ---------- The two scripts ----------

/** At every change of the leaderboard: 10 points for each correct mark, on every row. To call before the page opens. */
async function watchPoints(page: Page) {
  await page.addInitScript(() => {
    const broken: string[] = [], rowsSeen = new Set<string>();
    Object.assign(window, { broken, rowsSeen });
    new MutationObserver(() => {
      for (const row of document.querySelectorAll("section[aria-labelledby=board-title] li")) {
        const points = Number(row.lastElementChild!.textContent), marks = [...row.querySelectorAll("svg")].map((svg) => svg.dataset.mark);
        const text = `${row.children[1].textContent} ${points}: ${marks.join(" ")}`;
        rowsSeen.add(text);
        if (points !== 10 * marks.filter((mark) => mark === "correct").length) broken.push(text);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-mark"] });
  });
  return async (shown: string[]) => {
    const { broken, rowsSeen } = await page.evaluate(() => {
      const { broken, rowsSeen } = window as unknown as { broken: string[]; rowsSeen: Set<string> };
      return { broken, rowsSeen: [...rowsSeen] };
    });
    expect(broken).toEqual([]);
    expect(rowsSeen).toEqual(expect.arrayContaining(shown));
  };
}

for (const [label, before, after, points] of [
  ["Mills", `${HIT} Equal 1st so far.`, LOSE, [10, 0]],
  ["Ingles", "You picked Ingles. 5th so far.", GAIN, [0, 10]],
] as const) {
  test(`odd loop, ${label}: the result, then the other one once the match is corrected`, async ({ page }) => {
    const expectAgreement = await watchPoints(page);
    const otherId = label === "Mills" ? "player_ingles" : "player_mills";
    const { room, runToTime } = await openTopScorerFeed(page, label, {}, { Zed: { [H1]: otherId } });
    await runToTime(startOf(31) + 50); // the clock says "resolved", the message has not come
    await expect(pickStatus(page)).toHaveText(`Your pick: ${label}. Waiting for the result.`);
    await runToTime(startOf(31) + 600);
    await expect(panelTitle(page)).toHaveText("Top scorer: Mills Provisional");
    await expectPoints(page, points[0]);
    await expect(pickStatus(page)).toHaveText(before);
    await expect(panel(page).getByRole("listitem")).toContainText(["Ingles8", "Fournier8", "Mills12"], { useInnerText: false });
    await expectMarks(page, { Lee: `none ${points[0] ? "correct" : "missed"}~ toCome`, Zed: `none ${points[0] ? "missed" : "correct"}~ toCome` });

    room.syncAnswer = "silent"; // the points of the server come later: until then, the marks stay with them
    await runToTime(CORRECTED_AT);
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Provisional");
    await expect(pickStatus(page)).toHaveText(after);
    await expectPoints(page, points[0]);
    await expectMarks(page, { Lee: `none ${points[0] ? "correct" : "missed"}~ toCome` });
    room.knows({ Lee: { [H1]: label === "Mills" ? "player_mills" : "player_ingles" }, Zed: { [H1]: otherId } });
    await runToTime(startOf(32) - 200); // official by now
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Official");
    await expectPoints(page, points[1]);
    await expect(pickStatus(page)).toHaveText(after);
    await expectMarks(page, { Lee: `none ${points[1] ? "correct" : "missed"} toCome`, Zed: `none ${points[1] ? "missed" : "correct"} toCome` });
    await expect(halfBand(page)).toHaveAttribute("data-sponsor", points[1] ? "half-win" : "half-presented");
    await expect(panel(page).getByRole("listitem")).toContainText(["Ingles12", "Fournier8", "Mills8"], { useInnerText: false });
    await expectAgreement(["LeeYou 10: none correct unknown", "LeeYou 0: none missed unknown", "Zed 10: none correct unknown", "Zed 0: none missed unknown"]);
  });
}

/** Records the points whose movement starts. */
async function watchMovements(page: Page) {
  await page.addInitScript(() => {
    const moved: string[] = [];
    Object.assign(window, { moved });
    document.addEventListener("animationstart", (e) => {
      const element = e.target as HTMLElement;
      moved.push(element.closest("section[aria-label=Score]") ? element.textContent! : `column ${element.dataset.sequence}`);
    }, true);
  });
  return () => page.evaluate(async () => {
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
    return (window as unknown as { moved: string[] }).moved;
  });
}

const rowOf = (page: Page, text: string) => plays(page).getByRole("listitem").filter({ hasText: text });

test("even loop: a shot with the wrong value rises, and its correction changes the score in place", async ({ page }) => {
  const movedOn = await watchMovements(page);
  const { runToTime } = await openFeed(page, 43, 2);
  const { team_fra: france, team_aus: australia } = matchOf(feedOf(2, TIMING).map(({ message }) => message), 43, TIMING).state.scoreByTeam;
  await expectScore(page, france, australia);
  await runToTime(plannedAt("event#044#1", 2), 2);
  await expectScore(page, france + 2, australia);
  await expect(rowOf(page, "Batum, 2 pts")).toHaveCSS("font-weight", "700");
  await expect.poll(movedOn).toContain(String(france + 2));
  const correctedAt = plannedAt("event#044#2", 2);
  await runToTime(correctedAt - 1, 2);
  const before = await score(page).innerText(), moved = await movedOn(), count = await plays(page).getByRole("listitem").count();
  await runToTime(correctedAt, 2);
  const points = Number(/France\s+(\d+)/.exec(before)![1]);
  await expect(score(page)).toContainText(String(points + 1));
  expect(await movedOn()).toEqual(moved);
  await expect(rowOf(page, "Batum, 3 pts").first()).toHaveCSS("font-weight", "500");
  expect(await plays(page).getByRole("listitem").count()).toBe(count);
});

test("a late basket: the line stays flat, then it comes in its place, at once, and its team rises", async ({ page }) => {
  const movedOn = await watchMovements(page);
  const { runToTime } = await openFeed(page, 39);
  const lateAt = plannedAt("event#040#1", 1); // after the event 42
  await runToTime(lateAt - 1);
  await expectMoment(page, 42);
  const flat = await leadsOf(page), titles = await plays(page).getByRole("listitem").allInnerTexts();
  expect(flat[39]).toBe(flat[38]);
  const moved = await movedOn(), [france, australia] = [await score(page).innerText()].flatMap((text) => /France\s+(\d+)[^]*Australia\s+(\d+)/.exec(text)!.slice(1).map(Number));
  expect(titles.join()).not.toContain("Landale");

  await runToTime(lateAt);
  await expectScore(page, france, australia + 2);
  const { team_aus: aus } = matchOf(feedOf(1, TIMING).map(({ message }) => message), 42, TIMING).state.scoreByTeam;
  expect(australia + 2).toBe(aus);
  expect(await leadsOf(page)).toEqual(flat.map((lead, i) => (i >= 39 ? lead - 2 : lead)));
  const rows = await plays(page).getByRole("listitem").allInnerTexts();
  const place = rows.findIndex((row) => row.includes("Landale"));
  expect(place).toBeGreaterThan(0);
  expect(rows.filter((_, i) => i !== place).slice(0, 6)).toEqual(titles.slice(0, 6));
  await expect(plays(page).getByRole("listitem").nth(place)).toHaveCSS("font-weight", "700");
  await expect.poll(movedOn).toEqual([...moved, String(australia + 2)]); // no column
});

// ---------- A feed that stops, or that comes back ----------

/** The server gets nothing planned from `ms` on. */
const silentFrom = (ms: number) => ({ message }: { message: FeedMessage }) => (message.at >= ms ? null : 0);

for (const [title, random, delay] of [["the shortest", 0, 1], ["the longest", MAX_RANDOM, 1_500]] as const) {
  test(`the feed goes silent: completed 3 seconds after the planned time, and asked for after ${title} delay, then again`, async ({ page }) => {
    const missingAt = plannedAt("event#021#1", 2), loop = 2;
    const { room, runToTime } = await openFeed(page, 18, loop, { random, feedDelay: silentFrom(missingAt) });
    await expectWatches(room, [watch(loop)]);
    await runToTime(missingAt + GRACE_MS - 1, loop);
    await expectMoment(page, 20);
    await expectWatches(room, [watch(loop)]);
    await runToTime(missingAt + GRACE_MS, loop);
    await expectMoment(page, 21);
    let next = missingAt + GRACE_MS + delay, count = 1;
    for (const wait of [10_000, 30_000, MINUTE, null]) {
      await runToTime(next - 1, loop);
      await expectWatches(room, Array(count).fill(watch(loop)));
      await runToTime(next, loop);
      count += 1;
      await expectWatches(room, Array(count).fill(watch(loop)));
      if (wait === null) break;
      next += wait;
      if (next > startOf(74) + TIMING.pauseMs) break; // the next loop starts again: see below
    }
    expect(count).toBeGreaterThanOrEqual(4);
  });
}

test("a message that is known stays when the feed comes back, and nothing else is skipped", async ({ page }) => {
  const room = await openPage(page, at(30), { isFeedOn: true, door: "stuck", feedDelay: ({ message }) => (message.at > startOf(12) ? null : 0) });
  await expect(sharedLoop(page, 1)).toBeVisible();
  await expectMoment(page, 30);
  const before = await screenOf(page);
  room.unblock("open");
  await expectCanJoin(page);
  await room.handled();
  expect(room.watches).toEqual([watch()]);
  const { outline, bold } = await screenOf(page); // the roster has come meanwhile
  expect({ outline, bold }).toEqual({ outline: before.outline, bold: before.bold });
  await expectMoment(page, 30);
  // From now on, the feed has 3 seconds. The clock is at 44.25 seconds, and the event 31 is planned at 45.091.
  await page.clock.runFor(startOf(31) + 91 + GRACE_MS - (startOf(30) + 750) - 1);
  await expectMoment(page, 30);
  await page.clock.runFor(1);
  await expectMoment(page, 31);
});

test("ten seconds without a connection during the correction: the same screen as a page that stayed", async ({ page, browser }) => {
  const other = await openOtherClock(browser);
  const stayed = await openTopScorerFeed(page, "Mills"), cut = await openTopScorerFeed(other, "Mills");
  for (const { runToTime } of [stayed, cut]) await runToTime(startOf(31) + 2_500);
  cut.room.door = "stuck";
  cut.room.savedPicks = { [H1]: "player_mills" };
  await cut.room.cutConnection();
  await expect(notice(other)).toHaveText("Connection lost. Reconnecting…");
  for (const { runToTime } of [stayed, cut]) await runToTime(startOf(31) + 11_500);
  await expect(panelTitle(other)).toHaveText("Top scorer: Ingles Official"); // completed alone
  cut.room.unblock("open");
  await expectJoined(other);
  await cut.room.handled();
  await expectSameScreen(page, other);
  await expectPoints(other, 0);
});

// ---------- A result that is missing ----------

test("the end of Q2 is missing: the question stays locked and the half-time waits, then all of it comes", async ({ page }) => {
  const { room, runToTime } = await openTopScorerFeed(page, "Mills", { feedDelay: (send) => (isEvent(send, 31) ? 2_000 : 0) });
  await runToTime(startOf(31) + 2_000);
  await expectMoment(page, 30);
  await expect(panelTitle(page)).toHaveText("Top scorer at half time?");
  await expect(panelTop(page)).toHaveText("Prediction 2 of 3Locked");
  await expect(pickStatus(page)).toHaveText(LOCKED);
  await expect(option(page, "Mills")).toBeDisabled();
  await expect(halfBand(page)).toHaveCount(0);
  await expect(line(page).locator(`[data-window=${H1}] [data-mark]`)).toHaveCount(0);
  await expectMarks(page, { Lee: "none toCome toCome", Zed: "none toCome toCome", Chalk: "missed toCome toCome" });
  await expect(score(page)).toContainText("Half time"); // the clock goes on
  await expectSyncs(room, 2); // the opening and the lock
  await runToTime(startOf(31) + 2_091);
  await expectMoment(page, 31);
  await expect(panelTitle(page)).toHaveText("Top scorer: Mills Provisional");
  await expect(halfBand(page)).toHaveAttribute("data-sponsor", "half-presented"); // it waits for the official result
});

test("the end of Q1 is missing after the next question opens: its result is recalled once it is known", async ({ page }) => {
  const { runToTime } = await openFeedPicked(page, { sequence: 5, id: Q1, label: "Australia", choice: "team_aus", options: { feedDelay: without(16) } });
  await runToTime(startOf(17) + 700);
  await expect(panelTitle(page)).toHaveText("Top scorer at half time?");
  await expect(lastResult(page)).toHaveCount(0);
  await runToTime(plannedAt("event#016#1", 1) + GRACE_MS);
  await expect(lastResult(page)).toHaveText("Q1 leader: Australia. You got it, +10 pts.");
});

test("the end of the match is missing: the break waits for the medal, then tells it", async ({ page }) => {
  const { runToTime } = (await FEED_STATES["feed-recap-waiting"](page)) as Awaited<ReturnType<typeof openFeed>>;
  const completedAt = startOf(72) + 538 + GRACE_MS;
  await expect(panelTitle(page)).toHaveText(WAITING_TITLE);
  await expect(recapLines(page)).toHaveText(["Q1 leader: Australia", /^Top scorer: Ingles/, "Bronze medal"]);
  await expect(recapLines(page).last().locator("[data-mark]")).toHaveAttribute("data-mark", "unknown");
  await expect(line(page).getByRole("paragraph")).not.toContainText("Full time");
  await runToTime(completedAt - 1, 4);
  await expect(panelTitle(page)).toHaveText(WAITING_TITLE);
  await runToTime(completedAt, 4);
  await expect(recapLines(page).last()).toContainText("Bronze medal: France+10");
  await expect(panelTitle(page)).toHaveText(WAITING_TITLE); // my rank does not count it yet
  await runToTime(completedAt + 400, 4);
  await expect(panelTitle(page)).toHaveText(/^Full time\. (Equal )?\w+ so far\.$/);
  await expect(line(page).getByRole("paragraph")).toHaveText("Full time. France beat Australia, 67 to 59.");
});

test("the picks of the bots come with what they pick on", async ({ page }) => {
  const { runToTime } = await openFeed(page, 9, 1, { feedDelay: (send) => (isEvent(send, 11) ? 1_000 : 0) });
  await runToTime(startOf(11) + 1_000);
  await expect(panelTop(page)).toHaveText("Prediction 1 of 3Locked");
  await expectPicks(page, { You: "", Zed: "", Chalk: "", Flip: "", Rebel: "" });
  await runToTime(startOf(11) + 1_118);
  await expectPicks(page, { You: "", Zed: "", Chalk: "France", Flip: "France", Rebel: "Australia" });
});

// ---------- Paused, off, and the visitor ----------

test("paused: the script without delay and nothing asked, then once at the first gesture", async ({ page }) => {
  const { room, run, runToTime } = await openFeed(page, 5, 1, { feedDelay: silentFrom(startOf(5) + 600) });
  room.feedStatus = "paused";
  await room.cutConnection();
  await expectRetryAfter(page, "socket", 2_000);
  await expectCanJoin(page);
  await room.handled();
  const count = room.watches.length;
  await runToTime(startOf(20) - 2_000 + 371); // 2 seconds behind: the connection took them
  await expectMoment(page, 19);
  await run(1);
  await expectMoment(page, 20);
  await run(30_000);
  await expectWatches(room, Array(count).fill(watch()));

  room.feedStatus = "on";
  await page.mouse.move(300, 300);
  await page.mouse.move(310, 320, { steps: 5 });
  await page.keyboard.press("Shift");
  await expectWatches(room, Array(count + 1).fill(watch()));
});

test("off: nothing more is asked, the loop ends on the script, and the next one is the real match", async ({ page }) => {
  const { room, run, runToTime } = await openFeed(page, 25);
  await expectWatches(room, [watch()]);
  room.feedStatus = "off";
  room.send({ type: "feed_status", status: "off" });
  await room.handled();
  await runToTime(startOf(31) + 600);
  await expect(panelTitle(page)).toHaveText("Top scorer: Mills Provisional");
  await runToTime(CORRECTED_AT);
  await expect(panelTitle(page)).toHaveText("Top scorer: Ingles Provisional");
  await page.mouse.move(300, 300);
  await runToTime(startOf(73) + 600);
  await expectScore(page, 67, 59);
  await runToTime(startOf(3) - 1, 2);
  await expectMoment(page, 2);
  await run(200); // the clock is read again that often: no message is waited for
  await expectMoment(page, 3);
  await runToTime(startOf(44) + 200, 2);
  await expect(rowOf(page, "Batum, 3 pts").first()).toBeVisible(); // the script would say 2
  await expectWatches(room, [watch()]);
});

test("a gesture asks after 5 minutes, not before, and a page left alone says so", async ({ page }) => {
  test.slow();
  const { room, jumpToTime, run } = await openFeed(page, 5);
  const start = startOf(5) + 750;
  // Straight to the end: only the last seconds are played.
  const loopMs = timeIn(2);
  const goTo = async (ms: number) => { await jumpToTime((start + ms) % loopMs, Math.floor((start + ms) / loopMs) + 1); await room.handled(); };
  await goTo(5 * MINUTE - 2_000);
  const before = room.watches.length;
  await page.mouse.move(100, 100);
  await room.handled();
  expect(room.watches.length).toBe(before);
  await goTo(10 * MINUTE);
  await run(100);
  const alone = room.watches.length;
  await page.mouse.move(120, 120);
  await room.handled();
  expect(room.watches.length).toBe(alone + 1);
  expect(room.watches.at(-1)).toMatchObject({ isActive: true });
});

test("coming back to the tab is a gesture too", async ({ page }) => {
  const { room } = await openFeed(page, 5);
  room.send({ type: "feed_status", status: "paused" });
  await room.handled();
  await setTabHidden(page, true);
  await expectWatches(room, [watch()]);
  await setTabHidden(page, false);
  await expectWatches(room, [watch(), watch()]);
});

// ---------- Alone ----------

test("a full room: the whole script, up to the real score", async ({ page }) => {
  test.slow();
  const room = await openPage(page, at(1), { isFeedOn: true, door: "refused" });
  await expect(notice(page)).toContainText("Shared play is unavailable.");
  let now = startOf(1) + 750;
  const runTo = async (ms: number) => { await page.clock.runFor(ms - now); now = ms; };
  await runTo(startOf(18));
  await pick(page, "Ingles");
  await runTo(startOf(31) + 200); // the clock is read again that often
  await expect(pickStatus(page)).toHaveText(/^You picked Ingles\./);
  await runTo(CORRECTED_AT);
  await expect(pickStatus(page)).toHaveText(GAIN);
  await runTo(startOf(73) + 520);
  await expectScore(page, 67, 59);
  await runTo(startOf(74) + 200);
  await expect(panelTitle(page)).toHaveText(/^Full time\. (Equal )?\w+ so far\.$/);
  await expectMarks(page, { You: "none correct none" });
  expect(room.received).toEqual([]);
});

// ---------- What is ignored ----------

test("a bad message, another loop or an unknown type changes nothing", async ({ page }) => {
  const { room } = await openFeed(page, 26); // the label of the moment is far from those of the quarters
  await room.handled();
  const before = await screenOf(page);
  const [good] = feedOf(1, TIMING).map(({ message }) => ({ ...message, receivedAt: 1, count: 1 })).filter((message) => message.kind === "event" && message.event.sequence === 6);
  const wrong = { ...good, rev: 9, event: { ...(good as Extract<FeedMessage, { kind: "event" }>).event, type: "shot_3pts" } };
  const feed = (messages: unknown, cycleIndex: unknown = 1) => ({ type: "feed", cycleIndex, isSnapshot: false, messages });
  for (const message of [
    feed([wrong, { ...wrong, at: "soon" }]), feed([wrong, null]), feed([{ ...wrong, count: 0 }]), feed({ 0: wrong }), feed([wrong], 2), feed([wrong], "1"),
    { ...feed([wrong]), isSnapshot: undefined }, { ...feed([wrong]), type: "feeds" }, { type: "feed_status", status: "gone" }, { type: "feed_status" },
  ]) room.send(message);
  await room.handled();
  expect(await screenOf(page)).toEqual(before);
  room.send(feed([wrong])); // the same one, alone and right, does count
  await expect.poll(() => screenOf(page)).not.toEqual(before);
});

test("the form of the messages", () => {
  const all = feedOf(1, TIMING).map(({ message }) => ({ ...message, receivedAt: 5, count: 1 }));
  const parse = (messages: unknown[]) => parseServerMessage(JSON.stringify({ type: "feed", cycleIndex: 1, isSnapshot: true, messages }));
  expect(parse(all)).toMatchObject({ messages: all });
  expect(parse([])).not.toBeNull();
  const event = all.find((message) => message.kind === "event" && message.event.playerId)! as { event: object };
  const official = all.find((message) => message.kind === "official")!;
  for (const bad of [
    { ...event, kind: "other" }, { ...event, rev: 0 }, { ...event, at: -1 }, { ...event, receivedAt: "5" }, { ...event, event: null },
    ...Object.entries({ sequence: 74, type: "steal", period: 5, gameClock: 12, teamId: "team_fra", playerId: "player_nobody", descriptionEn: "" })
      .map(([field, value]) => ({ ...event, event: { ...event.event, [field]: value } })),
    { ...event, event: { ...event.event, type: "period_end" } },
    { ...official, through: 0 }, { ...official, corrections: -1 }, { ...official, count: 1.5 },
  ]) expect(parse([...all, bad]), JSON.stringify(bad)).toBeNull();
});

// ---------- The leaderboard ----------

/** The page has sent `seen`, or not: the tab is hidden before the question is on screen for a second. */
async function openSyncs(page: Page, hasSeen: boolean, hasPicked: boolean) {
  const app = await openFeed(page, 18);
  if (!hasSeen) await setTabHidden(page, true);
  await joinAsLee(page);
  if (hasPicked) {
    await pick(page, "Mills");
    app.room.knows({ Lee: { [H1]: "player_mills" } });
  }
  await app.runToTime(startOf(31));
  await app.room.handled();
  expect(app.room.seens).toHaveLength(hasSeen ? 1 : 0);
  return app;
}

for (const [title, hasSeen, hasPicked, expected] of [
  ["answered and seen: at the result, at the correction, and once it is official", true, true, [1, 2, 3]],
  ["answered, not seen: at the result and at the correction", false, true, [1, 2, 2]],
  ["seen, and nobody has answered: once it is official", true, false, [0, 0, 1]],
  ["neither: never", false, false, [0, 0, 0]],
] as const) {
  test(`requests for the points, ${title}`, async ({ page }) => {
    const app = await openSyncs(page, hasSeen, hasPicked), { room, runToTime } = app;
    const start = room.syncs;
    expect(start).toBe(hasPicked ? 2 : 1); // the opening, then the lock
    const times = [plannedAt("event#031#1", 1), CORRECTED_AT, startOf(31) + 9_000];
    let count = start;
    for (const [i, time] of times.entries()) {
      await runToTime(time + 399);
      await expectSyncs(room, count);
      await runToTime(time + 400);
      count = start + expected[i];
      await expectSyncs(room, count);
    }
    await runToTime(startOf(59));
    await expectSyncs(room, count);
    await expect(scoresStatus(page)).toHaveText("");
  });
}

test("the server does not have a result yet: its rows wait, and are asked again", async ({ page }) => {
  // Paused in the middle of a loop, the page plays without delay while the server still gives the feed 3 seconds.
  const expectAgreement = await watchPoints(page);
  const { room, runToTime } = await openTopScorerFeed(page, "Mills", { feedDelay: silentFrom(startOf(31)) });
  await runToTime(startOf(30) + 1_000);
  room.send({ type: "feed_status", status: "paused" });
  await room.handled();
  await runToTime(startOf(31) + 1_000);
  await expect(pickStatus(page)).toHaveText(HIT);
  await expectMarks(page, { Lee: "none ? toCome" });
  await runToTime(startOf(31) + 5_000);
  await expect(pickStatus(page)).toHaveText(`${HIT} Equal 1st so far.`);
  await expectMarks(page, { Lee: "none correct~ toCome" });
  await expect(scoresStatus(page)).toHaveText("");
  await expectAgreement(["LeeYou 10: none correct unknown"]);
});

test("a whole loop with the feed: 10 points for each correct mark, at every change", async ({ page }) => {
  test.slow();
  const expectAgreement = await watchPoints(page);
  const { room, runToTime } = await openFeed(page, 3);
  await joinAsLee(page);
  const picks: Record<string, Record<string, string>> = { Lee: {}, Zed: {} };
  for (const [sequence, id, label, mine, zed] of [
    [4, Q1, "Australia", "team_aus", "team_fra"], [18, H1, "Mills", "player_mills", "player_ingles"], [33, BRONZE, "France", "team_fra", "team_aus"],
  ] as const) {
    await runToTime(startOf(sequence) + 700);
    await pick(page, label);
    room.sendPicked("Zed", id);
    picks.Lee[id] = mine;
    picks.Zed[id] = zed;
    room.knows(picks);
  }
  await runToTime(startOf(74) + 2_000);
  await expectMarks(page, { Lee: "correct missed correct~", Zed: "missed correct missed~" });
  await expectStandings(page, ["1 Lee 20", "1 Rebel 20", "3 Zed 10", "4 Chalk 0", "4 Flip 0"]);
  await expectAgreement(["LeeYou 20: correct correct unknown", "LeeYou 10: correct missed unknown", "Zed 0: missed missed unknown", "Zed 10: missed correct unknown"]);
});

// ---------- The switch ----------

for (const isFeedOn of [undefined, false, "true", 1, null]) {
  test(`the switch at ${JSON.stringify(isFeedOn)}: the match on its sequences, and nothing asked`, async ({ page }) => {
    const { room, run, runToTime } = await openSynced(page, at(2), { isFeedOn });
    await runToTime(startOf(3) - 1);
    await expectMoment(page, 2);
    await run(200);
    await expectMoment(page, 3);
    await page.mouse.move(200, 200);
    room.send({ type: "feed", cycleIndex: 1, isSnapshot: true, messages: feedOf(1, TIMING).map(({ message }) => ({ ...message, receivedAt: 1, count: 1 })) });
    await room.handled();
    await runToTime(startOf(31) + 250);
    await expect(panelTitle(page)).toHaveText("Top scorer: Ingles");
    expect(room.received).toEqual([{ action: "sync" }, ...room.seens]);
  });
}

// ---------- The store, alone ----------

test.describe("the store", () => {
  /** A long break: the loop lasts more than the longest wait. */
  const timing: ClockTiming = { ...TIMING, pauseMs: 20 * MINUTE };
  const planned = feedOf(1, timing).map(({ message }) => message);
  const received = (message: FeedMessage, count = 1) => ({ ...message, receivedAt: 7, count });

  function openStore(run: (tools: { feed: ReturnType<typeof createFeed>; sent: { at: number; isActive: boolean }[]; tick: (ms: number) => void }) => void) {
    mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { random } = Math;
    Math.random = () => 0;
    const feed = createFeed(), sent: { at: number; isActive: boolean }[] = [];
    try {
      feed.attach({ send: (message) => { sent.push({ at: Date.now(), isActive: (message as { isActive: boolean }).isActive }); return true; } });
      feed.setPosition({ round: "shared:1", cycle: 1, timing, elapsedMs: 0, readAt: 0, isFeedOn: true });
      run({ feed, sent, tick: (ms) => { for (let i = 0; i < ms; i++) mock.timers.tick(1); } });
    } finally {
      feed.stop();
      Math.random = random;
      mock.timers.reset();
    }
  }

  test("keeps the first time and the highest count of each message, and tells only what is new", () => openStore(({ feed }) => {
    const [first] = planned, id = feedIdOf(first);
    let changes = 0;
    feed.subscribe(() => { changes += 1; });
    feed.add(1, [received(first)]);
    expect(changes).toBe(1);
    const before = feed.get().received;
    feed.add(1, [{ ...received(first, 3), receivedAt: 9 }, received(first, 2)]);
    expect([...feed.get().received]).toEqual([[id, { ...first, receivedAt: 7, count: 3 }]]);
    expect(feed.get().messages.map(feedIdOf)).toEqual([id]);
    expect([...before.values()].map(({ count }) => count)).toEqual([1]); // another map, or React would not see the change
    expect(changes).toBe(2);
    feed.add(1, [received(first, 3), received(first)]);
    feed.add(1, []);
    expect(changes).toBe(2);
  }));

  test("nothing comes: asked at the opening, then after 0, 10, 30, 60, 60 seconds, until something missing comes", () => openStore(({ feed, sent, tick }) => {
    feed.opened();
    tick(4 * MINUTE);
    const first = planned[0].at + GRACE_MS;
    expect(sent.map(({ at: time }) => time)).toEqual([0, ...[0, 10_000, 40_000, 100_000, 160_000, 220_000].map((ms) => first + ms)]);
    sent.length = 0;
    const now = Date.now();
    feed.add(1, [received(planned[0])]);
    tick(11_000);
    expect(sent.map(({ at: time }) => time)).toEqual([now, now + 10_000].map((time) => time + 1));
    sent.length = 0;
    feed.add(1, planned.map((message) => received(message)));
    tick(MINUTE * 2);
    expect(sent).toEqual([]);
  }));

  test("active for less than 5 minutes after the load or a gesture", () => openStore(({ feed, sent, tick }) => {
    const all = planned.map((message) => received(message));
    feed.add(1, all);
    feed.opened();
    tick(5 * MINUTE - 1);
    feed.touched();
    expect(sent).toHaveLength(1);
    tick(2);
    feed.touched(); // the last request is more than 5 minutes old
    expect(sent).toHaveLength(2);
    tick(5 * MINUTE - 1);
    feed.opened();
    tick(1);
    feed.opened();
    expect(sent.map(({ isActive }) => isActive)).toEqual([true, true, true, false]);
  }));

  test("a new loop, or the shared clock taking over the local replay, starts again", () => openStore(({ feed, tick }) => {
    tick(MINUTE);
    expect(feed.get().messages.length).toBeGreaterThan(30);
    feed.setPosition({ round: "shared:2", cycle: 2, timing, elapsedMs: 200, readAt: Date.now(), isFeedOn: true });
    expect(feed.get().messages).toEqual([feedOf(2, timing)[0].message]);
    expect(feed.get().received.size).toBe(0);
  }));
});

// ---------- Layout and accessibility ----------

const WAITING = ["feed-half-waiting", "feed-recap-waiting"];
const WIDTHS = [360, 375, 390, 412, 600, 899, 900, 1024, 1199, 1200, 1366, 1440];

for (const state of WAITING) {
  test(`layout from 360 to 1440 px: ${state}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await FEED_STATES[state](page);
    await expectFontsLoaded(page);
    for (const width of WIDTHS) {
      for (const height of width < 900 ? [844] : [900, 680]) {
        await page.setViewportSize({ width, height });
        const flaws = await panel(page).evaluate((zone) => {
          const outer = zone.getBoundingClientRect(), found: string[] = [];
          if (document.documentElement.scrollWidth > innerWidth) found.push("the page scrolls sideways");
          if (outer.bottom > innerHeight && innerWidth < 900) found.push("the panel leaves the screen");
          for (const e of zone.querySelectorAll<HTMLElement>("p, h2, li, span, b, svg, button")) {
            if (e.closest(".sr")) continue;
            const box = e.getBoundingClientRect();
            if (box.left < outer.left - 1 || box.right > outer.right + 1 || box.top < outer.top - 1 || box.bottom > outer.bottom + 1) found.push(`"${e.textContent}" leaves the panel`);
            if (!(e instanceof SVGElement) && getComputedStyle(e).display !== "inline" && e.scrollWidth > e.clientWidth + 1) found.push(`"${e.textContent}" is cut`);
          }
          return found;
        });
        expect.soft(flaws, `${width} x ${height}`).toEqual([]);
      }
    }
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const state of Object.keys(FEED_STATES)) {
        test(`accessibility: ${state}`, async ({ page }) => {
          await FEED_STATES[state](page);
          const title = await panelTitle(page).innerText();
          await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
          expect(await violationsOf(page)).toEqual([]);
          await expect(panelTitle(page)).toHaveText(title); // the state has not changed meanwhile
          if (state === "feed-score-corrected") await expect(score(page)).toContainText("Score corrected");
        });
      }
    });
  }
}
