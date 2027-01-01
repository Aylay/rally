// The nickname that the browser keeps for the next visits: it fills the field in, and does nothing else.
import { expect, test, type Page } from "@playwright/test";
import {
  SYNC, checkConsoleAfterEachTest, expectCanJoin, expectJoined, homeLink, joinAsLee, joinButton, keptNickname, nameField, nameStatus, openPage,
  openSynced, savedPlayer, submitName,
} from "./app";
import { ANSWERS } from "./liveStates";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };

/** What an earlier visit has left, or "refused" if the browser denies the access. */
const keepNickname = (page: Page, entry: string) => page.addInitScript((value) => {
  if (value !== "refused") return localStorage.setItem("rally.nickname", value);
  Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Access denied", "SecurityError"); } });
}, entry);

test("it is kept once the server has accepted it, alone", async ({ page }) => {
  const { room } = await openSynced(page, START);
  room.joinAnswer = "silent";
  await submitName(page, "lee");
  await expect.poll(() => room.joins.length).toBe(1);
  await room.handled();
  expect(await keptNickname(page)).toBeNull();
  room.sendJoined("Lee"); // the name of the server
  await expectJoined(page);
  expect(await keptNickname(page)).toBe("Lee");
  expect(await page.evaluate(() => Object.keys(localStorage))).toEqual(["rally.nickname"]);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(room.token);
});

for (const answer of [{ type: "name_taken", name: "Lee" }, { type: "name_invalid", reason: "charset" }]) {
  test(`a refusal keeps nothing: ${answer.type}`, async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.joinAnswer = answer;
    await submitName(page, "Lee");
    await expect(nameStatus(page)).not.toHaveText("");
    expect(await keptNickname(page)).toBeNull();
  });
}

test("a new tab has the field filled in, and sends nothing until the press", async ({ page, context }) => {
  await openSynced(page, START);
  await joinAsLee(page);

  const tab = await context.newPage();
  const { room } = await openSynced(tab, START);
  await expect(nameField(tab)).toHaveValue("Lee");
  await expect(nameField(tab)).not.toBeFocused();
  await expect(tab.locator("body")).toBeFocused();
  await expect(tab.getByRole("banner")).toContainText("You"); // still a visitor
  await tab.clock.runFor(1_000);
  await room.handled();
  expect(room.received).toEqual([SYNC]);
  expect(await savedPlayer(tab)).toBeNull();

  await joinButton(tab).click();
  await expectJoined(tab);
  expect(room.joins.map(({ name }) => name)).toEqual(["Lee"]);
});

test("a field that is emptied stays empty, and what is typed wins", async ({ page }) => {
  await keepNickname(page, "Lee");
  const { room } = await openSynced(page, START);
  await nameField(page).fill("");
  await room.cutConnection();
  await page.clock.runFor(3_000);
  await expectCanJoin(page);
  await expect(nameField(page)).toHaveValue("");
  await submitName(page, "Ada");
  await expectJoined(page);
  expect(await keptNickname(page)).toBe("Ada");
});

test("the player of the tab comes before it", async ({ page }) => {
  await keepNickname(page, "Ada");
  const room = await openPage(page, START, { storage: JSON.stringify({ name: "Lee", token: "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11" }) });
  await expectJoined(page);
  expect(room.joins.map(({ name }) => name)).toEqual(["Lee"]);
});

for (const entry of ["", "a", "a--b", "Chalk", "abcdefghijklmnopqrstu", '{"name":"Lee"}', "<b>Lee</b>"]) {
  test(`what is not a nickname is ignored: ${JSON.stringify(entry)}`, async ({ page }) => {
    await keepNickname(page, entry);
    await openSynced(page, START);
    await expect(nameField(page)).toHaveValue("");
    await expect(nameStatus(page)).toHaveText("");
  });
}

test("it is read like a typed one: outer spaces are gone", async ({ page }) => {
  await keepNickname(page, "  Ada   L ");
  await openSynced(page, START);
  await expect(nameField(page)).toHaveValue("Ada L");
});

test("everything works when the browser refuses localStorage", async ({ page }) => {
  await keepNickname(page, "refused");
  const { room } = await openSynced(page, START);
  await expect(nameField(page)).toHaveValue("");
  await joinAsLee(page);
  await page.reload();
  await expectJoined(page);
  expect(new Set(room.joins.map(({ token }) => token)).size).toBe(1);
});

test("from the home page to the game and back, by both links: the player finds their spot again", async ({ page }) => {
  const { room } = await openSynced(page, START);
  await page.route("https://live.test/**", (route) => route.fulfill({ headers: { "access-control-allow-origin": "*" }, json: ANSWERS.none }));
  await joinAsLee(page);
  for (const link of [homeLink(page), page.getByRole("contentinfo").getByRole("link", { name: "All sports" })]) {
    const joins = room.joins.length;
    await link.click();
    await expect(page).toHaveURL("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pick a sport");
    expect(room.joins).toHaveLength(joins); // nobody enters a room from there
    await page.getByRole("link", { name: "Play the replay" }).click();
    await expect(page).toHaveURL("/basketball/replay");
    await expectJoined(page);
  }
  expect(new Set(room.joins.map(({ name, token }) => `${name} ${token}`)).size).toBe(1);
});

test("the link to every sport is 48 px high, where the title was", async ({ page }) => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }, { width: 1440, height: 800 }]) {
    await page.setViewportSize(viewport);
    await openSynced(page, START);
    const link = (await homeLink(page).boundingBox())!, title = (await page.getByRole("heading", { level: 1 }).boundingBox())!;
    const header = (await page.getByRole("banner").boundingBox())!;
    expect(link.height).toBeGreaterThanOrEqual(48);
    expect(title.height).toBe(viewport.width < 900 ? 32 : 40);
    expect(title.y + title.height / 2).toBeCloseTo(link.y + link.height / 2, 1);
    expect(header.height).toBe(viewport.width < 900 ? 48 : viewport.height > 840 ? 60 : 52);
    await page.unrouteAll();
  }
});
