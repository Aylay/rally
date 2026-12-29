// The log of the feed: what each message says, the counters, and the way there. The messages come from the script.
import { feedIdOf, feedOf, sequenceStartOf, type FeedMessage } from "@rally/engine";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { countsTextOf, fatesTextOf, linesOf, timesTextOf } from "../app/log";
import type { ReceivedMessage } from "../app/messages";
import TEXTS from "../app/texts.json";
import {
  TIMING, checkConsoleAfterEachTest, expectCanJoin, expectFontsLoaded, joinAsLee, loadingMain, localClock, notice, openCampaign, openLocal, openPage, openSynced, panel,
  plays, sharedLoop, violationsOf, type Room,
} from "./app";
import { OFFICIAL_AT, openFeed, plannedAt, startOf, timeIn } from "./feedStates";
import {
  LOG_STATES, NONE, expectCounts, headerMention, log, logHead, logRows, logTitle, playsMention, showAllButton, silentFrom,
} from "./logStates";

checkConsoleAfterEachTest();

const STARTED_AT = 5_000_000; // of the loop, on the clock of the server
const at = (sequence: number, loop = 1) => ({ loop, sequence });
const END_AT = startOf(74) + TIMING.pauseMs - 300; // nothing more comes

// ---------- What is expected, from the script alone ----------

const messagesOf = (loop: number) => [...new Map(feedOf(loop, TIMING).map(({ message }) => [feedIdOf(message), message])).values()];
const find = (id: string, loop = 1) => messagesOf(loop).find((message) => feedIdOf(message) === id)!;
const isLate = (message: FeedMessage) =>
  message.kind === "event" && message.rev === 1 && message.at - startOf(message.event.sequence) > 600; // the usual delay ends there
const isCorrection = (message: FeedMessage) => message.kind === "event" && message.rev > 1;

/** The counters of a loop whose messages are all received at their time, up to `ms`. */
function countsAt(loop: number, ms = Infinity) {
  const sends = feedOf(loop, TIMING).filter(({ sentAt }) => sentAt <= ms);
  const messages = messagesOf(loop).filter((message) => message.at <= ms);
  const late = messages.filter(isLate).length, duplicates = sends.length - messages.length, corrected = messages.filter(isCorrection).length;
  return [`${messages.length} received`, late && `${late} late`, duplicates && `${duplicates} duplicate${duplicates > 1 ? "s" : ""}`, corrected && `${corrected} corrected`]
    .filter(Boolean).join(", ");
}

/** As the server gives it: received `after` ms after its planned time. */
const got = (message: FeedMessage, { after = 0, count = 1 } = {}): ReceivedMessage => ({ ...message, receivedAt: STARTED_AT + message.at + after, count });
const linesFor = (received: ReceivedMessage[], completed: FeedMessage[] = []) => linesOf({
  messages: [...completed, ...received], received: new Map(received.map((message) => [feedIdOf(message), message])), timing: TIMING, startedAt: STARTED_AT,
});
const lineFor = (id: string, received: ReceivedMessage[], completed: FeedMessage[] = []) => linesFor(received, completed).find((line) => line.id === id)!;

// ---------- The lines, alone ----------

const USUAL = find("event#010#1"), LATE = find("event#040#1"), WRONG = find("event#029#1"), FIXED = find("event#029#2"), OFFICIAL = find("official#031");

for (const [expected, message, how, others] of [
  ["Received", USUAL, {}, []],
  ["Received", OFFICIAL, {}, []],
  ["Correction", FIXED, {}, [WRONG]],
  ["Late", LATE, {}, []],
  ["Caught up", USUAL, { after: 9_000 }, []],
  ["Caught up", OFFICIAL, { after: 9_000 }, []],
  ["Received twice", USUAL, { count: 2 }, []],
  ["Received 3 times", USUAL, { count: 3 }, []],
  ["Corrected later", WRONG, {}, [FIXED]],
  ["Correction, received twice", FIXED, { count: 2 }, [WRONG]],
  ["Correction, caught up", FIXED, { after: 2_000 }, [WRONG]],
  ["Caught up, corrected later", WRONG, { after: 9_000 }, [FIXED]],
  ["Received twice, corrected later", WRONG, { count: 2 }, [FIXED]],
  ["Late, received 4 times", LATE, { count: 4 }, []],
  ["Late, caught up, received twice", LATE, { after: 2_000, count: 2 }, []],
  ["Correction, caught up, received 3 times", FIXED, { after: 2_000, count: 3 }, [WRONG]],
  ["Caught up, received twice, corrected later", WRONG, { after: 2_000, count: 2 }, [FIXED]],
] as const) {
  test(`${feedIdOf(message)}: "${expected}"`, () => {
    const line = lineFor(feedIdOf(message), [got(message, how), ...others.map((other) => got(other))]);
    expect(fatesTextOf(line)).toBe(expected);
    expect(line.isReplaced).toBe(message === WRONG);
  });
}

