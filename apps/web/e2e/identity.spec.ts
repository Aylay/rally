import { expect, test } from "@playwright/test";
import {
  HIDDEN, SYNC, bannersSeen, checkConsoleAfterEachTest, expectNoTokenLeak, expectPicks, expectRetryAfter, expectStandings, joinAsLee,
  openPage, openSynced, option, pick, savedPlayer, status, submitName,
} from "./app";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11";
const LEE_SAVED = JSON.stringify({ name: "Lee", token: TOKEN });
const TAKEN = "that name is taken — try another.";
const REPLACED = "You're now playing in another tab.";

test.describe("joining", () => {
  test("sends the name and a token, and saves them once the server has accepted", async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.joinAnswer = "silent";
    await submitName(page, "Lee");
    await expect(page.getByRole("button", { name: "Joining…" })).toBeDisabled();
    await expect.poll(() => room.received).toEqual([SYNC, { action: "join", v: 2, name: "Lee", token: expect.stringMatching(UUID) }]);

    // The roster never tells that I am in.
    room.sendRoster(["Zed", "Lee"]);
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 You 0", "1 Zed 0"]);
    await expect(page.getByRole("button", { name: "Joining…" })).toBeVisible();
    await expect(page.getByText("WATCHING")).toHaveCount(0);
    expect(await savedPlayer(page)).toBeNull();

    room.sendJoined("Lee");
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    await expect(status(page)).toHaveText("");
    expect(await savedPlayer(page)).toEqual({ name: "Lee", token: room.token });
    expect(await bannersSeen(page)).not.toContain("Getting your spot back…");
    expect(room.received).toHaveLength(2);
    expect(room.connections).toBe(1);
  });

  test("a roster with my name does not let a visitor in", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await page.getByPlaceholder("your name").fill("Lee");
    room.sendRoster(["Zed", "Lee"]);
    await room.handled();
    await expect(page.getByText("JOIN THE GAME")).toBeVisible();
    expect(room.received).toEqual([SYNC]);
  });

  test("shows the name given by the server", async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.joinAnswer = "silent";
    await submitName(page, "lee");
    await expect.poll(() => room.joins.length).toBe(1);
    room.sendJoined("Lee");
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 Zed 0"]);
    expect(await savedPlayer(page)).toEqual({ name: "Lee", token: room.token });
  });

  test("ignores unreadable and unknown messages", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    for (const message of ["{", "null", "3", "[]", '{"type":"party"}', '{"type":"joined"}',
      '{"type":"pick_ok"}', '{"type":"pick_rejected"}', '{"type":"picked"}', '{"type":"standings"}',
      '{"type":"standings","cycleIndex":1,"seq":5,"rows":[null],"picks":{},"picked":null}',
      '{"type":"pick","name":"Zed","predictionId":"pred_q1_leader","choice":"team_aus","cycleIndex":1}']) room.send(message);
    await room.handled();
    await expect(page.getByText("2 WATCHING")).toBeVisible();

    // No valid roster follows these ones: it would hide what they did.
    room.send('{"type":"roster"}');
    room.send('{"type":"roster","players":[1]}');
    room.replace();
    await expect(status(page)).toHaveText(REPLACED);
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 You 0", "1 Zed 0"]);
    expect(room.connections).toBe(1);
  });

  test("the token is neither on the page, nor in the console, nor in a URL", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    expect(room.token).toMatch(UUID);
    await expectNoTokenLeak(page);
    room.replace();
    await expect(status(page)).toHaveText(REPLACED);
    await expectNoTokenLeak(page);
  });
});

