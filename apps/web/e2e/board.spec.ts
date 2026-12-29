// The leaderboard: the marks of each row, my row, the note, the sentence under the list and the layout.
import { expect, test, type Page } from "@playwright/test";
import {
  untilRejoining, expectRejoining, checkConsoleAfterEachTest, durationOf, expectJoined, expectMarks, expectMe, expectPicks, expectPoints,
  expectRetryAfter, expectStandings, finalLabel, joinAsLee, leaderboard, line, msBetween, myRow, notice, openLocal, openPage, openSynced, option,
  panel, pick, plays, scoresStatus, sharedLoop, standingRows, standings, submitName, untilArmed,
} from "./app";
import { ALONE, ANSWERS, BOARD_STATES, BRONZE, H1, LONG, Q1, crowd, openRejoining, openRoom, openRoomIn } from "./boardStates";
import { LEE } from "./panelStates";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const BOTS_AT_0 = { Chalk: "", Flip: "", Rebel: "" };
const RESULTS = [16, 31, 72];
const TO_COME = "toCome toCome toCome";
const RECONNECTING = "Connection lost. Reconnecting…", REJOINING = "Getting your spot back…";
const SOLO = "Shared play is unavailable. You're playing solo against the CPUs.";

/** The line has moved there: the leaderboard, drawn at the same time, too. */
const expectSequence = (page: Page, sequence: number) => expect(line(page).locator(`[data-now="${sequence}"]`)).toBeVisible();

// ---------- Marks ----------