test("two seconds make it late, or caught up, and not one millisecond less", () => {
  const start = sequenceStartOf(TIMING, 10);
  for (const [delay, expected] of [[1_999, "Received"], [2_000, "Late"]] as const) {
    expect(fatesTextOf(linesFor([got({ ...USUAL, at: start + delay })])[0])).toBe(expected);
  }
  for (const [after, expected] of [[1_999, "Received"], [2_000, "Caught up"]] as const) {
    expect(fatesTextOf(linesFor([got(USUAL, { after })])[0])).toBe(expected);
  }
});

test("a message that was never received: filled in, whatever else is true, and no time of arrival", () => {
  for (const message of [USUAL, LATE, WRONG, FIXED, OFFICIAL]) {
    const line = lineFor(feedIdOf(message), [], [WRONG, FIXED, ...[WRONG, FIXED].includes(message) ? [] : [message]]);
    expect(fatesTextOf(line)).toBe("Filled in by this page");
    expect(line.at).toBeNull();
    expect(timesTextOf(line)).not.toContain("received");
    expect(line.isReplaced).toBe(message === WRONG);
  }
  // Its text may be struck by a correction that was received.
  expect(lineFor(feedIdOf(WRONG), [got(FIXED)], [WRONG])).toMatchObject({ isReplaced: true, fates: ["filled"], at: null });
});

test("a message completed then received is a received one", () => {
  const received = got(USUAL, { after: 4_000 });
  const [line, ...others] = linesOf({ messages: [USUAL], received: new Map([[feedIdOf(USUAL), received]]), timing: TIMING, startedAt: STARTED_AT });
  expect(others).toEqual([]);
  expect([fatesTextOf(line), line.at]).toEqual(["Caught up", USUAL.at + 4_000]);
  expect(countsTextOf([line])).toBe("1 received");
});

test("the times: the start of the sequence for a first version, even a late one, and the planned time for the others", () => {
  const second = (ms: number) => (ms / 1000).toFixed(1);
  expect(timesTextOf(linesFor([got(LATE)])[0])).toBe(`Due ${second(startOf(40))}, received ${second(LATE.at)}`);
  expect(LATE.at - startOf(40)).toBeGreaterThan(2_000);
  expect(timesTextOf(lineFor(feedIdOf(FIXED), [got(WRONG), got(FIXED, { after: 100 })]))).toBe("Due 50.3, received 50.4");
  expect(timesTextOf(linesFor([got(OFFICIAL)])[0])).toBe("Due 54.0, received 54.0");
  expect(timesTextOf(linesFor([], [USUAL])[0])).toBe("Due 13.5");
});

test("the words, the clock and the team of each kind of message", () => {
  const lines = linesFor(messagesOf(1).map((message) => got(message)));
  const read = (id: string) => { const { time, team, text } = lines.find((line) => line.id === id)!; return [time && `Q${time.period} ${time.clock}`, team, text]; };
  expect(read("event#001#1")).toEqual(["Q1 10:00", null, "Tip-off"]);
  expect(read("event#002#1")).toEqual(["Q1 10:00", null, "Start of Q1"]);
  expect(read("event#003#1")).toEqual(["Q1 08:35", "team_aus", "Kay, 2 pts"]);
  expect(read("event#023#1")).toEqual(["Q2 04:46", "team_fra", "Fournier, free throw"]);
  expect(read("event#031#1")).toEqual(["Q2 00:00", null, "End of Q2"]);
  expect(read("event#073#1")).toEqual(["Q4 00:00", null, "Full time"]);
  expect(["016", "031", "072"].map((through) => read(`official#${through}`))).toEqual(
    ["Q1 leader", "Top scorer", "Bronze medal"].map((short) => [null, null, `Official result, ${short}`]));
});

