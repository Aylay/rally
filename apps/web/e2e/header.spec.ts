// The header: my name, my rank and my points.
import { expect, test } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectJoined, expectMe, expectStandings, joinAsLee, notice, openLocal, openPage, openSynced, pick,
  sharedLoop, standings,
} from "./app";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const SAVED = JSON.stringify({ name: "Lee", token: "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11" });

test("the rank shows from the first result to the end of the break", async ({ page }) => {
  const { jumpTo, jumpToBreak } = await openSynced(page, at(5));
  await joinAsLee(page);
  await pick(page, "France"); // wrong
  await expectMe(page, "Lee 0 pts");
  await jumpTo(at(15));
  await expect(page.getByText("De Colo, 3 pts")).toBeVisible();
  await expectMe(page, "Lee 0 pts");
  await jumpTo(at(16));
  await expectMe(page, "Lee Rank 2 0 pts");
  await jumpToBreak(1);
  await expectMe(page, "Lee Rank 2 0 pts");
  await jumpTo(at(1, 2));
  await expect(sharedLoop(page, 2)).toBeVisible();
  await expectMe(page, "Lee 0 pts");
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