test.describe("marks", () => {
  test("rows of the server: a result shows once the server counts it", async ({ page }) => {
    const { room, jumpTo } = await openRoomIn(page, 15);
    const expectAll = (Lee: string, Bob: string, Cobra: string, none: string, Rebel: string, Chalk: string) =>
      expectMarks(page, { Lee, Bob, Cobra, "Chloé": none, Rebel, Chalk } as Parameters<typeof expectMarks>[1]);
    await expectAll(TO_COME, TO_COME, TO_COME, TO_COME, TO_COME, TO_COME);
    room.syncAnswer = "silent";

    const late: Record<number, string> = { 16: "? toCome toCome", 31: "? toCome", 72: "?" };
    const counted: Record<number, string[]> = {
      16: ["correct", "missed", "correct", "none", "correct", "missed"],
      31: ["missed", "correct", "correct", "none", "missed", "missed"],
      72: ["correct", "correct", "missed", "none", "correct", "missed"],
    };
    const known = ["", "", "", "", "", ""];
    for (const [i, sequence] of RESULTS.entries()) {
      await jumpTo(at(sequence));
      await expectSequence(page, sequence);
      const [a, b, c, d, e, f] = known.map((marks) => marks + late[sequence]);
      await expectAll(a, b, c, d, e, f);

      room.knows(ANSWERS);
      room.sendStandings();
      room.syncAnswer = "silent";
      counted[sequence].forEach((mark, row) => { known[row] += `${mark} `; });
      const [g, h, j, k, l, m] = known.map((marks) => (marks + "toCome ".repeat(2 - i)).trim());
      await expectAll(g, h, j, k, l, m);
    }
  });

  test("rows of the page: a result shows at once for me and the CPUs, and for the others if nobody has answered", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, at(5));
    room.syncAnswer = "silent";
    await expectMarks(page, { You: TO_COME, Zed: TO_COME, Rebel: TO_COME });
    await pick(page, "Australia");
    await jumpTo(at(16));
    await expectMarks(page, {
      You: "correct toCome toCome", Zed: "none toCome toCome", Rebel: "correct toCome toCome", Chalk: "missed toCome toCome",
    });
    await jumpTo(at(18));
    await pick(page, "Mills");
    room.sendPicked("Zed", H1);
    room.sendRoster(["Zed", "Max"]);
    await jumpTo(at(31));
    // Zed has answered, and nobody knows what. About Max, nothing is certain.
    await expectMarks(page, {
      You: "correct missed toCome", Zed: "none ? toCome", Max: "none ? toCome", Rebel: "correct missed toCome", Chalk: "missed missed toCome",
    });
    await jumpTo(at(72));
    await expectMarks(page, { You: "correct missed none", Zed: "none ? ?", Rebel: "correct missed correct" });
    await expectPoints(page, 10);
  });

  test("a visitor next to the rows of the server: my own choices, at once", async ({ page }) => {
    const { room, jumpTo } = await openRoom(page, 5);
    await pick(page, "Australia");
    room.syncAnswer = "silent";
    await jumpTo(at(16));
    await expectMarks(page, { You: "correct toCome toCome", Bob: "? toCome toCome", Rebel: "? toCome toCome" });
    await expectStandings(page, ["1 You 10", "2 Bob 0", "2 Chalk 0", "2 Chloé 0", "2 Cobra 0", "2 Flip 0", "2 Lee 0", "2 Rebel 0"]);
  });

  test("the server is slightly ahead: its marks come with its points", async ({ page }) => {
    const { room } = await openRoomIn(page, 15);
    room.position = at(16);
    room.sendStandings();
    await expectMarks(page, { Cobra: "correct toCome toCome", Bob: "missed toCome toCome", Rebel: "correct toCome toCome" });
    await expect(myRow(page, "Lee")).toContainText("10");
  });

  test("added to the rows of the server, I have no mark that my points do not show", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, at(5));
    room.send(standings(at(5), ["1 Bob 0"], { picked: [Q1, "Bob"] }));
    await joinAsLee(page);
    await pick(page, "Australia");
    room.syncAnswer = "silent";
    await jumpTo(at(16));
    await expectSequence(page, 16);
    await expectMarks(page, { Lee: "? toCome toCome", Zed: "? toCome toCome", Bob: "? toCome toCome" });
    await jumpTo(at(31));
    await expectMarks(page, { Lee: "? none toCome" });
    await expectPoints(page, 0);
  });

  test("after a reload without a connection, the picks that the server may have are not called missing", async ({ page }) => {
    const room = await openPage(page, at(5), { storage: LEE, door: "refused" });
    for (const delay of [2000, 4000, 8000, 15000]) await expectRetryAfter(page, "socket", delay);
    await expect(notice(page)).toHaveText(SOLO);
    await expectSequence(page, 24);
    await expectMarks(page, { Lee: "? toCome toCome", Rebel: "correct toCome toCome" });
    expect(room.joins).toEqual([]);
  });
});

// ---------- The points and the marks agree ----------

declare const window: Window & typeof globalThis & { broken: string[]; seen: Set<string> };