test("the order: the last arrival first, the planned time of a completed message, then the id backwards", () => {
  const [first, second, third] = ["event#010#1", "event#011#1", "event#012#1"].map((id) => find(id));
  const idsOf = (lines: { id: string }[]) => lines.map(({ id }) => id.slice(6, 9));
  expect(idsOf(linesFor([got(first), got(second), got(third)]))).toEqual(["012", "011", "010"]);
  expect(idsOf(linesFor([got(first, { after: 9_000 }), got(second)], [third]))).toEqual(["010", "012", "011"]);
  const together = [first, second, third].map((message) => got(message, { after: 20_000 - message.at }));
  expect(idsOf(linesFor(together))).toEqual(["012", "011", "010"]);
  expect(linesFor([WRONG, find("event#030#1"), FIXED, find("event#030#2")].map((message) => got(message))).map(({ id }) => id))
    .toEqual(["event#030#2", "event#029#2", "event#030#1", "event#029#1"]);
});

for (const [expected, received, completed] of [
  [NONE, [], []],
  [NONE, [], [USUAL, LATE, FIXED]],
  ["1 received", [got(USUAL)], []],
  ["2 received", [got(USUAL), got(OFFICIAL)], []],
  ["2 received, 1 late", [got(USUAL), got(LATE)], []],
  ["2 received, 2 late", [got(LATE), got(messagesOf(3).filter(isLate)[0])], []],
  ["1 received, 1 duplicate", [got(USUAL, { count: 2 })], []],
  ["1 received, 2 duplicates", [got(USUAL, { count: 3 })], []],
  ["2 received, 3 duplicates", [got(USUAL, { count: 3 }), got(OFFICIAL, { count: 2 })], []],
  ["1 received, 1 corrected, 1 filled in", [got(FIXED)], [WRONG]],
  ["2 received, 2 corrected", [got(FIXED), got(find("event#030#2"))], []],
  ["1 received, 3 filled in", [got(USUAL)], [LATE, WRONG, FIXED]], // neither late nor corrected: never received
  ["3 received, 1 late, 1 duplicate, 1 corrected, 1 filled in", [got(USUAL, { count: 2, after: 9_000 }), got(LATE), got(FIXED)], [WRONG]],
] as [string, ReceivedMessage[], FeedMessage[]][]) {
  test(`the counters: ${expected}, from ${received.length} received and ${completed.length} completed`, () => {
    expect(countsTextOf(linesFor(received, completed))).toBe(expected);
  });
}

// ---------- A whole loop ----------

/** The rows on screen: the clock, the team, the text, the times and what happened. "~": the text is struck. */
const readRows = (page: Page) => logRows(page).evaluateAll((rows) => rows.map((row) => {
  const [time, team, words, when, fate] = [...row.children].map((cell) => cell.textContent);
  const isStruck = [...row.children[2].children].some((e) => getComputedStyle(e).textDecorationLine === "line-through");
  return [time, team, `${isStruck ? "~" : ""}${words}`, when, fate].join(" | ");
}));

for (const loop of [1, 2]) {
  test(`loop ${loop}, whole: the counters and every line are those of the script`, async ({ page }) => {
    test.slow();
    const { runToTime } = await openFeed(page, 1, loop);
    for (const ms of [startOf(12) + 700, startOf(45) + 100]) {
      await runToTime(ms, loop);
      await expectCounts(page, countsAt(loop, ms));
    }
    await runToTime(END_AT, loop);
    await expectCounts(page, countsAt(loop));
    await logHead(page).click();
    await showAllButton(page).click();
    const planned = messagesOf(loop), sends = feedOf(loop, TIMING);
    const lines = planned.toSorted((a, b) => b.at - a.at || (feedIdOf(a) < feedIdOf(b) ? 1 : -1)).map((message) => {
      const due = message.kind === "event" && message.rev === 1 ? startOf(message.event.sequence) : message.at;
      const count = sends.filter((send) => feedIdOf(send.message) === feedIdOf(message)).length;
      const isFixed = message.kind === "event" && message.rev === 1
        && planned.some((other) => isCorrection(other) && other.kind === "event" && other.event.sequence === message.event.sequence);
      const words = [isCorrection(message) && "Correction", isLate(message) && "Late", count > 1 && "Received twice", isFixed && "Corrected later"].filter(Boolean) as string[];
      return `Due ${(due / 1000).toFixed(1)}, received ${(message.at / 1000).toFixed(1)} | `
        + (words.map((word, i) => (i === 0 ? word : word.toLowerCase())).join(", ") || "Received");
    });
    await expect(logRows(page)).toHaveCount(planned.length);
    expect((await readRows(page)).map((row) => row.split(" | ").slice(3).join(" | "))).toEqual(lines);
  });
}

