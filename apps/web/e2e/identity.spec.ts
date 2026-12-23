import { expect, test } from "@playwright/test";
import {
  HIDDEN, SYNC, checkConsoleAfterEachTest, expectJoined, expectNoMark, expectNoTokenLeak, expectPicks,
  expectRetryAfter, expectStandings, invite, joinAsLee, joinButton, joiningButton, myRow, nameField, nameStatus,
  notice, noticesSeen, nowLabel, openPage, openSynced, pick, pickStatus, savedPlayer, submitName, textsSeen,
} from "./app";

checkConsoleAfterEachTest();

const START = { loop: 1, sequence: 5 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TOKEN = "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11";
const LEE_SAVED = JSON.stringify({ name: "Lee", token: TOKEN });
const TAKEN = "That name is taken. Try another.";
const REPLACED = "You're now playing in another tab.";

test.describe("joining", () => {
  test("sends the name and a token, and saves them once the server has accepted", async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.joinAnswer = "silent";
    await submitName(page, "Lee");
    await expect(joiningButton(page)).toBeDisabled();
    await expect.poll(() => room.received).toEqual([SYNC, { action: "join", v: 2, name: "Lee", token: expect.stringMatching(UUID) }]);

    // The room is still known meanwhile.
    await expect(nowLabel(page)).toHaveText("1 playing");
    await expect(pickStatus(page)).toHaveText("All picks stay hidden until they close.");

    // The roster never tells that I am in.
    room.sendRoster(["Zed", "Lee"]);
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 You 0", "1 Zed 0"]);
    await expect(joiningButton(page)).toBeVisible();
    await expect(nowLabel(page)).toHaveText("2 playing");
    expect(await savedPlayer(page)).toBeNull();

    room.sendJoined("Lee");
    await expectJoined(page);
    await expect(notice(page)).toHaveText("");
    // From the form to the spot, the count never gives way to "Now".
    const counts = await textsSeen(page, "line");
    expect(counts.slice(counts.indexOf("1 playing"))).toEqual(["1 playing", "2 playing"]);
    expect(await savedPlayer(page)).toEqual({ name: "Lee", token: room.token });
    expect(await noticesSeen(page)).not.toContain("Getting your spot back…");
    expect(room.received).toHaveLength(2);
    expect(room.connections).toBe(1);
  });

  test("a roster with my name does not let a visitor in", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await nameField(page).fill("Lee");
    room.sendRoster(["Zed", "Lee"]);
    await room.handled();
    await expect(invite(page)).toBeVisible();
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
    await expectJoined(page);

    // No valid roster follows these ones: it would hide what they did.
    room.send('{"type":"roster"}');
    room.send('{"type":"roster","players":[1]}');
    room.replace();
    await expect(notice(page)).toHaveText(REPLACED);
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 You 0", "1 Zed 0"]);
    expect(room.connections).toBe(1);
  });

  test("the token is neither on the page, nor in the console, nor in a URL", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    expect(room.token).toMatch(UUID);
    await expectNoTokenLeak(page);
    room.replace();
    await expect(notice(page)).toHaveText(REPLACED);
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
      await expect(nameStatus(page)).toHaveText(text);
      await expect(nameField(page)).toHaveValue(name);
      await nameField(page).press("End");
      await nameField(page).pressSequentially("x");
      await expect(nameStatus(page)).toHaveText("");
      await room.handled();
      expect(room.received).toEqual([SYNC]);
    });
  }

  for (const [typed, sent] of [["Chloé", "Chloé"], ["  Ada   L  ", "Ada L"]]) {
    test(`"${typed}" is sent as "${sent}"`, async ({ page }) => {
      const { room } = await openSynced(page, START);
      await submitName(page, typed);
      await expectJoined(page);
      expect(room.joins.map((m) => m.name)).toEqual([sent]);
      expect(await savedPlayer(page)).toEqual({ name: sent, token: room.token });
    });
  }

  for (const [reason, text] of [["length", REFUSED.a], ["charset", REFUSED["a--b"]], ["reserved", REFUSED.Chalk]]) {
    test(`a refusal of the server (${reason}) is explained`, async ({ page }) => {
      const { room } = await openSynced(page, START);
      room.joinAnswer = { type: "name_invalid", reason };
      await submitName(page, "Lee");
      await expect(nameStatus(page)).toHaveText(text);
      await expect(nameField(page)).toHaveValue("Lee");
      const { token } = room;

      room.joinAnswer = "joined";
      await submitName(page, "Lea");
      await expectJoined(page);
      expect(room.joins.map((m) => [m.name, m.token])).toEqual([["Lee", token], ["Lea", token]]);
      expect(room.connections).toBe(1);
    });
  }

  test("only a refusal is shown under the form", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await expect(nameStatus(page)).toHaveText("");
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText("Playing solo. Join to get on the shared board.");
    await expect(nameStatus(page)).toHaveText(""); // said once, in the panel
    await joinAsLee(page);
    await expect(notice(page)).toHaveText("");
    room.replace();
    await expect(notice(page)).toHaveText(REPLACED);
    await expect(nameStatus(page)).toHaveText("");
    await submitName(page, "a");
    await expect(nameStatus(page)).toHaveText("Use 2 to 20 characters.");
  });
});