/** At every change of the leaderboard: 10 points for each correct mark, on every row. To call before the page opens. */
async function watchPoints(page: Page) {
  await page.addInitScript(() => {
    window.broken = [];
    window.seen = new Set();
    new MutationObserver(() => {
      for (const row of document.querySelectorAll("section[aria-labelledby=board-title] li")) {
        const points = Number(row.lastElementChild!.textContent), marks = [...row.querySelectorAll("svg")].map((svg) => svg.dataset.mark);
        const text = `${row.children[1].textContent} ${points}: ${marks.join(" ")}`;
        window.seen.add(text);
        if (marks.length !== 3 || points !== 10 * marks.filter((mark) => mark === "correct").length) window.broken.push(text);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-mark"] });
  });
  return async (shown: string[]) => {
    expect(await page.evaluate(() => window.broken)).toEqual([]);
    expect(await page.evaluate(() => [...window.seen])).toEqual(expect.arrayContaining(shown)); // the watch has seen the rows change
  };
}

type App = Awaited<ReturnType<typeof openSynced>>;

const LATE_MS = 3_000;

/** Plays every sequence up to `last`. The server answers the requests that follow a result 3 seconds late. */
async function playLate(page: Page, { room, run }: App, from: number, last: number, onSequence: Record<number, () => Promise<unknown> | void> = {}) {
  let spent = 0;
  for (let sequence = from + 1; sequence <= last; sequence++) {
    if (RESULTS.includes(sequence)) room.syncAnswer = "silent";
    await run(durationOf(sequence - 1) - spent);
    spent = 0;
    await expectSequence(page, sequence);
    await onSequence[sequence]?.();
    const isLong = RESULTS.includes(sequence) && durationOf(sequence) > LATE_MS; // the half-time: the answer comes before the next event
    if (isLong) {
      await run(LATE_MS);
      spent = LATE_MS;
    }
    if (isLong || RESULTS.includes(sequence - 2) || sequence === 73) {
      room.knows(ANSWERS);
      room.sendStandings();
    }
  }
}

const FINAL = {
  Lee: "correct missed correct", Bob: "missed correct correct", Cobra: "correct correct missed", "Chloé": "none none none",
  Rebel: "correct missed correct", Chalk: "missed missed missed",
} as const;
const ROWS_SEEN = ["LeeYou 10: correct unknown unknown", "LeeYou 10: correct missed unknown", "LeeYou 20: correct missed correct",
  "Bob 0: missed unknown unknown", "Cobra 20: correct correct unknown"];

test.describe("10 points for each correct mark, at every change", () => {
  test("a whole loop, with standings that come late", async ({ page }) => {
    const expectAgreement = await watchPoints(page);
    const app = await openSynced(page, at(1)), { room, jumpToBreak, jumpTo } = app;
    room.others = ["Bob", "Cobra", "Chloé"];
    room.sendRoster();
    await submitName(page, "Lee");
    await expectJoined(page, 4);
    room.knows(ANSWERS);
    const others = (id: string) => ["Bob", "Cobra"].forEach((name) => room.sendPicked(name, id));
    await playLate(page, app, 1, 73, {
      4: async () => { others(Q1); await pick(page, "Australia"); },
      18: async () => { others(H1); await pick(page, "Fournier"); },
      33: async () => { others(BRONZE); await pick(page, "France"); },
    });
    await expectMarks(page, FINAL);
    await jumpToBreak(1);
    await expectMarks(page, FINAL);
    await jumpTo(at(2, 2));
    await expectMarks(page, { Lee: TO_COME, Bob: TO_COME, Rebel: TO_COME });
    await expectAgreement(ROWS_SEEN);
  });

  test("a page opened in the middle of a loop", async ({ page }) => {
    const expectAgreement = await watchPoints(page);
    const room = await openRejoining(page, 20, false);
    room.sendJoined("Lee");
    room.knows(ANSWERS);
    await expectJoined(page, 4);
    room.sendStandings();
    await expectMarks(page, { Lee: "correct toCome toCome", Bob: "missed toCome toCome" });
    room.syncAnswer = "silent";
    await page.clock.runFor(msBetween(20, 32));
    room.position = at(32);
    await expectSequence(page, 32);
    await expectMarks(page, { Lee: "correct ? toCome", Bob: "missed ? toCome" });
    room.knows(ANSWERS);
    room.sendStandings();
    await expectMarks(page, { Lee: "correct missed toCome", Bob: "missed correct toCome" });
    await expectAgreement(ROWS_SEEN.filter((row) => row.includes("unknown")));
  });

  test("after a cut that hides a result", async ({ page }) => {
    const expectAgreement = await watchPoints(page);
    const app = await openRoomIn(page, 28), { room, run } = app;
    room.door = "stuck";
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await run(msBetween(28, 32));
    await expectSequence(page, 32);
    await expectMarks(page, { Lee: "correct ? toCome", Bob: "missed ? toCome", Rebel: "correct ? toCome" });
    room.unblock("open");
    await expectJoined(page, 4);
    await expectMarks(page, { Lee: "correct missed toCome", Bob: "missed correct toCome", Rebel: "correct missed toCome" });
    await expectAgreement(["LeeYou 10: correct missed unknown", "Bob 10: missed correct unknown"]);
  });

  test("playing solo once the connection is given up", async ({ page }) => {
    const expectAgreement = await watchPoints(page);
    const { room } = await openRoomIn(page, 5);
    room.door = "refused";
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    for (const delay of [2000, 4000, 8000, 15000]) await expectRetryAfter(page, "socket", delay);
    await expect(notice(page)).toHaveText("Shared play is unavailable. You're playing solo against the CPUs.");
    await expectMarks(page, { Lee: "correct toCome toCome", Rebel: "correct toCome toCome", Chalk: "missed toCome toCome" });
    await expectAgreement(["LeeYou 10: correct unknown unknown"]);
  });

  test("the local replay", async ({ page }) => {
    const expectAgreement = await watchPoints(page);
    const replay = await openLocal(page);
    for (const [sequence, name] of [[4, "Australia"], [18, "Fournier"], [33, "France"]] as const) {
      await replay.playTo(sequence);
      await pick(page, name);
    }
    await replay.playTo(73);
    await expectMarks(page, { You: `${FINAL.Lee}~`, Rebel: `${FINAL.Rebel}~`, Chalk: `${FINAL.Chalk}~` });
    await replay.playToBreak();
    await replay.runInBreak(6_000); // the last result is official
    await expectMarks(page, { You: FINAL.Lee, Rebel: FINAL.Rebel, Chalk: FINAL.Chalk });
    await replay.playToNextLoop();
    await expectMarks(page, { You: TO_COME, Rebel: TO_COME });
    await expectAgreement(["You 10: correct unknown unknown", "You 10: correct missed unknown", "You 20: correct missed correct"]);
  });
});

// ---------- Choices ----------

test("neither a mark nor a choice tells the pick of someone else before picks close", async ({ page }) => {
  const { room, jumpTo } = await openRoomIn(page, 40);
  const hidden = { Lee: "France", Bob: "Picked", Cobra: "Picked", "Chloé": "", ...BOTS_AT_0 };
  const marks = { Bob: "missed correct toCome", Cobra: "correct correct toCome", "Chloé": "none none toCome", Rebel: "correct missed toCome" } as const;
  await expectPicks(page, hidden);
  await expectMarks(page, marks);
  // A choice that the server would tell too early stays hidden.
  const early = { ...ANSWERS };
  room.send(standings(at(40), ["1 Cobra 20", "2 Bob 10", "2 Lee 10", "2 Rebel 10", "5 Chalk 0", "5 Chloé 0", "5 Flip 0"],
    { picks: early, picked: [BRONZE, "Bob", "Cobra", "Lee"] }));
  await room.handled();
  for (const sequence of [41, 59]) {
    await jumpTo(at(sequence));
    await expectSequence(page, sequence);
    await expectPicks(page, hidden);
    await expectMarks(page, marks);
  }
  const html = await leaderboard(page).innerHTML();
  expect(html.match(/France|Australia/g)).toEqual(["France"]); // mine
  await jumpTo(at(60));
  await expectSequence(page, 60);
  await expectPicks(page, { ...hidden, Bob: "France", Cobra: "Australia", Chalk: "Australia", Flip: "Australia", Rebel: "France" });
  await expectMarks(page, marks);
});

test("no choice is shown during the break, mine included", async ({ page }) => {
  const { jumpTo, jumpToBreak, room } = await openRoomIn(page, 65);
  await jumpTo(at(73));
  await expectSequence(page, 73);
  room.sendStandings();
  await expectPicks(page, { Lee: "France", Bob: "France", Cobra: "Australia", "Chloé": "", Chalk: "Australia", Flip: "Australia", Rebel: "France" });
  await jumpToBreak(1);
  await expectPicks(page, { Lee: "", Bob: "", Cobra: "", "Chloé": "", ...BOTS_AT_0 });
  await expectMarks(page, FINAL);
});

// ---------- My row ----------

test.describe("my row, while I get my spot back", () => {
  test("after a reload, it comes with the answer of the server", async ({ page }) => {
    const room = await openRejoining(page, 40, false);
    room.sendRoster(["Bob", "Cobra", "Chloé", "Lee"]); // my previous connection may still be counted
    await room.handled();
    await expect(myRow(page, "Lee")).toHaveCount(0);
    await expectStandings(page, ["1 Cobra 20", "2 Bob 10", "2 Rebel 10", "4 Chalk 0", "4 Chloé 0", "4 Flip 0"]);
    room.knows(ANSWERS);
    room.sendJoined("Lee");
    await expectStandings(page, ["1 Cobra 20", "2 Bob 10", "2 Lee 10", "2 Rebel 10", "5 Chalk 0", "5 Chloé 0", "5 Flip 0"]);
  });

  test("before any standings, the page does not add it either", async ({ page }) => {
    await openPage(page, at(20), { storage: LEE, door: "stuck" });
    await expect(sharedLoop(page, 1)).toBeVisible();
    await expectRejoining(page);
    await expectStandings(page, ["1 Rebel 10", "2 Chalk 0", "2 Flip 0"]);
  });

  test("it is there if the standings have it", async ({ page }) => {
    await openRejoining(page, 40, true);
    await expect(myRow(page, "Lee")).toContainText("10");
    await expectMarks(page, { Lee: "correct missed toCome" });
  });

  test("after a reload without a connection, it only comes back once I play solo", async ({ page }) => {
    await openPage(page, at(20), { storage: LEE, door: "refused" });
    for (const delay of [2000, 4000, 8000, 15000]) {
      await expect(notice(page)).toHaveText(RECONNECTING);
      await expectMe(page, "Lee");
      await expect(standingRows(page)).toHaveCount(3); // the CPUs
      await expect(myRow(page, "Lee")).toHaveCount(0);
      await expectRetryAfter(page, "socket", delay);
    }
    await expect(notice(page)).toHaveText(SOLO);
    await expectStandings(page, ["1 Rebel 10", "2 Chalk 0", "2 Flip 0", "2 Lee 0"]);
    await expectMe(page, "Lee Rank 2 0 pts");
  });

  for (const isKnown of [true, false]) {
    test(`a cut before the server answers changes nothing: it ${isKnown ? "stays if the standings have it" : "is still not there"}`, async ({ page }) => {
      const room = await openRejoining(page, 40, isKnown);
      await expectMe(page, "Lee");
      room.door = "stuck";
      await room.cutConnection();
      await expect(notice(page)).toHaveText(RECONNECTING);
      await expect(myRow(page, "Lee")).toHaveCount(isKnown ? 1 : 0);
      await expectMe(page, isKnown ? "Lee Rank 2 10 pts" : "Lee");
      if (isKnown) await expectMarks(page, { Lee: "correct missed toCome" });

      await expectRetryAfter(page, "socket", 2000);
      await expect.poll(() => room.connections).toBe(2);
      await expect(myRow(page, "Lee")).toHaveCount(isKnown ? 1 : 0);
      room.unblock("open");
      await expect.poll(() => room.joins.length).toBe(2);
      await expectRejoining(page);
      await room.handled();
      await expect(myRow(page, "Lee")).toHaveCount(isKnown ? 1 : 0);
      await expectMe(page, "Lee");

      room.knows(ANSWERS);
      room.sendJoined("Lee");
      await expect(myRow(page, "Lee")).toContainText("10");
      await expectMe(page, "Lee Rank 2 10 pts");
    });
  }

  test("after a simple cut, it stays with its points", async ({ page }) => {
    const { room } = await openRoomIn(page, 40);
    await expectMe(page, "Lee Rank 2 10 pts");
    room.door = "stuck";
    room.joinAnswer = "silent";
    await room.cutConnection();
    await expect(notice(page)).toHaveText(RECONNECTING);
    await expect(myRow(page, "Lee")).toContainText("10");
    await expectMe(page, "Lee Rank 2 10 pts");
    await expectRetryAfter(page, "socket", 2000);
    await expect.poll(() => room.connections).toBe(2);
    await expectMe(page, "Lee Rank 2 10 pts");
    room.unblock("open");
    await expectRejoining(page);
    await expect(myRow(page, "Lee")).toContainText("10");
  });

  test("after a simple cut, a row that the page computes stays with its points", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, at(5));
    await joinAsLee(page);
    await pick(page, "Australia");
    room.syncAnswer = "silent";
    await jumpTo(at(18));
    await expectPoints(page, 10);
    room.door = "stuck";
    await room.cutConnection();
    await expect(notice(page)).toHaveText(RECONNECTING);
    await expect(myRow(page, "Lee")).toContainText("10");
    await expectPoints(page, 10);
  });

  test("after a cut, it stays", async ({ page }) => {
    const { room } = await openSynced(page, at(5));
    await joinAsLee(page);
    await pick(page, "Australia");
    room.joinAnswer = "silent";
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await expect(myRow(page, "Lee")).toBeVisible();
    await expectRetryAfter(page, "socket", 2000);
    await expectRejoining(page);
    await room.handled();
    await expect(myRow(page, "Lee")).toContainText("Australia");
  });
});

test.describe("the note, while I get my spot back", () => {
  test("says so after 400 ms, not before", async ({ page }) => {
    const room = await openPage(page, at(5), { storage: LEE, door: "stuck" });
    await untilRejoining(page);
    await page.clock.runFor(399);
    await expect(notice(page)).toHaveText("");
    await expect(scoresStatus(page)).toHaveText("");
    await expect(leaderboard(page).getByText("This loop")).toBeVisible();
    await page.clock.runFor(1);
    await expect(notice(page)).toHaveText(REJOINING);
    await expect(scoresStatus(page)).toHaveText("Updating points…");
    await expect(leaderboard(page).getByText("This loop")).toHaveCount(0);
    room.unblock("open");
    await expectJoined(page);
    await expect(scoresStatus(page)).toHaveText("");
  });

  test("starts again at 0 after each connection", async ({ page }) => {
    const { room } = await openSynced(page, at(5));
    await joinAsLee(page);
    room.joinAnswer = "silent";
    for (let i = 0; i < 2; i++) {
      await room.cutConnection();
      await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
      await expect(scoresStatus(page)).toHaveText("");
      await untilArmed(page, 400, () => expectRetryAfter(page, "socket", 2000 * (i + 1)));
      await untilRejoining(page);
      await room.handled();
      await page.clock.runFor(399);
      await expect(notice(page)).toHaveText(RECONNECTING);
      await expect(scoresStatus(page)).toHaveText("");
      await page.clock.runFor(1);
      await expect(notice(page)).toHaveText(REJOINING);
      await expect(scoresStatus(page)).toHaveText("Updating points…");
    }
  });
});

test("the note about old points carries a symbol, the others do not", async ({ page }) => {
  await BOARD_STATES.stale(page);
  await expect(scoresStatus(page).locator("[data-mark=error]")).toBeVisible();
  await expect(scoresStatus(page)).toHaveCSS("color", "rgb(179, 38, 30)");
  await page.reload();
  await expect(notice(page)).toHaveText("");
  await expect(scoresStatus(page).locator("svg")).toHaveCount(0);
});

// ---------- Alone ----------

test.describe("the sentence under the list", () => {
  const sentence = (page: Page) => leaderboard(page).getByText(ALONE);

  test("alone in the room, then two", async ({ page }) => {
    const { room } = await openRoomIn(page, 5, { others: [], answers: {} });
    await expect(sentence(page)).toBeVisible();
    room.sendRoster(["Lee", "Zoe"]);
    await expect(sentence(page)).toHaveCount(0);
    room.sendRoster(["Lee"]);
    await expect(sentence(page)).toBeVisible();
    room.door = "stuck";
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await expect(sentence(page)).toHaveCount(0);
  });

  test("not before the server has told who is there", async ({ page }) => {
    const { room } = await openSynced(page, at(5));
    room.sendRoster([]);
    room.joinAnswer = "silent";
    await submitName(page, "Lee");
    await expect.poll(() => room.joins.length).toBe(1);
    room.send({ type: "joined", name: "Lee", cycleIndex: 1, seq: 5, picks: {} });
    await expect(myRow(page, "Lee")).toBeVisible();
    await expect(sentence(page)).toHaveCount(0);
    room.sendRoster(["Lee"]);
    await expect(sentence(page)).toBeVisible();
  });

  test("not while the list has the row of a player who has left", async ({ page }) => {
    const { room } = await openRoomIn(page, 40);
    room.sendRoster(["Lee"]);
    await expect(leaderboard(page).getByText("Bob")).toBeVisible();
    await expect(standingRows(page)).toHaveCount(7);
    await expect(sentence(page)).toHaveCount(0);
  });

  test("never for a visitor", async ({ page }) => {
    await openRoom(page, 5, { others: [], answers: {} });
    await expect(standingRows(page)).toHaveCount(4);
    await expect(sentence(page)).toHaveCount(0);
  });

  test("never without a connection", async ({ page }) => {
    await openPage(page, at(5), { door: "refused" });
    await expect(notice(page)).toContainText("Shared play is unavailable.");
    await expect(standingRows(page)).toHaveCount(4);
    await expect(sentence(page)).toHaveCount(0);
  });
});

// ---------- Layout ----------

const SIZES = [[360, 844], [390, 844], [899, 844], [900, 844], [1200, 844], [1440, 900], [1440, 680]];
const LEAST_ROOM = 4; // px. The width of the letters changes a little from one system to another

/** What is cut, leaves the leaderboard or is not aligned, and every line of text that has less than 4 px left. */
const flawsOf = (page: Page) => leaderboard(page).evaluate((zone, leastRoom) => {
  const flaws: string[] = [], outer = zone.getBoundingClientRect();
  if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  const textBox = (e: Element) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    return range.getBoundingClientRect();
  };
  for (const e of zone.querySelectorAll<HTMLElement>("*:not(.sr)")) {
    const box = e.getBoundingClientRect();
    if (box.left < outer.left - 1 || box.right > outer.right + 1) flaws.push(`${e.tagName} "${e.textContent}" leaves the leaderboard`);
    if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline") flaws.push(`${e.tagName} "${e.textContent}" is cut`);
  }
  const rooms: [string, number][] = [];
  const columns = [0, 2, 3, 4].map(() => new Set<number>());
  for (const row of zone.querySelectorAll("li")) {
    const [rank, name, marks, pick, points] = row.children, of = `of "${name.textContent}"`;
    for (const [what, cell] of [["rank", rank], ["pick", pick], ["points", points]] as const) {
      if (cell.textContent) rooms.push([`the ${what} ${of}`, cell.getBoundingClientRect().width - textBox(cell).width]);
    }
    [rank, marks, pick, points].forEach((cell, i) => columns[i].add(Math.round(cell.getBoundingClientRect().left)));
    if (name.getBoundingClientRect().width < 90) flaws.push(`the name ${of} has less than 90 px`);
    const text = name.firstElementChild!, lines = new Set([...(() => {
      const range = document.createRange();
      range.selectNodeContents(text);
      return range.getClientRects();
    })()].map((rect) => Math.round(rect.top)));
    // A short name stays on one line, with some room left.
    if (text.textContent!.length <= 12) {
      if (lines.size > 1) flaws.push(`the name ${of} is on ${lines.size} lines`);
      rooms.push([`the name ${of}`, name.getBoundingClientRect().right - name.lastElementChild!.getBoundingClientRect().right]);
    }
    if (textBox(text).bottom > row.getBoundingClientRect().bottom + 1) flaws.push(`the name ${of} leaves its row`);
  }
  columns.forEach((lefts, i) => { if (lefts.size > 1) flaws.push(`column ${i} is not aligned: ${[...lefts].join(", ")}`); });
  const [title, note] = zone.firstElementChild!.children;
  rooms.push(["the note", note.getBoundingClientRect().left - textBox(title).right - 12]);
  for (const [what, room] of rooms) if (room < leastRoom) flaws.push(`${what} has ${room.toFixed(1)} px left`);
  return flaws;
}, LEAST_ROOM);