test("half time of an odd loop: the two baskets of Mills struck, the two corrections, then the official result", async ({ page }) => {
  await LOG_STATES["log-open"](page);
  const received = (id: string) => (plannedAt(id, 1) / 1000).toFixed(1);
  const rows = await readRows(page);
  const clocks = [29, 30].map((sequence) => { const m = find(`event#0${sequence}#1`); return m.kind === "event" ? `Q2 ${m.event.gameClock}` : ""; });
  const twice = (id: string) => feedOf(1, TIMING).filter(({ message }) => feedIdOf(message) === id).length > 1;
  const fate = (id: string, first: string) => (first === "Corrected later" && twice(id) ? "Received twice, corrected later" : twice(id) ? `${first}, received twice` : first);
  const words = (id: string) => { const m = find(id); return m.kind === "event" ? m.event.descriptionEn!.replace(" — ", ", ") : ""; };
  expect(words("event#029#1")).toContain("Mills");
  expect(words("event#029#2")).toContain("Ingles");
  expect(rows.slice(0, 6)).toEqual([
    ` |  | Official result, Top scorer | Due 54.0, received 54.0 | ${twice("official#031") ? "Received twice" : "Received"}`,
    `${clocks[1]} | Australia | ${words("event#030#2")} | Due 50.3, received 50.3 | ${fate("event#030#2", "Correction")}`,
    `${clocks[0]} | Australia | ${words("event#029#2")} | Due 50.3, received 50.3 | ${fate("event#029#2", "Correction")}`,
    `Q2 00:00 |  | End of Q2 | Due 45.0, received ${received("event#031#1")} | ${twice("event#031#1") ? "Received twice" : "Received"}`,
    `${clocks[1]} | Australia | ~${words("event#030#1")} | Due 43.5, received ${received("event#030#1")} | ${fate("event#030#1", "Corrected later")}`,
    `${clocks[0]} | Australia | ~${words("event#029#1")} | Due 42.0, received ${received("event#029#1")} | ${fate("event#029#1", "Corrected later")}`,
  ]);
  expect(rows.filter((row) => row.includes("~"))).toHaveLength(2);
});

// ---------- Messages that come late, twice, or never ----------

test("the sender starts again in the middle of a loop: all is caught up, and nothing more is late", async ({ page }) => {
  const backAt = startOf(45) + 100;
  const { runToTime } = await openFeed(page, 5, 1, { feedDelay: ({ sentAt }) => Math.max(0, backAt - sentAt) });
  await runToTime(backAt - 1);
  await expectCounts(page, NONE);
  await runToTime(backAt);
  const past = messagesOf(1).filter((message) => message.at <= backAt);
  expect(past.filter(isLate).length).toBeGreaterThan(0);
  await expectCounts(page, countsAt(1, backAt)); // as if each one had come at its time
  await logHead(page).click();
  await showAllButton(page).click();
  const caughtUp = past.filter((message) => backAt - message.at >= 2_000);
  const rows = await readRows(page);
  expect(rows).toHaveLength(past.length);
  expect(rows.filter((row) => /caught up/i.test(row))).toHaveLength(caughtUp.length);
  expect(rows.filter((row) => !row.includes(`received ${(backAt / 1000).toFixed(1)} |`))).toEqual([]);
});

/** The server tells it now, alone. The clock of the page does not move: only the message can change the screen. */
const sendAlone = (room: Room, message: FeedMessage, count: number, after = 0) =>
  room.sendFeed([{ ...message, receivedAt: room.startedAt + message.at + after, count }]);

test("a copy that comes alone changes the counter and its line at once", async ({ page }) => {
  const { room } = await openFeed(page, 5);
  await logHead(page).click();
  const [first, ...others] = messagesOf(1).filter((message) => message.at <= startOf(5) + 750), copies = countsAt(1, startOf(5) + 750);
  await expectCounts(page, copies);
  expect([others.length, copies]).toEqual([4, "5 received, 1 duplicate"]);
  const row = logRows(page).filter({ hasText: "Tip-off" });
  await expect(row).toContainText("Received");
  await expect(row).not.toContainText("Received twice");
  sendAlone(room, first, 2);
  await expectCounts(page, "5 received, 2 duplicates");
  await expect(row).toContainText("Received twice");
  sendAlone(room, first, 3);
  await expectCounts(page, "5 received, 3 duplicates");
  await expect(row).toContainText("Received 3 times");
});

