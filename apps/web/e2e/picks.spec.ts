import { expect, test, type Page } from "@playwright/test";
import {
  HIDDEN, checkConsoleAfterEachTest, expectJoined, expectMark, expectNoMark, expectPicks, expectPoints,
  expectRetryAfter, expectStandings, invite, joinAsLee, nameStatus, notice, openSynced, option, panel, pick,
  pickStatus, savedPlayer, sharedLoop, standings, submitName, untilArmed,
} from "./app";

checkConsoleAfterEachTest();

// pred_q1_leader: opens at 3, locks at 11, resolves at 16 (team_aus).
// pred_h1_topscorer: 17, 24, 31 (player_ingles).
const START = { loop: 1, sequence: 5 };
const Q1 = "pred_q1_leader", H1 = "pred_h1_topscorer";
const sent = (choice: string, predictionId = Q1, cycleIndex = 1) => ({ action: "pick", predictionId, choice, cycleIndex });

const PROMPT = "All picks stay hidden until they close.";
const SOLO = "Playing solo. Join to get on the shared board.";
const SENDING = "Saving your pick…";
const SAVED = "Pick saved. You can change it until picks close.";
const UNSAVED = "Not saved yet. We'll retry if picks are still open.";
const LATE = "Too late. Picks were already closed.";
const LATE_KEPT = "Too late to change. Your earlier pick stands.";
const LIMIT = "Too many changes. Your last saved pick stands.";
const FAILED = "That pick didn't go through. Try again.";

/** Lee has a spot, in the middle of the first question. */
async function openAsLee(page: Page, start = START) {
  const app = await openSynced(page, start);
  await joinAsLee(page);
  return app;
}

/** The choice on screen, and no other one. null: none. */
async function expectChoice(page: Page, name: string | null, mark: "check" | null = "check") {
  for (const other of ["France", "Australia"]) {
    if (other === name) await expectMark(page, other, mark);
    else await expectNoMark(page, other);
  }
}

test.describe("answers", () => {
  test("a pick is sent once, then saved", async ({ page }) => {
    const { room, run } = await openAsLee(page);
    room.pickAnswer = "silent";
    await expect(pickStatus(page)).toHaveText(PROMPT);
    await pick(page, "Australia", null);
    await expect.poll(() => room.picks).toEqual([sent("team_aus")]);
    await run(399);
    await expect(pickStatus(page)).toHaveText(PROMPT);
    await run(1);
    await expect(pickStatus(page)).toHaveText(SENDING);
    room.accept();
    await expect(pickStatus(page)).toHaveText(SAVED);
    await run(8000);
    expect(room.picks).toHaveLength(1);
    expect(room.connections).toBe(1);
  });

  test("the text of a saved pick stays while a change is quickly answered", async ({ page }) => {
    const { room, run } = await openAsLee(page);
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText(SAVED);
    room.pickAnswer = "silent";
    await pick(page, "France", null);
    await run(399);
    await expect(pickStatus(page)).toHaveText(SAVED);
    await run(1);
    await expect(pickStatus(page)).toHaveText(SENDING);
  });

  test("of three quick clicks, the first and the last are sent", async ({ page }) => {
    const { room, run } = await openAsLee(page, { loop: 1, sequence: 18 });
    room.pickAnswer = "silent";
    for (const name of ["Ingles", "Fournier", "Mills"]) await pick(page, name, null);
    await room.handled();
    expect(room.picks).toEqual([sent("player_ingles", H1)]);
    await run(400);
    await expect(pickStatus(page)).toHaveText(SENDING);
    room.accept();
    await expect.poll(() => room.picks).toEqual([sent("player_ingles", H1), sent("player_mills", H1)]);
    await expectMark(page, "Mills", null);
    await expect(pickStatus(page)).toHaveText(SENDING); // Mills is not saved yet
    room.accept();
    await expect(pickStatus(page)).toHaveText(SAVED);
    await room.handled();
    expect(room.picks).toHaveLength(2);
  });

  test("a last click on the choice being sent sends nothing more", async ({ page }) => {
    const { room } = await openAsLee(page);
    room.pickAnswer = "silent";
    for (const name of ["Australia", "France", "Australia"]) await pick(page, name, null);
    room.accept();
    await expect(pickStatus(page)).toHaveText(SAVED);
    await room.handled();
    expect(room.picks).toEqual([sent("team_aus")]);
  });

  test("a click on the saved choice is sent only if another pick waits for its answer", async ({ page }) => {
    const { room } = await openAsLee(page);
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText(SAVED);
    await pick(page, "Australia");
    await room.handled();
    expect(room.picks).toHaveLength(1);

    room.pickAnswer = "silent";
    await pick(page, "France", null);
    await pick(page, "Australia", null);
    room.accept(sent("team_fra"));
    await expect.poll(() => room.picks).toEqual([sent("team_aus"), sent("team_fra"), sent("team_aus")]);
  });

  test("the click in reserve is dropped if picks have closed", async ({ page }) => {
    const { room, jumpTo, run } = await openAsLee(page, { loop: 1, sequence: 10 });
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await pick(page, "France", null);
    await run(1500);
    await expect(panel(page).getByText("Locked", { exact: true })).toBeVisible();
    room.accept();
    await expectMark(page, "Australia");
    await expectNoMark(page, "France");
    await expect(pickStatus(page)).toHaveText("Your pick: Australia. Waiting for the result.");
    await jumpTo({ loop: 1, sequence: 12 });
    await room.handled();
    expect(room.picks).toEqual([sent("team_aus")]);
  });
});

