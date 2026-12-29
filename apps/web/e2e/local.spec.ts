import { expect, test } from "@playwright/test";
import {
  checkConsoleAfterEachTest, expectMark, expectNoMark, expectPicks, expectPoints, expectScore, expectStandings,
  finalLabel, localClock, openLocal, option, panel, pick, pickStatus,
} from "./app";

checkConsoleAfterEachTest();

test("falls back to the local replay when the backend does not answer", async ({ page }) => {
  await openLocal(page);
  await expect(localClock(page)).toHaveAttribute("data-loop", "1");
  await expect(page.getByText("Waiting for the first basket.")).toBeVisible();
});

test("plays a whole loop, then the next one", async ({ page }) => {
  const replay = await openLocal(page);

  await test.step("sequence 3: the first prediction opens and a pick can change", async () => {
    await replay.playTo(2);
    await expect(panel(page).getByText(/\d:\d\d/)).toHaveCount(0);
    await replay.playTo(3);
    await expect(page.getByText("Who leads at quarter time?")).toBeVisible();
    await expect(panel(page).getByText("0:12", { exact: true })).toBeVisible();
    await pick(page, "France");
    await pick(page, "Australia");
    await expectNoMark(page, "France");
  });

  await test.step("sequence 11: picks close and are revealed", async () => {
    await replay.playTo(10);
    await expect(panel(page).getByText("0:02", { exact: true })).toBeVisible();
    await replay.playTo(11);
    await replay.untilMessage();
    await expect(panel(page).getByText("Locked", { exact: true })).toBeVisible();
    await expect(option(page, "France")).toBeDisabled();
    await expect(option(page, "Australia")).toBeDisabled();
    await expectMark(page, "Australia");
    await expectPicks(page, { Chalk: "France", Flip: "France", Rebel: "Australia", You: "Australia" });
  });

  await test.step("sequence 16: a correct answer gives 10 points", async () => {
    await replay.playTo(16);
    await replay.untilMessage();
    await expect(pickStatus(page)).toHaveText("Australia. You got it: +10 pts.");
    await expectMark(page, "Australia");
    await expectPoints(page, 10);
    await expectStandings(page, ["1 Rebel 10", "1 You 10", "3 Chalk 0", "3 Flip 0"]);
  });

  await test.step("sequence 31: a right answer, then a wrong one once the match is corrected", async () => {
    await replay.playTo(17);
    await pick(page, "Mills");
    await replay.playTo(31);
    await replay.untilMessage();
    await expect(pickStatus(page)).toHaveText("You got it: +10 pts. 1st so far.");
    await expectPoints(page, 20);
    await replay.runInHalfTime(4_700);
    await expect(pickStatus(page)).toHaveText("Correction: two baskets go to Ingles, not Mills. You lose 10 pts.");
    await expect(panel(page).getByRole("listitem").filter({ hasText: "Mills" }).locator("[data-mark=cross]")).toBeVisible();
    await expectPoints(page, 10);
  });

  await test.step("sequence 72: no answer", async () => {
    await replay.playTo(72);
    await replay.untilMessage();
    await expect(pickStatus(page)).toHaveText("France. No pick from you this time.");
  });

  await test.step("sequence 73: final score, then the break", async () => {
    await replay.playTo(73);
    await replay.untilMessage();
    await expectScore(page, 67, 59);
    await expectStandings(page, ["1 Rebel 20", "2 You 10", "3 Chalk 0", "3 Flip 0"]);
    await expect(finalLabel(page)).toHaveCount(0);
    await replay.playToBreak();
    await expect(finalLabel(page)).toBeVisible();
  });

  await test.step("the next loop starts over, my points too", async () => {
    await replay.playToNextLoop();
    await expect(localClock(page)).toHaveAttribute("data-loop", "2");
    await expect(page.getByText("Waiting for the first basket.")).toBeVisible();
    await expectPoints(page, 0);
  });
});