test("a completed message that is then received changes its line and the counters at once", async ({ page }) => {
  const missing = find("event#010#1");
  const { room, runToTime } = await openFeed(page, 8, 1, { feedDelay: ({ message }) => (feedIdOf(message) === "event#010#1" ? null : 0) });
  await logHead(page).click();
  const now = missing.at + 3_050;
  await runToTime(now);
  const others = messagesOf(1).filter((message) => message.at <= now).length - 1;
  await expectCounts(page, `${countsAt(1, now).replace(/^\d+/, String(others))}, 1 filled in`);
  const row = logRows(page).filter({ hasText: "Filled in by this page" });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Due 13.5");
  await expect(row).not.toContainText("received");
  await expect(row.locator("span").last()).toHaveCSS("font-weight", "700");
  sendAlone(room, missing, 1, 3_040);
  await expectCounts(page, countsAt(1, now));
  await expect(row).toHaveCount(0);
  await expect(logRows(page).first()).toContainText(`Due 13.5, received ${((missing.at + 3_040) / 1000).toFixed(1)}Caught up`); // the last arrival
});

test("messages that never come: filled in, never counted as received, without a time of arrival", async ({ page }) => {
  const silentAt = startOf(20);
  const { runToTime } = await openFeed(page, 5, 1, { feedDelay: silentFrom(silentAt) });
  await logHead(page).click();
  await runToTime(OFFICIAL_AT + 3_500);
  const known = messagesOf(1).filter((message) => message.at <= OFFICIAL_AT + 500), filled = known.filter((message) => message.at >= silentAt).length;
  await expectCounts(page, `${countsAt(1, silentAt - 1)}, ${filled} filled in`);
  await showAllButton(page).click();
  const rows = await readRows(page);
  expect(rows).toHaveLength(known.length);
  const shown = rows.filter((row) => row.endsWith("| Filled in by this page"));
  expect(shown).toHaveLength(filled);
  expect(shown.join()).not.toContain("received");
  expect(shown.filter((row) => row.includes("~"))).toHaveLength(2); // struck all the same
});

const NOTHING_RECEIVED: Record<string, (page: Page) => Promise<unknown>> = {
  "solo, after a cut": async (page) => {
    const { room, jumpTo } = await openFeed(page, 70);
    room.door = "refused";
    await room.cutConnection();
    await jumpTo(at(20, 2)); // nothing was received in this loop
    await expect(sharedLoop(page, 2)).toBeVisible();
  },
  "a full room": async (page) => {
    await openPage(page, at(20), { isFeedOn: true, door: "refused" });
    await expect(notice(page)).toContainText("Shared play is unavailable.");
  },
  "the local replay": async (page) => {
    const replay = await openLocal(page);
    await replay.playTo(24);
    await expect(localClock(page)).toBeVisible();
  },
  "paused": async (page) => {
    const room = await openPage(page, at(20), { isFeedOn: true, door: "stuck" });
    await expect(sharedLoop(page, 1)).toBeVisible();
    room.feedStatus = "paused";
    room.unblock("open");
    await expectCanJoin(page);
    await room.handled();
    expect(room.watches).toHaveLength(1);
  },
};
for (const [title, open] of Object.entries(NOTHING_RECEIVED)) {
  test(`nothing is received, ${title}: one sentence, no counter, and no word in bold`, async ({ page }) => {
    await open(page);
    await expectCounts(page, NONE);
    await logHead(page).click();
    await expect(logRows(page)).toHaveCount(20);
    for (const row of await readRows(page)) expect(row).toMatch(/\| Due \d+\.\d \| Filled in by this page$/);
    expect(new Set(await logRows(page).evaluateAll((rows) => rows.map((row) => getComputedStyle(row.lastElementChild!).fontWeight)))).toEqual(new Set(["500"]));
  });
}

// ---------- Open, closed, and the focus ----------