test.describe("silence", () => {
  test("sends the pick again once after 4 seconds, then gives the connection up and sends it on return", async ({ page }) => {
    const { room, run } = await openAsLee(page, { loop: 1, sequence: 3 });
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await run(3999);
    await room.handled();
    expect(room.picks).toHaveLength(1);
    await run(1);
    await expect.poll(() => room.picks).toEqual([sent("team_aus"), sent("team_aus")]);
    await run(3999);
    await room.handled();
    expect(room.closedByPage).toBe(0);
    await run(1);
    await expect.poll(() => room.closedByPage).toBe(1);
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await expect(pickStatus(page)).toHaveText(UNSAVED);
    await expectChoice(page, "Australia", null);
    expect(room.picks).toHaveLength(2);

    room.pickAnswer = "ok";
    await expectRetryAfter(page, "socket", 2000);
    await expect.poll(() => room.picks.length).toBe(3);
    expect(room.picks[2]).toEqual(sent("team_aus"));
    await expect(pickStatus(page)).toHaveText(SAVED);
    expect(room.connections).toBe(2);
  });

  test("the second answer to a pick sent twice changes nothing", async ({ page }) => {
    const { room, run } = await openAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await run(4000);
    await expect.poll(() => room.picks.length).toBe(2);
    room.accept();
    await expect(pickStatus(page)).toHaveText(SAVED);

    await pick(page, "France", null);
    await run(400);
    await expect(pickStatus(page)).toHaveText(SENDING);
    room.accept(sent("team_aus"));
    await room.handled();
    await expectChoice(page, "France", null);
    await expect(pickStatus(page)).toHaveText(SENDING);
    room.accept(sent("team_fra"));
    await expect(pickStatus(page)).toHaveText(SAVED);
    room.accept(sent("team_aus"));
    room.send({ type: "pick_rejected", predictionId: Q1, cycleIndex: 1, reason: "locked", kept: null });
    await room.handled();
    await expectChoice(page, "France");
    await expect(pickStatus(page)).toHaveText(SAVED);
  });
});

