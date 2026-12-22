import { expect, test } from "@playwright/test";
import { HIDDEN, checkConsoleAfterEachTest, expectPicks, expectPoints, expectScore, expectStandings, joinAsLee, openSynced, option, pick, submitName } from "./app";

checkConsoleAfterEachTest();

const HOUR = 3_600_000;

test.describe("shared clock", () => {
  test("shows the loop and the sequence of the anchor", async ({ page }) => {
    await openSynced(page, { loop: 7, sequence: 20 });
    await expect(page.getByText("LOOP #7 · SERVER-SYNCED")).toBeVisible();
    await expect(page.getByText("Labeyrie — dunk")).toBeVisible(); // sequence 20
    await expect(page.getByText("06:15")).toHaveCount(0); // sequence 21
    await expect(page.getByText("LOCKS IN 0:06")).toBeVisible();
    await expectScore(page, 15, 19);
  });

  test("shows the same text whatever the clock of the machine", async ({ browser }) => {
    const texts: string[] = [];
    for (const clockError of [0, HOUR, -24 * HOUR]) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await openSynced(page, { loop: 3, sequence: 50 }, { clockError });
      await expectScore(page, 42, 44);
      await expectStandings(page, ["1 Chalk 10", "1 Flip 10", "3 Rebel 0", "3 You 0", "3 Zed 0"]);
      texts.push(await page.locator("main").innerText());
      await context.close();
    }
    expect(texts[1]).toBe(texts[0]);
    expect(texts[2]).toBe(texts[0]);
  });
});

test.describe("joining", () => {
  test("joins with a free name", async ({ page }) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 1 });
    await joinAsLee(page);
    expect(room.received).toEqual([{ action: "join", name: "Lee" }]);
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 Zed 0"]);
    expect(room.connections).toBe(1);
  });

  test("refuses a taken name, then accepts another one", async ({ page }) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 1 });
    await submitName(page, "Zed");
    await expect(page.getByText("that name is taken — try another.")).toBeVisible();
    await joinAsLee(page);
    await expect(page.getByText("that name is taken — try another.")).toHaveCount(0);
    expect(room.received).toEqual([{ action: "join", name: "Zed" }, { action: "join", name: "Lee" }]);
    expect(room.connections).toBe(1);
  });

  test("reconnects after 2 seconds and joins again on its own", async ({ page }) => {
    const { room } = await openSynced(page, { loop: 1, sequence: 1 });
    await joinAsLee(page);
    await room.cutConnection();
    await expect(page.getByText("CONNECTING…")).toBeVisible();

    await page.clock.runFor(1900);
    await expect(page.getByText("CONNECTING…")).toBeVisible();
    expect(room.connections).toBe(1);

    await page.clock.runFor(100);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.connections).toBe(2);
    expect(room.joins).toEqual([{ action: "join", name: "Lee" }, { action: "join", name: "Lee" }]);
  });
});

test.describe("picks", () => {
  test("are hidden until the lock, filtered on reception, then scored", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    await pick(page, "Australia");
    await expect.poll(() => room.picks).toEqual([
      { action: "pick", predictionId: "pred_q1_leader", choice: "team_aus", cycleIndex: 1 },
    ]);
    await room.zedPicks(
      { predictionId: "pred_q1_leader", choice: "team_aus", cycleIndex: 1 },
      { predictionId: "pred_q1_leader", choice: "team_fra", cycleIndex: 2 },
    );
    await expectPicks(page, { Lee: "AUS", Zed: HIDDEN, Chalk: HIDDEN, Flip: HIDDEN, Rebel: HIDDEN });

    const revealed = { Lee: "AUS", Zed: "AUS", Chalk: "FRA", Flip: "FRA", Rebel: "AUS" };
    await jumpTo({ loop: 1, sequence: 12 });
    await expect(page.getByText("PICKS CLOSED")).toBeVisible();
    await expectPicks(page, revealed);

    await room.zedPicks({ predictionId: "pred_q1_leader", choice: "team_fra", cycleIndex: 1 });
    await expectPicks(page, revealed);

    await jumpTo({ loop: 1, sequence: 16 });
    await expect(page.getByText("Nailed it · +10 pts")).toBeVisible();
    await expectStandings(page, ["1 Lee 10", "1 Rebel 10", "1 Zed 10", "4 Chalk 0", "4 Flip 0"]);

    await jumpTo({ loop: 1, sequence: 73 });
    await expectScore(page, 67, 59);
    await expectStandings(page, ["1 Rebel 20", "2 Lee 10", "2 Zed 10", "4 Chalk 0", "4 Flip 0"]);
  });
});

test.describe("change of loop", () => {
  test("clears the leaderboard and the picks, keeps my points and the connection", async ({ page }) => {
    const { room, jumpTo, jumpToBreak } = await openSynced(page, { loop: 1, sequence: 5 });
    await joinAsLee(page);
    await pick(page, "Australia");
    await room.zedPicks({ predictionId: "pred_q1_leader", choice: "team_aus", cycleIndex: 1 });
    await jumpTo({ loop: 1, sequence: 16 });
    await expectPoints(page, 10);
    await jumpToBreak(1);
    await expect(page.getByText("LOOP #1 · SERVER-SYNCED")).toBeVisible();

    await jumpTo({ loop: 2, sequence: 4 });
    await expect(page.getByText("LOOP #2 · SERVER-SYNCED")).toBeVisible();
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 Zed 0"]);
    await expectPicks(page, { Lee: HIDDEN, Zed: HIDDEN, Chalk: HIDDEN, Flip: HIDDEN, Rebel: HIDDEN });
    await expect(option(page, "Australia")).toBeEnabled();
    await expect(option(page, "Australia")).not.toContainText("✓");
    await expectPoints(page, 10);
    expect(room.connections).toBe(1);

    await pick(page, "France");
    await expect.poll(() => room.picks.at(-1)).toEqual(
      { action: "pick", predictionId: "pred_q1_leader", choice: "team_fra", cycleIndex: 2 },
    );

    // Zed did not pick again: at the lock, the pick of the previous loop must not come back.
    await jumpTo({ loop: 2, sequence: 12 });
    await expect(page.getByText("PICKS CLOSED")).toBeVisible();
    await expectPicks(page, { Lee: "FRA", Zed: HIDDEN, Chalk: "AUS", Flip: "FRA", Rebel: "FRA" });
    expect(room.connections).toBe(1);
  });

  test("a suspended tab does not score a pick of the previous loop", async ({ page }) => {
    const { jumpTo } = await openSynced(page, { loop: 1, sequence: 5 });
    await pick(page, "Australia");
    await jumpTo({ loop: 2, sequence: 20 });
    await expect(page.getByText("LOOP #2 · SERVER-SYNCED")).toBeVisible();
    await expect(page.getByText("Top scorer in the first half?")).toBeVisible();
    await expectPoints(page, 0);
  });
});