test("closed at first, the counters in view. Open, it stays open in the next loop, with its messages only", async ({ page }) => {
  const { runToTime } = await openFeed(page, 70);
  await expect(log(page)).not.toHaveAttribute("open");
  await expect(logTitle(page)).toBeVisible();
  await expect(logHead(page).getByText("received")).toBeVisible();
  await expect(log(page).getByText("This is a replay, so the feed is simulated.")).toBeHidden();
  await expect(logRows(page).first()).toBeHidden();
  await logHead(page).click();
  await expect(log(page).getByText("This is a replay, so the feed is simulated.")).toBeVisible();
  await expect(logRows(page)).toHaveCount(20);
  await runToTime(startOf(4) + 700, 2);
  await expect(sharedLoop(page, 2)).toBeVisible();
  await expect(log(page)).toHaveAttribute("open");
  await expectCounts(page, countsAt(2, startOf(4) + 700));
  await expect(logRows(page)).toHaveCount(4);
  await expect(logRows(page).last()).toContainText("Tip-off");
  await logHead(page).click();
  await expect(log(page)).not.toHaveAttribute("open");
  await runToTime(startOf(5) + 700, 2);
  await expect(log(page)).not.toHaveAttribute("open");
});

test("a loop without the feed in between changes neither", async ({ page }) => {
  const { room, runToTime, jumpTo } = await openFeed(page, 40);
  await logHead(page).click();
  await showAllButton(page).click();
  await expect(logRows(page).nth(20)).toBeVisible();
  room.send({ type: "feed_status", status: "off" });
  await room.handled();
  await expect(log(page)).toBeVisible(); // until the end of the loop
  await runToTime(startOf(2) + 300, 2);
  await expect(log(page)).toHaveCount(0);
  room.send({ type: "feed_status", status: "on" });
  await room.handled();
  await jumpTo(at(40, 3));
  await expect(log(page)).toHaveAttribute("open");
  await expect(logRows(page).nth(20)).toBeVisible();
  await expect(showAllButton(page)).toHaveCount(0);
});

const activeRow = (page: Page) => logRows(page).evaluateAll((rows) => rows.indexOf(document.activeElement as HTMLElement));
const isFocusOnBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe(`${viewport.width} px`, () => {
    test.use({ viewport });

    for (const how of ["click", "Enter"]) {
      test(`more than 20 messages, ${how}: the button shows them all, and the first one it adds takes the focus`, async ({ page }) => {
        const { runToTime } = await openFeed(page, 26);
        await runToTime(startOf(28) + 700);
        const count = messagesOf(1).filter((message) => message.at <= startOf(28) + 700).length;
        await logHead(page).click();
        await expect(logRows(page)).toHaveCount(20);
        await expect(showAllButton(page)).toHaveText(`Show all ${count} messages`);
        await showAllButton(page).scrollIntoViewIfNeeded();
        await showAllButton(page).focus();
        const before = await page.evaluate(() => scrollY), id = await logRows(page).nth(19).innerText();
        if (how === "click") await showAllButton(page).click();
        else await page.keyboard.press("Enter");
        await expect(logRows(page)).toHaveCount(count);
        await expect(showAllButton(page)).toHaveCount(0);
        expect(await activeRow(page)).toBe(20);
        expect(await logRows(page).nth(19).innerText()).toBe(id);
        // It takes the place of the button. At most, the page moves by its height.
        const row = (await logRows(page).nth(20).boundingBox())!;
        expect(Math.abs(await page.evaluate(() => scrollY) - before)).toBeLessThanOrEqual(row.height + 14);
        expect(row.y).toBeGreaterThanOrEqual((await page.getByRole("banner").boundingBox())!.height);
        expect(row.y + row.height).toBeLessThanOrEqual(viewport.width < 900 ? (await panel(page).boundingBox())!.y : viewport.height);

        await runToTime(startOf(30) + 700); // the same message keeps it
        expect(await activeRow(page)).toBeGreaterThan(20);
        await page.keyboard.press("Tab");
        await expect(page.getByRole("contentinfo").getByRole("link").first()).toBeFocused();
        // In the next loop too, the button never comes back.
        await runToTime(startOf(28) + 700, 2);
        await expect(logRows(page)).toHaveCount(messagesOf(2).filter((message) => message.at <= startOf(28) + 700).length);
        await expect(showAllButton(page)).toHaveCount(0);
      });
    }

    for (const target of ["a line", "the button"]) {
      test(`the next loop removes ${target} that has the focus: the title takes it, never the page`, async ({ page }) => {
        const { runToTime } = await openFeed(page, 70);
        await logHead(page).click();
        await showAllButton(page).focus();
        if (target === "a line") await page.keyboard.press("Enter");
        expect(await isFocusOnBody(page)).toBe(false);
        await runToTime(startOf(2) + 700, 2);
        await expect(sharedLoop(page, 2)).toBeVisible();
        await expect(logHead(page)).toBeFocused();
      });
    }
  });
}

// ---------- The two mentions ----------