test.describe("refusals", () => {
  // Lee has France, confirmed, and clicks on Australia.
  for (const [reason, kept, choice, text] of [
    ["not_joined", null, "France", FAILED],
    ["wrong_cycle", null, "France", FAILED],
    ["unknown_prediction", null, "France", FAILED],
    ["unknown_choice", null, null, FAILED],
    ["not_open", null, null, FAILED],
    ["locked", null, null, LATE],
    ["locked", "team_fra", "France", LATE_KEPT],
    ["rate_limited", "team_fra", "France", LIMIT],
  ] as const) {
    test(`${reason}, ${kept ? "with" : "without"} a choice kept`, async ({ page }) => {
      const { room } = await openAsLee(page);
      await pick(page, "France");
      await expect(pickStatus(page)).toHaveText(SAVED);
      room.pickAnswer = "silent";
      await pick(page, "Australia", null);
      await expect.poll(() => room.picks.length).toBe(2);
      room.refuse(reason, kept);
      await expect(pickStatus(page)).toHaveText(text);
      await expectChoice(page, choice);
    });
  }

  test("the choice kept by the server replaces the confirmed one", async ({ page }) => {
    const { room } = await openAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "France", null);
    await expect.poll(() => room.picks.length).toBe(1);
    room.refuse("rate_limited", "team_aus");
    await expect(pickStatus(page)).toHaveText(LIMIT);
    await expectChoice(page, "Australia");
  });

  test("the click in reserve is dropped", async ({ page }) => {
    const { room } = await openAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await pick(page, "France", null);
    await expect.poll(() => room.picks.length).toBe(1);
    room.refuse("not_open");
    await expect(pickStatus(page)).toHaveText(FAILED);
    await expectChoice(page, null);
    await room.handled();
    expect(room.picks).toHaveLength(1);
  });

  test("the text stays until the answer to the next click, for 400 ms at most", async ({ page }) => {
    const { room, run } = await openAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await expect.poll(() => room.picks.length).toBe(1);
    room.refuse("not_open");
    await expect(pickStatus(page)).toHaveText(FAILED);

    await pick(page, "Australia", null);
    await run(399);
    await expect(pickStatus(page)).toHaveText(FAILED);
    await run(1);
    await expect(pickStatus(page)).toHaveText(SENDING);
    room.refuse("not_open");
    await expect(pickStatus(page)).toHaveText(FAILED);

    // An answer ends it, even when the click in reserve leaves at once.
    await pick(page, "Australia", null);
    await pick(page, "France", null);
    await expect(pickStatus(page)).toHaveText(FAILED);
    room.accept(sent("team_aus"));
    await expect(pickStatus(page)).toHaveText(SAVED);
    await expectChoice(page, "France", null);
  });

  test("a click on the saved choice ends the text, without sending anything", async ({ page }) => {
    const { room } = await openAsLee(page);
    await pick(page, "France");
    await expect(pickStatus(page)).toHaveText(SAVED);
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await expect.poll(() => room.picks.length).toBe(2);
    room.refuse("rate_limited", "team_fra");
    await expect(pickStatus(page)).toHaveText(LIMIT);
    await pick(page, "France");
    await expect(pickStatus(page)).toHaveText(SAVED);
    await room.handled();
    expect(room.picks).toHaveLength(2);
  });

  test("once picks are closed, only the texts about being late stay, until the resolution", async ({ page }) => {
    const { room, jumpTo } = await openAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await expect.poll(() => room.picks.length).toBe(1);
    room.refuse("locked");
    await expect(pickStatus(page)).toHaveText(LATE);
    await jumpTo({ loop: 1, sequence: 12 });
    await expect(panel(page).getByText("Locked", { exact: true })).toBeVisible();
    await expect(pickStatus(page)).toHaveText(LATE);
    await jumpTo({ loop: 1, sequence: 16 });
    await expect(pickStatus(page)).toHaveText("Australia. No pick from you this time.");

    await jumpTo({ loop: 1, sequence: 18 });
    await option(page, "Mills").click();
    await expect.poll(() => room.picks.length).toBe(2);
    room.refuse("rate_limited");
    await expect(pickStatus(page)).toHaveText(LIMIT);
    await jumpTo({ loop: 1, sequence: 25 });
    await expect(pickStatus(page)).toHaveText("Picks are closed. You sat this one out.");
  });
});

