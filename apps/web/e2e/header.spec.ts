// The header: my name, my rank and my points.
import { expect, test, type Page } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectJoined, expectMe, expectRetryAfter, expectStandings, joinAsLee, notice, openLocal, openPage, openSynced, pick,
  sharedLoop, standings,
} from "./app";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const SAVED = JSON.stringify({ name: "Lee", token: "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11" });

test("the rank shows from the first result to the end of the break", async ({ page }) => {
  const { run, jumpTo, jumpToBreak } = await openSynced(page, at(5));
  await joinAsLee(page);
  await pick(page, "France"); // wrong
  await expectMe(page, "Lee 0 pts");
  await jumpTo(at(15));
  await expect(page.getByText("De Colo, 3 pts")).toBeVisible();
  await expectMe(page, "Lee 0 pts");
  await jumpTo(at(16));
  await run(400); // the standings that count the first result
  await expectMe(page, "Lee Rank 2 0 pts");
  await jumpToBreak(1);
  await expectMe(page, "Lee Rank 2 0 pts");
  await jumpTo(at(1, 2));
  await expect(sharedLoop(page, 2)).toBeVisible();
  await expectMe(page, "Lee 0 pts");
});

/** Every distinct text of my side of the header, from now on. */
async function watchMe(page: Page) {
  await page.evaluate(() => {
    const me = document.querySelector("header p:last-child")!, seen = [me.textContent];
    Object.assign(window, { seen });
    new MutationObserver(() => { if (me.textContent !== seen.at(-1)) seen.push(me.textContent); })
      .observe(me, { subtree: true, childList: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
}

test("no rank until the standings count the first result, then it stays until the end of the break", async ({ page }) => {
  const { room, run, jumpTo, jumpToBreak } = await openSynced(page, at(5));
  await joinAsLee(page);
  await pick(page, "Australia");
  room.syncAnswer = "silent";
  const known = { picks: { Lee: { pred_q1_leader: "team_aus" } } };
  const before = ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 Zed 0"], after = ["1 Lee 10", "1 Rebel 10", "3 Chalk 0", "3 Flip 0", "3 Zed 0"];
  await jumpTo(at(11));
  room.send(standings(at(11), before, known));
  await room.handled();
  const seen = await watchMe(page);
  await jumpTo(at(16));
  await expect(page.getByText("You got it: +10 pts.")).toBeVisible();
  await run(400);
  room.send(standings(at(15), before, known));
  await room.handled();
  await expectMe(page, "Lee 0 pts");
  room.send(standings(at(16), after, known));
  await expectMe(page, "Lee Rank 1 10 pts");

  await jumpTo(at(18));
  await pick(page, "Mills");
  room.sendPicked("Zed", "pred_h1_topscorer");
  for (const sequence of [24, 31, 60, 72]) {
    await jumpTo(at(sequence));
    await run(400);
    room.send(standings(at(sequence), after, known));
    await room.handled();
  }
  await jumpToBreak(1, 14_000);
  await expectMe(page, "Lee Rank 1 10 pts");
  const texts = await seen(), first = texts.findIndex((text) => text.includes("Rank"));
  expect(texts.slice(0, first).join()).not.toContain("10 pts");
  expect(texts.slice(first).every((text) => text === "LeeRank 110 pts")).toBe(true);
});

test("the rank is there at once when the page computes the standings, and stays when someone answers", async ({ page }) => {
  const { room, jumpTo } = await openSynced(page, at(5));
  await joinAsLee(page);
  room.syncAnswer = "silent";
  await jumpTo(at(16));
  await expectMe(page, "Lee Rank 2 0 pts");
  const seen = await watchMe(page);
  await jumpTo(at(18));
  room.sendPicked("Zed", "pred_h1_topscorer");
  await jumpTo(at(24));
  await room.handled();
  await jumpTo(at(31));
  await room.handled();
  expect((await seen()).every((text) => text.includes("Rank"))).toBe(true);
});

test("a page that opens late waits for the standings before it shows a rank", async ({ page }) => {
  const room = await openPage(page, at(40), { storage: SAVED, door: "stuck" });
  room.syncAnswer = "silent";
  room.unblock("open");
  await expectJoined(page);
  await expectMe(page, "Lee 0 pts");
  room.send(standings(at(40), ["1 Zed 20", "2 Chalk 0", "2 Flip 0", "2 Lee 0", "2 Rebel 0"], { picks: { Zed: { pred_q1_leader: "team_aus" } } }));
  await expectMe(page, "Lee Rank 2 0 pts");
});

test("playing solo, the page computes the standings: the rank is there at once", async ({ page }) => {
  const { room, jumpTo } = await openSynced(page, at(5));
  await joinAsLee(page);
  await pick(page, "Australia");
  room.door = "refused";
  await room.cutConnection();
  for (const delay of [2000, 4000]) await expectRetryAfter(page, "socket", delay);
  await jumpTo(at(12)); // 16: the retries have taken 4 sequences. The third one, after 8 seconds, fails on the way
  await expect(page.getByText("You got it: +10 pts.")).toBeVisible();
  await expectMe(page, "Lee 10 pts"); // reconnecting: the answers of the others may be missing
  await expectRetryAfter(page, "socket", 15_000);
  await expect(notice(page)).toContainText("Shared play is unavailable.");
  await expectMe(page, "Lee Rank \\d 10 pts");
});

test("the rank is the one of my row, equal ranks included", async ({ page }) => {
  const { room } = await openSynced(page, at(20));
  await joinAsLee(page);
  const rows = ["1 Zed 20", "2 Chalk 10", "2 Lee 10", "4 Flip 0", "4 Rebel 0"];
  room.send(standings(at(20), rows, { picks: { Zed: { pred_q1_leader: "team_aus" } } }));
  await expectStandings(page, rows);
  await expectMe(page, "Lee Rank 2 10 pts");
});

test("a visitor has points but no rank", async ({ page }) => {
  const { jumpTo } = await openSynced(page, at(5));
  await pick(page, "Australia");
  await expectMe(page, "You 0 pts");
  await jumpTo(at(16));
  await expectMe(page, "You 10 pts");
});

test("neither has a visitor in the local replay", async ({ page }) => {
  const replay = await openLocal(page);
  await replay.playTo(16);
  await expectMe(page, "You 0 pts");
});

test("while the spot is on its way, the name alone", async ({ page }) => {
  const room = await openPage(page, at(40), { storage: SAVED, door: "stuck" });
  await expect(notice(page)).toHaveText("Getting your spot back…");
  await expectMe(page, "Lee");
  room.joinAnswer = "silent";
  room.unblock("open");
  await expect.poll(() => room.joins.length).toBe(1);
  await expectMe(page, "Lee");
  room.sendJoined("Lee");
  await expectJoined(page);
  await expectMe(page, "Lee Rank 2 0 pts");
});

test("a replaced tab is a visitor again", async ({ page }) => {
  const { room } = await openSynced(page, at(40));
  await joinAsLee(page);
  await expectMe(page, "Lee Rank 2 0 pts");
  room.replace();
  await expect(notice(page)).toHaveText("You're now playing in another tab.");
  await expectMe(page, "You 0 pts");
});

test.describe("899 px", () => {
  test.use({ viewport: { width: 899, height: 900 } });
  test("the rank and the points, without the name", async ({ page }) => {
    await openSynced(page, at(40));
    await expectMe(page, "0 pts");
    await joinAsLee(page);
    await expectMe(page, "Rank 2 0 pts");
  });
});
