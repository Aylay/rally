// The nickname form: what it says, and where the focus goes.
import { expect, test, type Page } from "@playwright/test";
import {
  SYNC, checkConsoleAfterEachTest, expectJoined, expectRetryAfter, invite, joinButton, joiningButton, leaderboard, nameField, nameStatus, notice, openPage, openSynced, option,
  panel,
} from "./app";
import { LEE } from "./panelStates";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const LENGTH = "Use 2 to 20 characters.";
const PHONE = { width: 390, height: 844 };
const title = (page: Page) => leaderboard(page).getByRole("heading", { level: 2 });

/** How the player sends the form. */
const SENDS: Record<string, (page: Page) => Promise<unknown>> = {
  "Enter in the field": (page) => nameField(page).press("Enter"),
  "the button, with the keyboard": async (page) => {
    await joinButton(page).focus();
    await page.keyboard.press("Enter");
  },
  "the button, with the mouse": (page) => joinButton(page).click(),
};

/** The error is shown with its symbol, announced, and tied to the field. */
async function expectError(page: Page, message: string) {
  await expect(nameStatus(page)).toHaveText(message);
  await expect(nameStatus(page).locator("[data-mark=error]")).toBeVisible();
  await expect(nameField(page)).toHaveAttribute("aria-invalid", "true");
  await expect(nameField(page)).toHaveAccessibleDescription(message);
}

test("an empty field can be sent: the page explains, and nothing leaves", async ({ page }) => {
  const { room } = await openSynced(page, START);
  await expect(nameStatus(page)).toBeAttached(); // ready before any error
  await expect(nameField(page)).toHaveAttribute("aria-invalid", "false");
  await expect(nameField(page)).not.toHaveAttribute("maxlength");
  await expect(joinButton(page)).toBeEnabled();
  await joinButton(page).click();
  await expectError(page, LENGTH);
  await expect(nameField(page)).toBeFocused();
  await page.keyboard.type("a");
  await expect(nameStatus(page)).toHaveText("");
  await expect(nameStatus(page).locator("svg")).toHaveCount(0);
  await room.handled();
  expect(room.received).toEqual([SYNC]);
});