test.describe("connection lost", () => {
  test("a choice made meanwhile is sent on return, if picks are still open", async ({ page }) => {
    const { room } = await openAsLee(page);
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await pick(page, "Australia", null);
    await expect(pickStatus(page)).toHaveText(UNSAVED);
    expect(room.picks).toEqual([]);
    await expectRetryAfter(page, "socket", 2000);
    await expect(pickStatus(page)).toHaveText(SAVED);
    await expectChoice(page, "Australia");
    expect(room.picks).toEqual([sent("team_aus")]);
  });

  test("the choice disappears if picks have closed", async ({ page }) => {
    const { room, run } = await openAsLee(page, { loop: 1, sequence: 10 });
    room.door = "stuck";
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await pick(page, "Australia", null);
    await run(2000);
    await expect(panel(page).getByText("Locked", { exact: true })).toBeVisible();
    await expect(pickStatus(page)).toHaveText(UNSAVED);
    await expect.poll(() => room.connections).toBe(2);
    room.unblock("open");
    await expect(pickStatus(page)).toHaveText("Picks are closed. You sat this one out.");
    await expectNoMark(page, "Australia");
    await room.handled();
    expect(room.picks).toEqual([]);
  });

  test("a pick that the server had received is not sent again", async ({ page }) => {
    const { room } = await openAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await expect.poll(() => room.picks.length).toBe(1);
    await room.cutConnection();
    await expect(pickStatus(page)).toHaveText(UNSAVED);
    room.savedPicks = { [Q1]: "team_aus" };
    await expectRetryAfter(page, "socket", 2000);
    await expect(pickStatus(page)).toHaveText(SAVED);
    await room.handled();
    expect(room.picks).toHaveLength(1);
  });

  test("the choice of the server replaces a confirmed one", async ({ page }) => {
    const { room } = await openAsLee(page);
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText(SAVED);
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await expect(pickStatus(page)).toHaveText(SAVED);
    room.savedPicks = { [Q1]: "team_fra" };
    await expectRetryAfter(page, "socket", 2000);
    await expectChoice(page, "France");
    await room.handled();
    expect(room.picks).toHaveLength(1);
  });

  test("a reload gives back the picks, the known result and the points", async ({ page }) => {
    const { room } = await openAsLee(page, { loop: 1, sequence: 18 });
    room.savedPicks = { [Q1]: "team_aus", [H1]: "player_mills" };
    room.syncAnswer = standings({ loop: 1, sequence: 18 }, ["1 Lee 10", "1 Rebel 10", "3 Chalk 0", "3 Flip 0"],
      { picks: { Lee: { [Q1]: "team_aus" } }, picked: [H1, "Lee"] });
    await page.reload();
    await expectJoined(page);
    await expectMark(page, "Mills");
    await expect(pickStatus(page)).toHaveText(SAVED);
    await expectPoints(page, 10);
    await expectStandings(page, ["1 Lee 10", "1 Rebel 10", "3 Chalk 0", "3 Flip 0", "3 Zed 0"]);
    expect(room.picks).toEqual([]);
  });

  test("a reload between two questions shows the result of the first one", async ({ page }) => {
    const { room } = await openAsLee(page, { loop: 1, sequence: 16 });
    await expect(pickStatus(page)).toHaveText("Australia. No pick from you this time.");
    room.savedPicks = { [Q1]: "team_aus" };
    await page.reload();
    await expect(pickStatus(page)).toHaveText("Australia. You got it: +10 pts.");
    await expectPoints(page, 10);
  });
});