test.describe("resuming", () => {
  test("a reload gives the nickname back with the same token, without a click", async ({ page }) => {
    const { room } = await openSynced(page, START);
    await joinAsLee(page);
    await page.reload();
    await expectJoined(page);
    expect(room.joins).toEqual([1, 2].map(() => ({ action: "join", v: 2, name: "Lee", token: room.joins[0].token })));
    expect(room.connections).toBe(2);
    const banners = await noticesSeen(page);
    expect(banners).toContain("Getting your spot back…");
    expect((await textsSeen(page, "join")).join()).not.toContain("Add a nickname");
  });

  test("shows that the spot is on its way until the server answers", async ({ page }) => {
    const room = await openPage(page, START, { storage: LEE_SAVED, door: "stuck" });
    await expect.poll(() => room.connections).toBe(1);
    await expect(notice(page)).toHaveText("Getting your spot back…");
    room.joinAnswer = "silent";
    room.unblock("open");
    await expect.poll(() => room.joins).toEqual([{ action: "join", v: 2, name: "Lee", token: TOKEN }]);
    await expect(notice(page)).toHaveText("Getting your spot back…");
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Rebel 0", "1 Zed 0"]); // not a row of mine that may be wrong
    room.sendJoined("Lee");
    await expectJoined(page);
    await expect(myRow(page, "Lee")).toBeVisible();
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
      await expect(nameStatus(page)).toHaveText(text);
      await expect(nameField(page)).toHaveValue("Lee");
      await expect(nameField(page)).toBeEnabled();
      expect(await savedPlayer(page)).toBeNull();
      await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Rebel 0", "1 You 0", "1 Zed 0"]);

      room.joinAnswer = "joined";
      await joinButton(page).click();
      await expectJoined(page);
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
    await expect(notice(page)).toHaveText(REPLACED);
    await expect(nameField(page)).toHaveValue("Lee");
    await expect(invite(page)).toBeVisible();
    await expectNoMark(page, "Australia"); // the pick belongs to the nickname
    await room.handled();
    await expectPicks(page, { You: HIDDEN, Zed: HIDDEN, Chalk: HIDDEN, Flip: HIDDEN, Rebel: HIDDEN });
    expect(await savedPlayer(page)).toBeNull();
    expect(room.closedByPage).toBe(0);

    await test.step("a late `joined` changes nothing", async () => {
      room.send({ type: "joined", name: "Lee", cycleIndex: 1, seq: 5, picks: {} });
      await room.handled();
      await expect(notice(page)).toHaveText(REPLACED);
      expect(await savedPlayer(page)).toBeNull();
    });

    await test.step("neither does a new connection", async () => {
      await room.cutConnection();
      await expectRetryAfter(page, "socket", 2000);
      await expect(notice(page)).toHaveText(REPLACED);
      await room.handled();
      expect(room.joins).toHaveLength(1);
      expect(room.connections).toBe(2);
    });

    await joinButton(page).click();
    await expectJoined(page);
    expect(room.joins).toEqual([1, 2].map(() => ({ action: "join", v: 2, name: "Lee", token })));
    expect(await savedPlayer(page)).toEqual({ name: "Lee", token });
  });

  test("a tab replaced before its own answer stays a visitor", async ({ page }) => {
    const { room } = await openSynced(page, START);
    room.joinAnswer = { type: "replaced" };
    await submitName(page, "Lee");
    await expect(notice(page)).toHaveText(REPLACED);
    room.send({ type: "joined", name: "Lee", cycleIndex: 1, seq: 5, picks: {} });
    await room.handled();
    await expect(notice(page)).toHaveText(REPLACED);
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
    await expectJoined(page);
    expect(new Set(room.joins.map((m) => m.token)).size).toBe(1);
    room.replace();
    await expect(notice(page)).toHaveText(REPLACED);
  });

  for (const entry of ["{", "null", "3", '"Lee"', "[]", '{"name":"Lee"}', '{"name":"Lee","token":"1234"}',
    `{"name":"Chalk","token":"${TOKEN}"}`, `{"name":3,"token":"${TOKEN}"}`]) {
    test(`ignores the entry ${entry}`, async ({ page }) => {
      const { room } = await openSynced(page, START, { storage: entry });
      await expect(nameField(page)).toHaveValue("");
      await room.handled();
      expect(room.received).toEqual([SYNC]);
      await joinAsLee(page);
      expect(await savedPlayer(page)).toEqual({ name: "Lee", token: room.token });
      expect(room.token).not.toBe(TOKEN);
    });
  }
});
