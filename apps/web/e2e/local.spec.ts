import { expect, test } from "@playwright/test";
import { checkConsoleAfterEachTest, expectPicks, expectPoints, expectScore, expectStandings, openLocal, option, pick } from "./app";

checkConsoleAfterEachTest();

test("falls back to the local replay when the backend does not answer", async ({ page }) => {
  await openLocal(page);
  await expect(page.getByText("LOOP #1")).toBeVisible();
  await expect(page.getByText("SERVER-SYNCED")).toHaveCount(0);
  await expect(page.getByText("Waiting for tip-off…")).toBeVisible();
});

test("plays a whole loop, then the next one", async ({ page }) => {
  const replay = await openLocal(page);

  await test.step("sequence 3: the first prediction opens and a pick can change", async () => {
    await replay.playTo(2);
    await expect(page.getByText("LOCKS IN")).toHaveCount(0);
    await replay.playTo(3);
    await expect(page.getByText("Who leads at the end of Q1?")).toBeVisible();
    await expect(page.getByText("LOCKS IN 0:12")).toBeVisible();
    await pick(page, "France");
    await pick(page, "Australia");
    await expect(option(page, "France")).not.toContainText("✓");
  });

  await test.step("sequence 11: picks close and are revealed", async () => {
    await replay.playTo(10);
    await expect(page.getByText("LOCKS IN 0:02")).toBeVisible();
    await replay.playTo(11);
    await expect(page.getByText("PICKS CLOSED")).toBeVisible();
    await expect(option(page, "France")).toBeDisabled();
    await expect(option(page, "Australia")).toBeDisabled();
    await expect(option(page, "Australia")).toContainText("YOUR PICK");
    await expectPicks(page, { Chalk: "FRA", Flip: "FRA", Rebel: "AUS", You: "AUS" });
  });

  await test.step("sequence 16: a correct answer gives 10 points", async () => {
    await replay.playTo(16);
    await expect(page.getByText("Nailed it · +10 pts")).toBeVisible();
    await expectPoints(page, 10);
    await expectStandings(page, ["1 Rebel 10", "1 You 10", "3 Chalk 0", "3 Flip 0"]);
  });

  await test.step("sequence 31: a wrong answer", async () => {
    await replay.playTo(17);
    await pick(page, "Mills");
    await replay.playTo(31);
    await expect(page.getByText("Missed — Ingles")).toBeVisible();
    await expectPoints(page, 10);
  });

  await test.step("sequence 72: no answer", async () => {
    await replay.playTo(72);
    await expect(page.getByText("No pick — France")).toBeVisible();
  });

  await test.step("sequence 73: final score, then the break", async () => {
    await replay.playTo(73);
    await expectScore(page, 67, 59);
    await expectStandings(page, ["1 Rebel 20", "2 You 10", "3 Chalk 0", "3 Flip 0"]);
    await expect(page.getByText("BREAK", { exact: true })).toHaveCount(0);
    await replay.playToBreak();
    await expect(page.getByText("BREAK", { exact: true })).toBeVisible();
  });

  await test.step("the next loop starts over and keeps my points", async () => {
    await replay.playToNextLoop();
    await expect(page.getByText("LOOP #2")).toBeVisible();
    await expect(page.getByText("Waiting for tip-off…")).toBeVisible();
    await expectPoints(page, 10);
  });
});