test.describe("visitor", () => {
  test("plays alone, and only the open choice is sent when they join", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, START);
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText(SOLO);
    await jumpTo({ loop: 1, sequence: 16 });
    await expect(pickStatus(page)).toHaveText("Australia. You got it: +10 pts.");
    await expectPoints(page, 10);
    await expectStandings(page, ["1 Rebel 10", "1 You 10", "3 Chalk 0", "3 Flip 0", "3 Zed 0"]);
    await jumpTo({ loop: 1, sequence: 18 });
    await pick(page, "Ingles");
    await room.handled();
    expect(room.picks).toEqual([]);

    await joinAsLee(page);
    await expect.poll(() => room.picks).toEqual([sent("player_ingles", H1)]);
    await expectMark(page, "Ingles");
    await expect(pickStatus(page)).toHaveText(SAVED);
    await expectPoints(page, 0);
    await expectStandings(page, ["1 Rebel 10", "2 Chalk 0", "2 Flip 0", "2 Lee 0", "2 Zed 0"]);
  });

  test("keeps their choice when the name they ask for is refused", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await pick(page, "Australia");
    await submitName(page, "Zed");
    await expect(nameStatus(page)).toHaveText("That name is taken. Try another.");
    await expectChoice(page, "Australia");
    expect(room.picks).toEqual([]);
  });
});

test.describe("nickname lost", () => {
  test("a replaced tab loses its picks", async ({ page }) => {
    const { room, jumpTo } = await openAsLee(page);
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText(SAVED);
    room.replace();
    await expect(notice(page)).toHaveText("You're now playing in another tab.");
    await expectChoice(page, null);
    await expect(pickStatus(page)).toHaveText(PROMPT);
    await jumpTo({ loop: 1, sequence: 16 });
    await expect(pickStatus(page)).toHaveText("Australia. No pick from you this time.");
    await expectPoints(page, 0);
  });

  for (const answer of [{ type: "name_taken", name: "Lee" }, { type: "name_invalid", reason: "reserved" }]) {
    test(`${answer.type} on return clears the picks`, async ({ page }) => {
      const { room } = await openAsLee(page);
      await pick(page, "Australia");
      await expect(pickStatus(page)).toHaveText(SAVED);
      await room.cutConnection();
      room.joinAnswer = answer;
      await expectRetryAfter(page, "socket", 2000);
      await expect(invite(page)).toBeVisible();
      await expectChoice(page, null);
      expect(await savedPlayer(page)).toBeNull();
      expect(room.picks).toHaveLength(1);
    });
  }
});

test.describe("another loop", () => {
  test("`joined` gives the spot, without its picks", async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.savedPicks = { [Q1]: "team_aus" };
    room.savedLoop = 2;
    await joinAsLee(page);
    await expectChoice(page, null);
    await expect(pickStatus(page)).toHaveText(PROMPT);
  });

  test("answers and picks are ignored", async ({ page }) => {
    const { room, run } = await openAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await run(400);
    room.accept(sent("team_aus", Q1, 2));
    room.send({ type: "pick_rejected", predictionId: Q1, cycleIndex: 2, reason: "locked", kept: "team_fra" });
    room.sendPicked("Zed", Q1, 2);
    await room.handled();
    await expect(pickStatus(page)).toHaveText(SENDING);
    await expectPicks(page, { Lee: "Australia", Zed: HIDDEN, Chalk: HIDDEN, Flip: HIDDEN, Rebel: HIDDEN });
  });

  test("a pick without an answer is given up with its loop", async ({ page }) => {
    const { room, jumpTo, run } = await openAsLee(page);
    room.pickAnswer = "silent";
    await untilArmed(page, 4000, () => pick(page, "Australia", null));
    await expect.poll(() => room.picks.length).toBe(1);
    // The clock is moved by the repaint, whose timer comes first: the 4 seconds are over too.
    await jumpTo({ loop: 2, sequence: 5 });
    await expect(sharedLoop(page, 2)).toBeVisible();
    await expectChoice(page, null);
    const { length } = room.picks;
    await run(9000);
    await room.handled();
    expect(room.picks).toHaveLength(length);
    expect(room.connections).toBe(1);
  });
});
