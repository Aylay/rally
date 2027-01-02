// The page of a football match before its picks open, and the moment they do.
import { expect, test, type Page } from "@playwright/test";
import { SERVER_NOW, checkConsoleAfterEachTest, leaderboard, setTabHidden, settle } from "./app";
import { expectNextRead, run } from "./footballChecks";
import { blocks, chip, textOf } from "./footballStates";
import { MatchRoom } from "./matchRoom";
import { ANSWERS, matchAnswer, openAnswer, openMatch } from "./matchStates";
import { openAt } from "./roomStates";

checkConsoleAfterEachTest();

const HOUR = 3_600_000, MINUTE = 60_000;
const block = (page: Page, name: string) => textOf(page, `[data-block=${name}]`);
const TEXT = "Picks open one hour before the match Five predictions per quarter, one for the match, 10 points each. Round 1, Docklands";
/** A match that starts `ms` from now. */
const startsIn = (ms: number, changes: Record<string, unknown> = {}) => matchAnswer("scheduled", null, { players: 0, ...changes }, { startAt: SERVER_NOW + ms, localTime: "2027-01-15T21:00" });

test.describe("a visitor in Paris", () => {
  test.use({ timezoneId: "Europe/Paris" });
  for (const state of ["scheduled", "postponed"] as const) {
    test(`${state}: the fixture, then three blocks`, async ({ page }) => {
      await openMatch(page, state);
      expect(await textOf(page, "main > :nth-child(2)")).toBe("North Melbourne Western Bulldogs Sun 17 Jan, 11:00 am 9:00 pm at the ground");
      expect(await blocks(page)).toEqual(["before", "board", "wait"]);
      expect(await block(page, "before")).toBe(`Opens Sun 17 Jan, 10:00 am ${TEXT}`);
      expect(await block(page, "board")).toBe("Leaderboard Players will show up here once picks open.");
      expect(await block(page, "wait")).toMatch(/^While you wait Play the basketball replay .* Play the replay$/);
      await expect(page.locator("main").getByRole("link")).toHaveAttribute("href", "/basketball/replay");
    });
  }
});
test("the round and the ground stand apart from the sentence above", async ({ page }) => {
  await openMatch(page, "scheduled");
  const [sentence, where] = await page.locator("[data-block=before] > p").evaluateAll((all) => all.slice(-2).map((e) => e.getBoundingClientRect()));
  expect(where.top - sentence.bottom).toBeCloseTo(8, 1);
});
test("unconfirmed: no time at all", async ({ page }) => {
  await openMatch(page, "unconfirmed");
  expect(await blocks(page)).toEqual(["before", "board", "wait"]);
  expect(await block(page, "before")).toBe(TEXT);
  expect(await page.locator("main").innerText()).not.toMatch(/\d (am|pm)|Opens/);
});
for (const state of ["skipped", "withdrawn"] as const) {
  test(`${state}: its picks will never open, nothing says they will`, async ({ page }) => {
    await openMatch(page, state);
    expect(await blocks(page)).toEqual([]);
    await expect(page.locator("main")).not.toContainText("Picks open");
    await expect(chip(page)).toHaveCount(state === "withdrawn" ? 0 : 1);
  });
}
test("one column, two from 900 px, three from 1200 px", async ({ page }) => {
  await openMatch(page, "scheduled");
  for (const [width, columns] of [[390, 1], [899, 1], [900, 2], [1199, 2], [1200, 3], [1440, 3]]) {
    await page.setViewportSize({ width, height: 900 });
    const lefts = await page.locator("[data-block]").evaluateAll((all) => all.map((e) => e.getBoundingClientRect().left));
    expect(new Set(lefts).size, `${width} px`).toBe(columns);
  }
});

// ---------- The opening ----------

test("the page reads when the picks open, and shows the open screen without loading again", async ({ page }) => {
  const room = new MatchRoom();
  const { server, reply } = await openAnswer(page, { host: startsIn(HOUR + 20_000), room });
  await page.evaluate(() => { (window as unknown as { isSame: boolean }).isSame = true; });
  await expect(chip(page)).toHaveText("Next match");
  expect(room.connections).toBe(0);
  reply(openAt(SERVER_NOW + HOUR + 20_000, {}, { serverNow: SERVER_NOW + 20_000 }));
  await expectNextRead(page, server, 20_000);
  await expect(chip(page)).toHaveText("Picks open");
  await expect(leaderboard(page).getByRole("listitem").first()).toBeVisible();
  expect(room.connections).toBe(1);
  expect(room.joins).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { isSame?: boolean }).isSame)).toBe(true);
});
test("the moment is the one of the server, from its last answer", async ({ page }) => {
  const { server, reply } = await openAnswer(page, { host: startsIn(HOUR + 90_000) });
  reply(startsIn(HOUR + 90_000, { serverNow: SERVER_NOW + 65_000 }));
  await expectNextRead(page, server, 60_000);
  await expectNextRead(page, server, 25_000);
});
for (const [title, answer] of [
  ["it has passed already", startsIn(HOUR - MINUTE)], ["postponed, its first time has passed", { ...startsIn(-MINUTE), status: "postponed" }],
  ["the match is skipped", { ...ANSWERS.skipped, match: { ...ANSWERS.skipped.match as object, startAt: SERVER_NOW + HOUR + 10_000 } }],
  ["the time is not sure", { ...ANSWERS.unconfirmed, match: { ...ANSWERS.unconfirmed.match as object, startAt: SERVER_NOW + HOUR + 10_000 } }],
] as const) {
  test(`no read ahead of the usual one: ${title}`, async ({ page }) => {
    const { server } = await openAnswer(page, { host: answer });
    await expectNextRead(page, server, 60_000);
  });
}
test("a hidden tab does not read when the picks open, but as soon as it is back", async ({ page }) => {
  const { server } = await openAnswer(page, { host: startsIn(HOUR + 20_000), isHidden: true });
  await run(page, 30_000);
  expect(server.homeReads).toBe(0);
  await setTabHidden(page, false);
  await expect.poll(() => server.homeReads).toBe(1);
});
test("the room is closed when the open screen goes", async ({ page }) => {
  const { room, server, reply } = await openAnswer(page, { host: ANSWERS.open });
  await expect.poll(() => room.openSockets).toBe(1);
  reply(ANSWERS.live);
  await expectNextRead(page, server, 15_000);
  await expect(chip(page)).toHaveText("Live");
  await settle(page);
  await expect.poll(() => room.openSockets).toBe(0);
  await run(page, 60_000);
  expect(room.connections).toBe(1);
});