for (const [state, open] of Object.entries(BOARD_STATES)) {
  test(`layout at every size: ${state}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // the positions are read at once
    await open(page);
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      const size = `${width} x ${height}`;
      expect.soft(await flawsOf(page), size).toEqual([]);
      if (width >= 900) continue;
      await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
      const { bottom, top } = await page.evaluate(() => ({
        bottom: document.querySelector("section[aria-labelledby=board-title]")!.lastElementChild!.getBoundingClientRect().bottom,
        top: document.querySelector(".prediction")!.getBoundingClientRect().top,
      }));
      expect(bottom, size).toBeLessThanOrEqual(top);
      await page.evaluate(() => scrollTo(0, 0));
    }
  });
}

test("a long leaderboard scrolls with the page, down to the last row", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await openRoomIn(page, 62, crowd());
  expect(await leaderboard(page).evaluate((zone) => [zone, ...zone.querySelectorAll("*")]
    .filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY)).length)).toBe(0);
  await standingRows(page).last().scrollIntoViewIfNeeded();
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await expect(plays(page)).toBeInViewport();
});

test("a rank of three digits and 20 wide letters are shown in full", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  await BOARD_STATES.busy(page);
  await expect(standingRows(page).filter({ hasText: LONG })).toBeVisible();
  await expect(myRow(page, "M".repeat(20))).toContainText(/^9\d|^1\d\d/);
  expect(await standingRows(page).evaluateAll((rows) => Math.max(...rows.map((row) => Number(row.firstElementChild!.textContent))))).toBeGreaterThanOrEqual(97);
  await page.setViewportSize({ width: 360, height: 845 });
  await standingRows(page).first().evaluate((row) => { row.firstElementChild!.textContent = "100"; }); // the widest rank
  expect(await flawsOf(page)).toEqual([]);
});

for (const width of [360, 1200]) {
  test(`only the texts and the marks change in the rows, ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const { room, jumpTo, run } = await openRoomIn(page, 28);
    // The height of a cell is the one of its text: only its column counts.
    const placesOf = () => leaderboard(page).evaluate((zone) => [...zone.querySelectorAll("li, li > *")].map((e) => {
      const { x, y, width, height } = e.getBoundingClientRect();
      return (e.tagName === "LI" ? [x, y + scrollY, width, height] : [x, width]).map((n) => Math.round(n * 10) / 10).join(" ");
    }));
    const before = await placesOf();
    room.syncAnswer = "silent";
    await untilArmed(page, 400, () => jumpTo(at(31)));
    await run(800);
    await expect(scoresStatus(page)).toHaveText("Updating points…");
    expect(await placesOf()).toEqual(before);
    await run(12_000);
    await expect(scoresStatus(page)).toHaveText("Points may be out of date.");
    expect(await placesOf()).toEqual(before);
    room.knows(ANSWERS);
    room.sendStandings();
    await expect(scoresStatus(page)).toHaveText("");
    await expectMarks(page, { Cobra: "correct correct toCome" });
    expect(await placesOf()).toEqual(before);
    expect(await leaderboard(page).evaluate((zone) => zone.getAnimations({ subtree: true }).length)).toBe(0);
  });
}

test("my row has its background from one edge to the other", async ({ page }) => {
  await openRoomIn(page, 5);
  await expect(myRow(page, "Lee")).toHaveCSS("background-color", "rgb(238, 241, 234)");
  await expect(finalLabel(page)).toHaveCount(0);
  await expect(panel(page)).toBeVisible();
  await expect(option(page, "France")).toBeEnabled();
});