test.describe("nicknames", () => {
  const REFUSED = {
    "a": "Use 2 to 20 characters.",
    "abcdefghijklmnopqrstu": "Use 2 to 20 characters.",
    "a--b": "Use letters and numbers, with single spaces or hyphens between them.",
    "Chalk": "That name is reserved. Try another.",
  };
  for (const [name, text] of Object.entries(REFUSED)) {
    test(`"${name}" is explained and not sent`, async ({ page }) => {
      const { room } = await openSynced(page, START);
      await submitName(page, name);
      await expect(status(page)).toHaveText(text);
      await expect(page.getByPlaceholder("your name")).toHaveValue(name);
      await page.getByPlaceholder("your name").press("End");
      await page.getByPlaceholder("your name").pressSequentially("x");
      await expect(status(page)).toHaveText("");
      await room.handled();
      expect(room.received).toEqual([SYNC]);
    });
  }

  for (const [typed, sent] of [["Chloé", "Chloé"], ["  Ada   L  ", "Ada L"]]) {
    test(`"${typed}" is sent as "${sent}"`, async ({ page }) => {
      const { room } = await openSynced(page, START);
      await submitName(page, typed);
      await expect(page.getByText("2 WATCHING")).toBeVisible();
      expect(room.joins.map((m) => m.name)).toEqual([sent]);
      expect(await savedPlayer(page)).toEqual({ name: sent, token: room.token });
    });
  }

  for (const [reason, text] of [["length", REFUSED.a], ["charset", REFUSED["a--b"]], ["reserved", REFUSED.Chalk]]) {
    test(`a refusal of the server (${reason}) is explained`, async ({ page }) => {
      const { room } = await openSynced(page, START);
      room.joinAnswer = { type: "name_invalid", reason };
      await submitName(page, "Lee");
      await expect(status(page)).toHaveText(text);
      await expect(page.getByPlaceholder("your name")).toHaveValue("Lee");
      const { token } = room;

      room.joinAnswer = "joined";
      await submitName(page, "Lea");
      await expect(page.getByText("2 WATCHING")).toBeVisible();
      expect(room.joins.map((m) => [m.name, m.token])).toEqual([["Lee", token], ["Lea", token]]);
      expect(room.connections).toBe(1);
    });
  }

  test("only one text is shown under the form, the refusal first", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await expect(status(page)).toHaveText("");
    await pick(page, "Australia");
    await expect(status(page)).toHaveText("Playing solo. Join to get on the shared board.");
    await joinAsLee(page);
    await expect(status(page)).toHaveText("");
    room.replace();
    await expect(status(page)).toHaveText(REPLACED);
    await page.getByPlaceholder("your name").fill("a");
    await page.getByRole("button", { name: "Join" }).click();
    await expect(status(page)).toHaveText("Use 2 to 20 characters.");
  });
});

test.describe("resuming", () => {
  test("a reload gives the nickname back with the same token, without a click", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    await page.reload();
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.joins).toEqual([1, 2].map(() => ({ action: "join", v: 2, name: "Lee", token: room.joins[0].token })));
    expect(room.connections).toBe(2);
    const banners = await bannersSeen(page);
    expect(banners).toContain("Getting your spot back…");
    expect(banners.join()).not.toContain("JOIN THE GAME");
  });

  test("shows that the spot is on its way until the server answers", async ({ page }) => {
    const room = await openPage(page, START, { storage: LEE_SAVED, door: "stuck" });
    await expect.poll(() => room.connections).toBe(1);
    await expect(status(page)).toHaveText("Getting your spot back…");
    room.joinAnswer = "silent";
    room.unblock("open");
    await expect.poll(() => room.joins).toEqual([{ action: "join", v: 2, name: "Lee", token: TOKEN }]);
    await expect(status(page)).toHaveText("Getting your spot back…");
    await expect(page.getByText("Lee (you)")).toBeVisible();
    room.sendJoined("Lee");
    await expect(page.getByText("2 WATCHING")).toBeVisible();
  });

  for (const [title, answer, text] of [
    ["taken", { type: "name_taken", name: "Lee" }, TAKEN],
    ["invalid", { type: "name_invalid", reason: "reserved" }, "That name is reserved. Try another."],
  ] as const) {
    test(`a nickname that became ${title} brings the form back and clears the entry`, async ({ page }) => {
      const { room } = await openSynced(page, START);
      await joinAsLee(page);
      room.joinAnswer = answer;
      await page.reload();
      await expect(status(page)).toHaveText(text);
      await expect(page.getByPlaceholder("your name")).toHaveValue("Lee");
      await expect(page.getByPlaceholder("your name")).toBeEnabled();
      expect(await savedPlayer(page)).toBeNull();
      await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Rebel 0", "1 You 0", "1 Zed 0"]);

      room.joinAnswer = "joined";
      await page.getByRole("button", { name: "Join" }).click();
      await expect(page.getByText("2 WATCHING")).toBeVisible();
      expect(new Set(room.joins.map((m) => m.token)).size).toBe(1);
      expect(room.joins).toHaveLength(3);
    });
  }
});