for (const viewport of [PHONE, { width: 1440, height: 900 }]) {
  test.describe(`${viewport.width} px`, () => {
    test.use({ viewport });

    for (const [how, send] of Object.entries(SENDS)) {
      for (const [typed, message] of [["", LENGTH], ["a", LENGTH], ["x".repeat(21), LENGTH], ["Rebel", "That name is reserved. Try another."],
        ["ada_99", "Use letters and numbers, with single spaces or hyphens between them."]]) {
        test(`"${typed}" refused by the page, ${how}: the field has the focus`, async ({ page }) => {
          const { room } = await openSynced(page, START);
          await nameField(page).fill(typed);
          for (let i = 0; i < 2; i++) { // the same refusal, twice
            await send(page);
            await expectError(page, message);
            await expect(nameField(page)).toBeFocused();
            await expect(nameField(page)).toHaveValue(typed);
          }
          expect(room.joins).toEqual([]);
        });
      }

      for (const [answer, message] of [
        [{ type: "name_taken", name: "Lee" }, "That name is taken. Try another."],
        [{ type: "name_invalid", reason: "length" }, LENGTH],
        [{ type: "name_invalid", reason: "charset" }, "Use letters and numbers, with single spaces or hyphens between them."],
        [{ type: "name_invalid", reason: "reserved" }, "That name is reserved. Try another."],
      ] as const) {
        test(`${"reason" in answer ? answer.reason : "taken"}, refused by the server, ${how}: the field has the focus`, async ({ page }) => {
          const { room } = await openSynced(page, START);
          room.joinAnswer = "silent";
          await nameField(page).fill("Lee");
          for (let i = 1; i <= 2; i++) {
            await send(page);
            await expect(joiningButton(page)).toBeDisabled();
            await expect.poll(() => room.joins.length).toBe(i);
            room.send(answer);
            await expectError(page, message);
            await expect(nameField(page)).toBeFocused();
            await expect(nameField(page)).toHaveValue("Lee");
          }
        });
      }

      test(`once in, ${how}: the focus goes to the title, and the page does not move`, async ({ page }) => {
        const { room } = await openSynced(page, START);
        room.others = Array.from({ length: 40 }, (_, i) => `P${i}`); // the page can scroll without the form too
        room.sendRoster();
        await room.handled();
        room.joinAnswer = "silent";
        await nameField(page).fill("Lee");
        await page.evaluate(() => scrollTo(0, 150));
        await send(page);
        await expect(joiningButton(page)).toBeDisabled();
        await expect.poll(() => room.joins.length).toBe(1);
        const before = await page.evaluate(() => scrollY);
        expect(before).toBeGreaterThan(0);
        room.sendJoined("Lee");
        await expectJoined(page, 41);
        await expect(title(page)).toBeFocused();
        await expect(title(page)).toHaveCSS("outline-style", "none");
        await expect(title(page)).toHaveCSS("box-shadow", "none");
        expect(await page.evaluate(() => scrollY)).toBe(before);
        await expect(option(page, "France")).toBeInViewport({ ratio: 1 }); // on a phone, the panel is back
      });
    }

    test("a player who has gone elsewhere keeps the focus there, refused or not", async ({ page }) => {
      const { room } = await openSynced(page, START);
      room.joinAnswer = "silent";
      for (const outcome of ["refused", "in"]) {
        await nameField(page).fill("Lee");
        await joinButton(page).click();
        await expect(joiningButton(page)).toBeDisabled();
        await option(page, "Australia").focus();
        if (outcome === "in") room.sendJoined("Lee");
        else room.send({ type: "name_taken", name: "Lee" });
        if (outcome === "in") await expectJoined(page);
        else await expectError(page, "That name is taken. Try another.");
        await room.handled();
        await expect(option(page, "Australia")).toBeFocused();
      }
    });

    for (const [when, answer, message] of [
      ["after a reload", { type: "name_taken", name: "Lee" }, "That name is taken. Try another."],
      ["after a cut", { type: "name_invalid", reason: "reserved" }, "That name is reserved. Try another."],
      ["after a cut, for a name never accepted", { type: "name_taken", name: "Lee" }, "That name is taken. Try another."],
    ] as const) {
      test(`a name refused on an automatic return, ${when}: explained, and the focus does not move`, async ({ page }) => {
        const isReload = when === "after a reload";
        const room = isReload ? await openPage(page, START, { storage: LEE, door: "stuck" }) : (await openSynced(page, START)).room;
        if (isReload) {
          await expect(notice(page)).toHaveText("Getting your spot back…");
          room.joinAnswer = answer;
          room.unblock("open");
        } else {
          if (when !== "after a cut") room.joinAnswer = "silent";
          await nameField(page).fill("Lee");
          await nameField(page).press("Enter");
          if (when === "after a cut") {
            await expectJoined(page);
            await expect(title(page)).toBeFocused();
            await title(page).blur(); // the focus is nowhere
          } else await expect.poll(() => room.joins.length).toBe(1);
          await room.cutConnection();
          await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
          room.joinAnswer = answer;
          await expectRetryAfter(page, "socket", 2000);
        }
        await expectError(page, message);
        await expect(nameStatus(page)).toHaveRole("alert");
        await room.handled();
        await expect(page.locator("body")).toBeFocused();
        await expect(option(page, "France")).toBeInViewport({ ratio: 1 });

        await joinButton(page).click();
        await expect.poll(() => room.joins.length).toBe(isReload ? 2 : 3);
        await expectError(page, message);
        await expect(nameField(page)).toBeFocused();
      });
    }

    test("a press on the button right after an answer counts as being in the form", async ({ page }) => {
      const { room } = await openSynced(page, START);
      await nameField(page).fill("Zed");
      await nameField(page).blur(); // on a phone, the panel comes back
      await option(page, "France").click();
      await joinButton(page).click();
      await expectError(page, "That name is taken. Try another.");
      await expect(nameField(page)).toBeFocused();
      await nameField(page).fill("Lee");
      await nameField(page).blur();
      await option(page, "Australia").click();
      await joinButton(page).click();
      await expectJoined(page);
      await expect(title(page)).toBeFocused();
      expect(room.joins).toHaveLength(2);
    });
  });
}

test("a reload or a return after a cut leaves the focus alone", async ({ page }) => {
  const { room } = await openSynced(page, START);
  await nameField(page).fill("Lee");
  await nameField(page).press("Enter");
  await expectJoined(page);
  await option(page, "France").focus();
  await room.cutConnection();
  await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
  await expectRetryAfter(page, "socket", 2000);
  await expectJoined(page);
  await expect(notice(page)).toHaveText("");
  await expect(option(page, "France")).toBeFocused();
  await page.reload();
  await expectJoined(page);
  await expect(notice(page)).toHaveText("");
  await expect(page.locator("body")).toBeFocused();
});

test("an error that is still there after a cut does not take the focus again", async ({ page }) => {
  const { room } = await openSynced(page, START);
  await joinButton(page).click();
  await expectError(page, LENGTH);
  await room.cutConnection();
  await expect(nameField(page)).toHaveCount(0);
  await option(page, "France").focus();
  await option(page, "France").blur();
  await expectRetryAfter(page, "socket", 2000);
  await expect(invite(page)).toBeVisible();
  await expect(nameField(page)).not.toBeFocused();
});

test("keyboard: the answers, the field, the button, and nothing on the title", async ({ page }) => {
  await openSynced(page, START);
  for (const element of [option(page, "France"), option(page, "Australia"), nameField(page), joinButton(page)]) {
    await page.keyboard.press("Tab");
    await expect(element).toBeFocused();
  }
  await expect(panel(page)).toBeVisible();
});