/** The title is in view: under the header, and nothing is over it. */
const expectTitleInView = (page: Page) => expect.poll(() => logTitle(page).evaluate((title) => {
  const { left, top, bottom, height } = title.getBoundingClientRect();
  const shown = document.elementFromPoint(left + 5, top + height / 2);
  return top >= document.querySelector("header")!.getBoundingClientRect().bottom && bottom <= innerHeight && title.contains(shown);
})).toBe(true);

const MENTIONS: Record<string, (page: Page) => Locator> = { "the header": headerMention, "the scoring plays": playsMention };

for (const [width, height, hasNotice] of [[390, 844, false], [390, 844, true], [1440, 900, false]] as const) {
  for (const [place, mention] of Object.entries(MENTIONS)) {
    for (const how of ["click", "Enter"]) {
      test(`${width} px${hasNotice ? ", with a message" : ""}: the mention of ${place}, ${how}, opens the log and goes there, twice`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        const { room } = await openFeed(page, 40);
        if (hasNotice) {
          await joinAsLee(page);
          room.replace();
          await expect(notice(page)).toHaveText("You're now playing in another tab.");
        }
        await expect(mention(page)).toHaveAttribute("href", "#feed-log");
        const follow = async () => {
          if (how === "click") return mention(page).click();
          await mention(page).focus();
          await page.keyboard.press("Enter");
        };
        for (let i = 0; i < 2; i++) {
          await follow();
          await expect(log(page)).toHaveAttribute("open");
          await expectTitleInView(page);
          await page.clock.runFor(600); // the page is rendered again, and the log stays open
          await expect(log(page)).toHaveAttribute("open");
          await page.evaluate(() => scrollTo(0, 0));
          await expect(logTitle(page)).not.toBeInViewport();
        }
      });
    }
  }
}

for (const width of [320, 390, 899, 900, 1024, 1440]) {
  test(`${width} px: 48 px to press on both mentions, and they move nothing`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await openFeed(page, 40);
    await expectFontsLoaded(page);
    for (const mention of Object.values(MENTIONS)) {
      expect((await mention(page).boundingBox())!.height).toBeGreaterThanOrEqual(48);
      // What a finger finds: nothing covers a part of it.
      await mention(page).evaluate((link) => link.scrollIntoView({ block: "center" }));
      expect(await mention(page).evaluate((link) => {
        const { left, top, width: wide, height } = link.getBoundingClientRect();
        let pressed = 0;
        for (let y = 0; y < height; y++) if (link.contains(document.elementFromPoint(left + wide / 2, top + y + .5))) pressed += 1;
        return pressed;
      })).toBeGreaterThanOrEqual(48);
    }
    // The same page with plain texts in their place, as it was before the links.
    const measure = () => page.evaluate(() => [...document.querySelectorAll("header, header > *, main > *, [aria-labelledby=plays-title] h2, [aria-labelledby=plays-title] li")].map((e) => {
      const { x, y, width: wide, height } = e.getBoundingClientRect();
      return [x, y, wide, height].map((n) => Math.round(n * 10) / 10);
    }));
    const before = await measure();
    expect(before.length).toBeGreaterThan(15);
    await page.evaluate(() => {
      for (const [selector, tag] of [["header a", "span"], ["[aria-labelledby=plays-title] a", "p"]]) {
        const link = document.querySelector(selector)!, plain = document.createElement(tag);
        plain.className = link.className.split(" ")[0];
        plain.textContent = link.textContent;
        link.replaceWith(plain);
      }
    });
    expect(await measure()).toEqual(before);
    await page.goto("about:blank"); // React does not know these elements
  });
}

// ---------- What is never there ----------

test("nothing in the log is announced", async ({ page }) => {
  await LOG_STATES["log-open"](page);
  expect(await log(page).evaluate((e) => [
    e.closest("[aria-live], [role=status], [role=log], [role=alert]"), e.querySelector("[aria-live], [role=status], [role=log], [role=alert], output"),
  ])).toEqual([null, null]);
  await expect(logHead(page).locator("svg")).toHaveAttribute("aria-hidden", "true");
});