test.describe("duplicated tab", () => {
  test("the replaced tab never takes the place back on its own, a click does", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    await pick(page, "Australia");
    const { token } = room;
    room.replace();
    await expect(status(page)).toHaveText(REPLACED);
    await expect(page.getByPlaceholder("your name")).toHaveValue("Lee");
    await expect(page.getByText("JOIN THE GAME")).toBeVisible();
    await expect(option(page, "Australia")).not.toContainText("✓"); // the pick belongs to the nickname
    await room.handled();
    await expectPicks(page, { You: HIDDEN, Zed: "…", Chalk: "…", Flip: "…", Rebel: "…" });
    expect(await savedPlayer(page)).toBeNull();
    expect(room.closedByPage).toBe(0);

    await test.step("a late `joined` changes nothing", async () => {
      room.send({ type: "joined", name: "Lee", cycleIndex: 1, seq: 5, picks: {} });
      await room.handled();
      await expect(status(page)).toHaveText(REPLACED);
      expect(await savedPlayer(page)).toBeNull();
    });

    await test.step("neither does a new connection", async () => {
      await room.cutConnection();
      await expectRetryAfter(page, "socket", 2000);
      await expect(status(page)).toHaveText(REPLACED);
      await room.handled();
      expect(room.joins).toHaveLength(1);
      expect(room.connections).toBe(2);
    });

    await page.getByRole("button", { name: "Join" }).click();
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(room.joins).toEqual([1, 2].map(() => ({ action: "join", v: 2, name: "Lee", token })));
    expect(await savedPlayer(page)).toEqual({ name: "Lee", token });
  });

  test("a tab replaced before its own answer stays a visitor", async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.joinAnswer = { type: "replaced" };
    await submitName(page, "Lee");
    await expect(status(page)).toHaveText(REPLACED);
    room.send({ type: "joined", name: "Lee", cycleIndex: 1, seq: 5, picks: {} });
    await room.handled();
    await expect(status(page)).toHaveText(REPLACED);
    await page.clock.runFor(20_000); // no answer is awaited any more
    expect(room.connections).toBe(1);
  });
});

test.describe("storage", () => {
  test("works when the browser refuses sessionStorage, for as long as the page lives", async ({ page }) => {
    const { room } = await openSynced(page, START, { storage: "refused" });
    await joinAsLee(page);
    await room.cutConnection();
    await expectRetryAfter(page, "socket", 2000);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    expect(new Set(room.joins.map((m) => m.token)).size).toBe(1);
    room.replace();
    await expect(status(page)).toHaveText(REPLACED);
  });

  for (const entry of ["{", "null", "3", '"Lee"', "[]", '{"name":"Lee"}', '{"name":"Lee","token":"1234"}',
    `{"name":"Chalk","token":"${TOKEN}"}`, `{"name":3,"token":"${TOKEN}"}`]) {
    test(`ignores the entry ${entry}`, async ({ page }) => {
      const { room } = await openSynced(page, START, { storage: entry });
      await expect(page.getByPlaceholder("your name")).toHaveValue("");
      await room.handled();
      expect(room.received).toEqual([SYNC]);
      await joinAsLee(page);
      expect(await savedPlayer(page)).toEqual({ name: "Lee", token: room.token });
      expect(room.token).not.toBe(TOKEN);
    });
  }
});