/** Whether the log, a link to it or one of its texts has ever been on the page. To call before it opens. */
async function watchLog(page: Page) {
  const patterns = Object.entries(TEXTS).filter(([id]) => id.startsWith("log."))
    .map(([, words]) => `^${words.replace(/[.*+?^$()[\]\\|]/g, "\\$&").replace(/\{\w+\}/g, ".+")}$`);
  expect(patterns.length).toBe(25);
  await page.addInitScript((sources) => {
    const seen = new Set<string>(), texts = sources.map((source) => new RegExp(source));
    Object.assign(window, { seen, count: 0 });
    new MutationObserver(() => {
      if (document.querySelector("#feed-log, details, a[href*=feed-log]")) seen.add("the log or a link");
      for (const e of document.querySelectorAll("body *:not(script)")) {
        const words = e.textContent ?? "";
        if (words && texts.some((pattern) => pattern.test(words))) seen.add(words);
      }
      (window as unknown as { count: number }).count += 1;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, patterns);
  return () => page.evaluate(() => {
    const { seen, count } = window as unknown as { seen: Set<string>; count: number };
    return { seen: [...seen], isWatched: count > 0 };
  });
}

for (const isFeedOn of [undefined, false]) {
  test(`the switch at ${isFeedOn}: a whole loop without the log, a link to it or any of its texts`, async ({ page }) => {
    test.slow();
    const seen = await watchLog(page);
    const { run } = await openSynced(page, at(1), { isFeedOn });
    await run(timeIn(2) + 2_000);
    await expect(sharedLoop(page, 2)).toBeVisible();
    await expect(plays(page).getByText("Latest first")).toBeVisible();
    expect(await seen()).toEqual({ seen: [], isWatched: true });
  });
}

test("nor while the page loads", async ({ page }) => {
  const seen = await watchLog(page);
  await openPage(page, at(40), { isFeedOn: true, anchor: ["silent"] });
  await expect(loadingMain(page)).toBeVisible();
  expect((await seen()).seen).toEqual([]);
});

test("nor on the page of the campaign", async ({ page }) => {
  const seen = await watchLog(page);
  await openCampaign(page, { days: [] });
  await expect(page.getByText("No views yet.")).toBeVisible();
  expect((await seen()).seen).toEqual([]);
});

// ---------- Layout and accessibility ----------

const WIDTHS = [320, 360, 390, 412, 600, 899, 900, 1024, 1200, 1440];

for (const state of ["log-closed", "log-open", "log-filled", "log-none"]) {
  test(`layout from 320 to 1440 px: ${state}`, async ({ page }) => {
    await LOG_STATES[state](page);
    await expectFontsLoaded(page);
    if (state !== "log-closed") await showAllButton(page).click();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      const { flaws, band } = await log(page).evaluate((zone) => {
        const flaws: string[] = [], { left, right } = zone.getBoundingClientRect();
        if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
        for (const e of zone.querySelectorAll<HTMLElement>("summary, summary > *, p, li, li > *, s, button")) {
          const box = e.getBoundingClientRect();
          if (!e.checkVisibility() || box.width === 0 || e.closest(".sr")) continue;
          if (box.left < left - 1 || box.right > right + 1) flaws.push(`"${e.textContent}" leaves the screen`);
          if (!(e instanceof SVGElement) && getComputedStyle(e).display !== "inline" && e.scrollWidth > e.clientWidth + 1 && !e.querySelector(".sr")) flaws.push(`"${e.textContent}" is cut`);
        }
        // Two cells of a row never touch.
        for (const row of zone.querySelectorAll("li")) {
          const cells = [...row.children].map((e) => e.getBoundingClientRect()).filter((box) => box.width > 0 && box.height > 0);
          for (const [i, p] of cells.entries()) for (const q of cells.slice(i + 1)) {
            if (p.left < q.right - 1 && q.left < p.right - 1 && p.top < q.bottom - 1 && q.top < p.bottom - 1) flaws.push(`"${row.textContent}" has cells that touch`);
          }
        }
        return { flaws, band: [left, right - left] };
      });
      expect.soft(flaws, `${width} px`).toEqual([]);
      expect.soft(band, `${width} px`).toEqual([0, width]);
      const plain = log(page).getByText("Received", { exact: true }).first();
      if (state === "log-open") await expect.soft(plain, `${width} px`)[width < 900 ? "toBeHidden" : "toBeVisible"]();
    }
    await expect(page.locator("main > :last-child")).toHaveAttribute("id", "feed-log");
  });
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const [state, open] of Object.entries(LOG_STATES)) {
        test(`accessibility: ${state}`, async ({ page }) => {
          await open(page);
          await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
          const isOpen = await log(page).getAttribute("open");
          expect(await violationsOf(page)).toEqual([]);
          expect(await log(page).getAttribute("open")).toBe(isOpen); // the state has not changed meanwhile
        });
      }
    });
  }
}
