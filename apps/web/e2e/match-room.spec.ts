// A football match whose picks are open: the room, the nickname, the picks and the leaderboard.
import { FOOTBALL_QUESTIONS, isQuestionOpen } from "@rally/engine";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { WINDOW_CLOSES } from "../app/footballQuestions";
import {
  SERVER_NOW, checkConsoleAfterEachTest, keptNickname, leaderboard, line, nameField, nameStatus, notice, panel, pickStatus,
  requestedHosts, setTabHidden, settle, violationsOf,
} from "./app";
import { WIDTHS, expectNextRead, expectNoFlaw, run } from "./footballChecks";
import { chip, textOf } from "./footballStates";
import { MATCH_ID, MatchRoom, answers, choice, comeBack, enter, expectIn, join, rows, save, tab, tabs, title } from "./matchRoom";
import { ANSWERS, LONG_BOARD, newSlug, openAnswer, row } from "./matchStates";
import { LONGEST, ROOM_STATES, openAt, openPlaying, openRoom, untilDown } from "./roomStates";

checkConsoleAfterEachTest();

const MINUTE = 60_000, ID = "1b4e28ba-2fa1-4d2e-883f-b9a761bde3fb";
const PROMPT = "Pick now. You can change it until picks close.", SOLO = "Playing solo. Join to get on the shared board.";
const SOLO_ONLY = "Solo pick. You can change it until picks close.";
const SAVED = "Pick saved. You can change it until picks close.", UNSAVED = "Not saved yet. We'll retry if picks are still open.";
const HELD = "Picks are paused until scores come back.";
const HOLD = { ...ANSWERS["hold-no-score"], match: ANSWERS.open.match };

const me = (page: Page) => page.locator("header [data-me]");
const seats = (page: Page) => page.evaluate(() => localStorage.getItem("rally.live"));
const seat = (name = "Lee", match = MATCH_ID, token = ID) => ({ match, name, token });
/** To give to `beforeOpening`. */
const withStorage = (page: Page, entries: Record<string, string>) => () =>
  page.addInitScript((all) => { for (const [key, value] of Object.entries(all)) if (localStorage.getItem(key) === null) localStorage.setItem(key, value); }, entries);
const withSeat = (page: Page, list: object[] = [seat()]) => withStorage(page, { "rally.live": JSON.stringify(list) });
/** A room that knows the player of `seat`. */
function roomOf(picks: Record<string, string> = {}) {
  const room = new MatchRoom();
  room.seats.set(ID, { name: "Lee", picks });
  return room;
}
const openPlayer = async (page: Page) => { const opened = await openRoom(page); await enter(page); return opened; };

// ---------- The screen ----------

test.describe("a visitor in Paris", () => {
  test.use({ timezoneId: "Europe/Paris" });
  test("a visitor: the score at 0, the time of the start, the flat line, then the three zones", async ({ page }) => {
    const { room } = await openRoom(page);
    await expect(chip(page)).toHaveText("Picks open");
    expect(await textOf(page, "main > :nth-child(2)")).toBe("North Melbourne 0.0 0 goals, 0 behinds 0 Western Bulldogs 0.0 0 goals, 0 behinds 0 Starts 9:25 am Scores level");
    await expect(line(page).locator(".sr")).toHaveText("Scores level");
    await expect(page.locator("[data-line] path")).toHaveAttribute("d", /^M0 0(V-?0H[\d.]+)*$/);
    await expect(me(page)).toHaveText("You");
    await expect(page.locator(".below > *")).toHaveCount(3);
    expect(await textOf(page, ".below > :last-child")).toBe("Scoring plays Scores by Squiggle (squiggle.com.au) Scoring plays will show up here. Scores can run behind the broadcast.");
    await expect(leaderboard(page)).toContainText("This match");
    expect(await rows(page)).toEqual(["1 Chalk CPU 0", "1 Flip CPU 0", "1 Marguerite 0", "1 Rebel CPU 0"]);
    expect(room.received).toEqual([{ action: "sync" }]);
    expect([...requestedHosts()].sort()).toEqual(["live-room.test", "localhost"]);
  });
});
test("the start has passed: a word about it, and the picks stay open", async ({ page }) => {
  const { server, reply } = await openRoom(page, { host: openAt(SERVER_NOW + 10_000) });
  await run(page, 9_999);
  await expect(page.locator("[data-over]").last()).toHaveText("Scores level");
  await run(page, 1);
  await expect(page.locator("[data-over]").last()).toHaveText("Waiting for the match to start.");
  reply(openAt(SERVER_NOW + 10_000, {}, { serverNow: SERVER_NOW + 15_000 }));
  await expectNextRead(page, server, 5_000);
  await expect(page.locator("[data-over]").last()).toHaveText("Waiting for the match to start.");
  await enter(page);
  await save(page, "Bulldogs");
});
test("the nickname from 900 px, the points at every width. The name of the match gives way first", async ({ page }) => {
  await openPlayer(page);
  await expect(me(page)).toHaveText("Lee0 pts");
  const name = me(page).getByText("Lee");
  for (const [width, isShown] of [[899, false], [900, true]] as const) {
    await page.setViewportSize({ width, height: 844 });
    await expect(name).toBeVisible({ visible: isShown });
    await expect(me(page).getByText("pts")).toBeVisible();
  }
});

// ---------- Joining ----------

test("nobody joins without a press, even with the nickname of the site in the field", async ({ page }) => {
  const { room, server } = await openRoom(page, { beforeOpening: withStorage(page, { "rally.nickname": "Ada L" }) });
  await expect(nameField(page)).toHaveValue("Ada L");
  await run(page, 15_000);
  await expect.poll(() => server.homeReads).toBe(1);
  await choice(page, "Bulldogs").click();
  await comeBack(page);
  await room.cut();
  await run(page, 2_000);
  await expect.poll(() => room.connections).toBe(2);
  await settle(page);
  expect(room.joins).toEqual([]);
  expect(room.picks).toEqual([]);
  expect(await seats(page)).toBeNull();
  await expect(me(page)).toHaveText("You");
  await join(page).click();
  await expectIn(page, "Ada L");
  expect(room.joins).toHaveLength(1);
});
test("the form: its words, then my row, and what the browser keeps", async ({ page }) => {
  const { room } = await openRoom(page);
  await expect(leaderboard(page)).toContainText("Everyone here sees the same score. Add a nickname to play on the shared board.");
  await expect(nameField(page)).toHaveAccessibleDescription("Your nickname and points stay on this match's page until the end of the season. This browser remembers your nickname.");
  room.joinAnswer = "silent";
  await nameField(page).fill("  Lee ");
  await nameField(page).press("Enter");
  await expect(leaderboard(page).getByRole("button", { name: "Joining…" })).toBeDisabled();
  expect([await seats(page), await keptNickname(page)]).toEqual([null, null]); // nothing before the answer
  const [{ token }] = room.joins as { token: string }[];
  room.send({ type: "joined", name: "Lee", picks: {} });
  await expectIn(page);
  expect(JSON.parse((await seats(page))!)).toEqual([seat("Lee", MATCH_ID, token)]);
  expect(await keptNickname(page)).toBe("Lee");
  expect(await rows(page)).toEqual(["1 Chalk CPU 0", "1 Flip CPU 0", "1 Lee You 0", "1 Marguerite 0", "1 Rebel CPU 0"]);
  await expect(leaderboard(page).getByRole("heading")).toBeFocused();
  expect(await page.evaluate(() => sessionStorage.getItem("rally.player"))).toBeNull();
});
for (const [name, error] of [["L", "Use 2 to 20 characters."], ["a_b", "Use letters and numbers, with single spaces or hyphens between them."], ["Chalk", "That name is reserved. Try another."]]) {
  test(`a nickname refused without the server: ${name}`, async ({ page }) => {
    const { room } = await openRoom(page);
    await nameField(page).fill(name);
    await join(page).click();
    await expect(nameStatus(page)).toHaveText(error);
    await expect(nameField(page)).toBeFocused();
    expect(room.joins).toEqual([]);
  });
}
for (const [answer, error] of [[{ type: "name_taken" }, "That name is taken in this match. Try another."], [{ type: "name_invalid", reason: "reserved" }, "That name is reserved. Try another."]] as const) {
  test(`a press refused by the server: ${answer.type}. The picks of the visitor stay`, async ({ page }) => {
    const { room } = await openRoom(page);
    room.joinAnswer = answer;
    await choice(page, "Bulldogs").click();
    await nameField(page).fill("Lee");
    await join(page).click();
    await expect(nameStatus(page)).toHaveText(error);
    await expect(nameField(page)).toBeFocused();
    await expect(choice(page, "Bulldogs")).toHaveAttribute("aria-pressed", "true");
    expect(await seats(page)).toBeNull();
    room.joinAnswer = "joined";
    await enter(page, "Ada");
    await expect.poll(() => room.picks).toEqual(["q1_win away"]);
  });
  test(`a return refused by the server: ${answer.type}. The spot is forgotten, and the form does not take the focus`, async ({ page }) => {
    const room = new MatchRoom();
    room.joinAnswer = answer;
    await openRoom(page, { room, beforeOpening: withSeat(page, [seat("Ada", "2027-1"), seat()]) });
    await expect(nameStatus(page)).toHaveText(error);
    await expect(nameField(page)).toHaveValue("Lee");
    await expect(nameField(page)).not.toBeFocused();
    await expect(me(page)).toHaveText("You");
    expect(JSON.parse((await seats(page))!)).toEqual([seat("Ada", "2027-1")]);
    room.joinAnswer = "joined";
    await enter(page, "Ada");
    expect(room.joins[1].token).not.toBe(ID);
  });
}

// ---------- A spot that is kept ----------

/** Opens a match in a tab, joins, makes two picks and closes the tab. */
async function playThenClose(context: BrowserContext, room: MatchRoom) {
  const first = await context.newPage();
  await openRoom(first, { room });
  await enter(first);
  await save(first, "Nth Melbourne");
  await tab(first, "Goals").click();
  await save(first, "6 or 7");
  await first.close();
}
async function expectSameSpot(page: Page, room: MatchRoom) {
  await expectIn(page);
  await expect(title(page)).toHaveText("Who kicks the first goal?"); // the first one without a pick
  await tab(page, "Goals").click();
  await expect(choice(page, "6 or 7")).toHaveAttribute("aria-pressed", "true");
  await tab(page, "Q1 winner").click();
  await expect(choice(page, "Nth Melbourne")).toHaveAttribute("aria-pressed", "true");
  expect(new Set(room.joins.map(({ token }) => token)).size).toBe(1);
  expect(room.picks).toEqual(["q1_win home", "q1_goals mid"]); // not sent again
}
test("the tab is closed, then the page is opened in another one: same nickname, same picks", async ({ page, context }) => {
  const room = new MatchRoom();
  await playThenClose(context, room);
  await openRoom(page, { room });
  await expectSameSpot(page, room);
});
test("the browser is closed, then opened again: same nickname, same picks", async ({ browser, context, page }) => {
  const room = new MatchRoom();
  await playThenClose(context, room);
  const again = await browser.newContext({ storageState: await context.storageState() });
  const next = await again.newPage();
  await openRoom(next, { room });
  await expectSameSpot(next, room);
  await again.close();
  await openRoom(page, { room });
});
test("a spot in another match does nothing here", async ({ page }) => {
  const { room } = await openRoom(page, { beforeOpening: withSeat(page, [seat("Ada", "2027-1")]) });
  await expect(join(page)).toBeVisible();
  expect(room.joins).toEqual([]);
});
test("the last five matches are kept, and no more", async ({ page }) => {
  const old = [1, 2, 3, 4, 5].map((n) => seat(`Ada ${n}`, `2027-${n}`));
  const { room } = await openRoom(page, { beforeOpening: withSeat(page, old) });
  await enter(page);
  expect(JSON.parse((await seats(page))!)).toEqual([...old.slice(1), seat("Lee", MATCH_ID, String(room.joins[0].token))]);
});
for (const content of ["{", "3", "null", '{"match":1}', JSON.stringify([null, 3, seat("Lee", MATCH_ID, "x"), seat("L"), { match: MATCH_ID }])]) {
  test(`unreadable storage: ${content.slice(0, 40)}`, async ({ page }) => {
    const { room } = await openRoom(page, { beforeOpening: withStorage(page, { "rally.live": content }) });
    await expect(join(page)).toBeVisible();
    expect(room.joins).toEqual([]);
    await enter(page);
    expect(JSON.parse((await seats(page))!)).toHaveLength(1);
  });
}
for (const [title, script] of [
  ["refused", () => Object.defineProperty(window, "localStorage", { get() { throw new DOMException("Access denied", "SecurityError"); } })],
  ["full", () => { Storage.prototype.setItem = () => { throw new DOMException("Full", "QuotaExceededError"); }; }],
] as const) {
  test(`storage ${title}: the page works, and nobody comes back on their own`, async ({ page }) => {
    const room = new MatchRoom(), slug = newSlug();
    await openRoom(page, { room, slug, beforeOpening: () => page.addInitScript(script) });
    await enter(page);
    await save(page, "Bulldogs");
    await room.cut();
    await run(page, 2_000);
    await expectIn(page); // this page still knows the player
    const joins = room.joins.length;
    await page.reload();
    await expect(join(page)).toBeVisible();
    await settle(page);
    expect(room.joins).toHaveLength(joins);
  });
}

// ---------- Two tabs ----------

test("two tabs: one joins, the other one has the same spot and the same picks", async ({ page, context }) => {
  const room = new MatchRoom(), other = await context.newPage();
  await openRoom(page, { room });
  await openRoom(other, { room });
  await setTabHidden(page, true);
  await enter(other);
  await expectIn(page); // told by the browser
  await save(other, "Bulldogs");
  await expect(answers(page).and(page.locator("[aria-pressed=true]"))).toHaveCount(0);
  await setTabHidden(page, false);
  await expect(tab(page, "Q1 winner")).toContainText("Picked");
  await tab(page, "Q1 winner").click();
  await expect(choice(page, "Bulldogs")).toHaveAttribute("aria-pressed", "true");
  expect(new Set(room.joins.map(({ token }) => token)).size).toBe(1);
  await other.close();
});
test("back in the tab, a pick on its way is not lost", async ({ page }) => {
  const { room } = await openPlayer(page);
  room.pickAnswer = "silent";
  await choice(page, "Bulldogs").click();
  await comeBack(page);
  await expect.poll(() => room.joins.length).toBe(2);
  await settle(page);
  await expect(choice(page, "Bulldogs")).toHaveAttribute("aria-pressed", "true");
  expect(room.picks).toEqual(["q1_win away"]);
  room.accept("q1_win", "away");
  await expect(pickStatus(page)).toHaveText(SAVED);
});
test("back in the tab, an answer older than a saved pick does not take it away", async ({ page }) => {
  const { room } = await openPlayer(page);
  room.joinAnswer = "silent";
  await comeBack(page);
  await expect.poll(() => room.joins.length).toBe(2);
  await save(page, "Bulldogs");
  room.send({ type: "joined", name: "Lee", picks: {} });
  await settle(page);
  await expect(choice(page, "Bulldogs")).toHaveAttribute("aria-pressed", "true");
  await expect(pickStatus(page)).toHaveText(SAVED);
});

// ---------- The picks ----------

test("the picks of a visitor stay in the page, then all leave once they have joined", async ({ page }) => {
  const { room } = await openRoom(page);
  for (const [name, answer] of [["Q1 winner", "Bulldogs"], ["First goal", "Nth Melbourne"], ["Goals", "8 or more"], ["Match", "Nth Melbourne"]]) {
    await tab(page, name).click();
    await choice(page, answer).click();
    await expect(pickStatus(page)).toHaveText(SOLO);
  }
  await settle(page);
  expect(room.picks).toEqual([]);
  await enter(page);
  await expect.poll(() => room.picks).toEqual(["q1_win away", "q1_first home", "q1_goals high", "match home"]);
  await expect(pickStatus(page)).toHaveText(SAVED);
  await expect(title(page)).toHaveText("Who wins the match?");
});
test("a pick made here wins over the one that the server had. The others come back", async ({ page }) => {
  const room = roomOf({ q1_win: "home", q1_goals: "low", nothing: "home", q1_first: "sideways" });
  room.door = "refused";
  await openAnswer(page, { host: ANSWERS.open, room, beforeOpening: withSeat(page) });
  await choice(page, "Bulldogs").click();
  await expect(pickStatus(page)).toHaveText(UNSAVED);
  room.door = "open";
  await run(page, 2_000);
  await expectIn(page);
  await expect.poll(() => room.picks).toEqual(["q1_win away"]);
  await expect(tab(page, "Goals")).toContainText("Picked");
  await expect(tab(page, "First goal")).not.toContainText("Picked");
});
test("a visitor's pick on a question that has closed is not sent", async ({ page }) => {
  const { room } = await openRoom(page);
  await choice(page, "Bulldogs").click();
  await tab(page, "Match").click();
  await choice(page, "Bulldogs").click();
  room.play("playing", 1, 100);
  await expect(tabs(page)).toHaveCount(5);
  await enter(page);
  await expect.poll(() => room.picks).toEqual(["match away"]);
});
const LATE = "Too late. Picks were already closed.", KEPT = "Too late to change. Your earlier pick stands.";
const REFUSALS: [string, string | null, string][] = [
  ["unknown_question", null, "That pick didn't go through. Try again."], ["unknown_choice", null, "That pick didn't go through. Try again."],
  ["not_open", null, "That pick didn't go through. Try again."], ["locked", null, LATE], ["locked", "home", KEPT],
  ["on_hold", "home", HELD], ["rate_limited", "home", "Too many changes. Your last saved pick stands."],
];
for (const [reason, kept, words] of REFUSALS) {
  test(`refused: ${reason}, ${kept ? "with" : "without"} a pick already saved`, async ({ page }) => {
    const { room } = await openPlayer(page);
    if (kept) await save(page, "Nth Melbourne");
    room.pickAnswer = { reason, kept };
    await choice(page, "Bulldogs").click();
    await expect(pickStatus(page)).toHaveText(words);
    await expect(choice(page, "Bulldogs")).toHaveAttribute("aria-pressed", "false");
    await expect(choice(page, "Nth Melbourne")).toHaveAttribute("aria-pressed", String(kept === "home"));
    await expect(panel(page).locator("[data-mark=error]")).toHaveCount(words === HELD ? 0 : 1);
  });
}
test("the spot is not known any more: joined again once, then the pick leaves again", async ({ page }) => {
  const { room } = await openPlayer(page);
  room.pickAnswer = { reason: "not_joined", kept: null };
  room.joinAnswer = "silent";
  await choice(page, "Bulldogs").click();
  await expect.poll(() => room.joins.length).toBe(2);
  room.pickAnswer = "ok";
  room.send({ type: "joined", name: "Lee", picks: {} });
  await expect(pickStatus(page)).toHaveText(SAVED);
  expect(room.picks).toEqual(["q1_win away", "q1_win away"]);
});
test("the spot is still not known after that: the page stops there", async ({ page }) => {
  const { room } = await openPlayer(page);
  room.pickAnswer = { reason: "not_joined", kept: null };
  await choice(page, "Bulldogs").click();
  await expect(pickStatus(page)).toHaveText("That pick didn't go through. Try again.");
  expect(room.joins).toHaveLength(2);
  expect(room.picks).toHaveLength(2);
});
test("a slow answer: a word after 400 ms, another try after 4 s, and the connection is given up after 8 s", async ({ page }) => {
  const { room } = await openPlayer(page);
  room.pickAnswer = "silent";
  await choice(page, "Bulldogs").click();
  await run(page, 399);
  await expect(pickStatus(page)).toHaveText(PROMPT);
  await run(page, 1);
  await expect(pickStatus(page)).toHaveText("Saving your pick…");
  await run(page, 3_599);
  expect(room.picks).toHaveLength(1);
  await run(page, 1);
  await expect.poll(() => room.picks.length).toBe(2);
  await run(page, 4_000);
  await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
  await expect(pickStatus(page)).toHaveText(UNSAVED);
  room.pickAnswer = "ok";
  await run(page, 2_000);
  await expect(pickStatus(page)).toHaveText(SAVED);
});
test("the connection is cut while a pick is on its way: it leaves again on the return", async ({ page }) => {
  const { room } = await openPlayer(page);
  room.pickAnswer = "silent";
  await choice(page, "Bulldogs").click();
  await expect.poll(() => room.picks.length).toBe(1);
  await room.cut();
  await expect(pickStatus(page)).toHaveText(UNSAVED);
  await expect(me(page)).toHaveText("Lee");
  room.pickAnswer = "ok";
  await run(page, 2_000);
  await expect(pickStatus(page)).toHaveText(SAVED);
  expect(room.picks).toEqual(["q1_win away", "q1_win away"]);
});
test("quick presses: one pick on its way at a time, and the last one wins", async ({ page }) => {
  const { room } = await openPlayer(page);
  room.pickAnswer = "silent";
  await tab(page, "Goals").click();
  for (const answer of ["5 or fewer", "6 or 7", "8 or more"]) await choice(page, answer).click();
  await expect.poll(() => room.picks).toEqual(["q1_goals low"]);
  room.pickAnswer = "ok";
  room.accept("q1_goals", "low");
  await expect(pickStatus(page)).toHaveText(SAVED);
  expect(room.picks).toEqual(["q1_goals low", "q1_goals high"]);
  await expect(choice(page, "8 or more")).toHaveAttribute("aria-pressed", "true");
});

// ---------- The questions ----------

test("the two moments when a window closes are those of the engine", () => {
  for (const question of FOOTBALL_QUESTIONS.filter(({ kind }) => kind === "window")) {
    const closes = WINDOW_CLOSES[question.from!], { quarter } = question;
    expect(isQuestionOpen(question, { quarter: quarter!, clock: closes - 1 }, {})).toBe(true);
    expect(isQuestionOpen(question, { quarter: quarter!, clock: closes }, {})).toBe(false);
  }
});
/** Every open question: its tab, where it is, when it closes, its title and its answers. */
async function readQuestions(page: Page) {
  const read: string[][] = [];
  for (const button of await tabs(page).all()) {
    await button.click();
    const words = (await panel(page).locator("[data-panel-top]").innerText()).replaceAll(/\s+/g, " ").trim();
    read.push([(await button.innerText()).trim(), words, await title(page).innerText(), (await answers(page).allInnerTexts()).join(" / ")]);
  }
  return read;
}
const QUARTER = (n: number, ordinal: string) => [
  [`Q${n} winner`, `Q${n} Closes when Q${n} starts`, `Who wins the ${ordinal} quarter?`, "Nth Melbourne / Bulldogs"],
  ["First goal", `Q${n} Closes when Q${n} starts`, "Who kicks the first goal?", "Nth Melbourne / Bulldogs"],
  ["Goals", `Q${n} Closes when Q${n} starts`, "How many goals in total?", "5 or fewer / 6 or 7 / 8 or more"],
];
const MATCH_QUESTION = ["Match", "Whole match Closes when Q4 starts", "Who wins the match?", "Nth Melbourne / Bulldogs"];
const windowOf = (n: number, from: string, to: string, closes: string) => [`From ${from}`, `Q${n}, from ${from} to ${to} Closes ${closes}`, "Who scores more points?", "Nth Melbourne / Level / Bulldogs"];
const FIRST = (n: number) => windowOf(n, "10:00", "15:00", "8:00"), SECOND = (n: number) => windowOf(n, "20:00", "25:00", "18:00");

test("before the match: four questions, in the order of the engine", async ({ page }) => {
  await openRoom(page);
  await expect(tabs(page).first()).toHaveAttribute("aria-pressed", "true");
  expect(await readQuestions(page)).toEqual([...QUARTER(1, "first"), MATCH_QUESTION]);
});
for (const [name, at, expected] of [
  ["the first quarter", [1, 479], [FIRST(1), ...QUARTER(2, "second"), MATCH_QUESTION]],
  ["the first quarter, later", [1, 480], [SECOND(1), ...QUARTER(2, "second"), MATCH_QUESTION]],
  ["the second quarter, after both windows", [2, 1_080], [...QUARTER(3, "third"), MATCH_QUESTION]],
  ["the third quarter", [3, 0], [FIRST(3), ...QUARTER(4, "fourth"), MATCH_QUESTION]],
  ["the fourth quarter", [4, 600], [SECOND(4)]],
] as const) {
  test(`the questions while the match is played: ${name}`, async ({ page }) => {
    const { room } = await openRoom(page);
    room.play("playing", at[0], at[1]);
    await expect(tabs(page)).toHaveCount(expected.length);
    expect(await readQuestions(page)).toEqual(expected);
  });
}
test("a question that has closed does not open again when the clock goes back", async ({ page }) => {
  const { room } = await openPlaying(page, {}, 480);
  const { closed } = room.played;
  room.send({ type: "live", from: 1, rev: 2, state: { ...room.played.state, clock: 100 }, closed, changed: [] });
  await settle(page);
  await expect(tabs(page)).toHaveText([/From 20:00/, /Q2 winner/, /First goal/, /Goals/, /Match/]);
});
test("the question on screen is the first one without my pick, until I press something", async ({ page }) => {
  const room = roomOf({ q1_win: "home", q1_first: "away" });
  await openRoom(page, { room, beforeOpening: withSeat(page) });
  await expectIn(page);
  await expect(title(page)).toHaveText("How many goals in total?");
  await save(page, "6 or 7");
  await run(page, 2_000);
  await expect(title(page)).toHaveText("How many goals in total?"); // a pick does not move on
});
test("everything is picked: the first question", async ({ page }) => {
  await openRoom(page, { room: roomOf({ q1_win: "home", q1_first: "away", q1_goals: "low", match: "home" }), beforeOpening: withSeat(page) });
  await expectIn(page);
  await expect(title(page)).toHaveText("Who wins the first quarter?");
  await expect(tabs(page)).toHaveText([/Q1 winner Picked/, /First goal Picked/, /Goals Picked/, /Match Picked/]);
});
test("the question on screen closes: the next one without my pick, and the focus goes to its title", async ({ page }) => {
  const { room } = await openPlayer(page);
  await choice(page, "Nth Melbourne").focus();
  await page.keyboard.press("Space");
  await expect(pickStatus(page)).toHaveText(SAVED);
  room.play("playing", 1, 0);
  await expect(title(page)).toHaveText("Who scores more points?");
  await expect(title(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(choice(page, "Nth Melbourne")).toBeFocused();
});
test("a tab with the focus closes: the focus goes to the title too. Out of the panel, it stays", async ({ page }) => {
  const { room } = await openRoom(page);
  await tab(page, "Goals").focus();
  await page.keyboard.press("Enter");
  room.play("playing", 1, 0);
  await expect(title(page)).toBeFocused();
  await nameField(page).focus();
  room.play("playing", 1, 480);
  await expect(panel(page).locator("[data-panel-top]")).toContainText("Closes 18:00");
  await expect(nameField(page)).toBeFocused();
});
test("full until I pick, then mine alone: a check on it, the mark of the team on the other", async ({ page }) => {
  await openRoom(page);
  await expect(panel(page).locator("[data-option] svg, [data-option] [data-mark]")).toHaveCount(0);
  await choice(page, "Bulldogs").click();
  await expect(choice(page, "Bulldogs").locator("[data-mark=check]")).toHaveCount(1);
  await expect(choice(page, "Nth Melbourne").locator("svg")).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(choice(page, "Nth Melbourne")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(choice(page, "Bulldogs")).toHaveCSS("background-color", "rgb(255, 199, 44)");
});
test("under the mouse, a full answer becomes an outline, and an outline full", async ({ page }) => {
  await openRoom(page);
  await choice(page, "Bulldogs").hover();
  await expect(choice(page, "Bulldogs")).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(choice(page, "Bulldogs")).toHaveCSS("border-color", "rgb(255, 255, 255)");
  await choice(page, "Nth Melbourne").click();
  await choice(page, "Bulldogs").hover();
  await expect(choice(page, "Bulldogs")).toHaveCSS("background-color", "rgb(255, 255, 255)");
});

// ---------- On hold ----------

test("on hold: no pick leaves, the tabs work, and the picks stay. Then everything works again", async ({ page }) => {
  const { room, server, reply } = await openPlayer(page);
  await save(page, "Nth Melbourne");
  await choice(page, "Nth Melbourne").focus();
  reply(HOLD);
  await expectNextRead(page, server, 15_000);
  await expect(chip(page)).toHaveText("On hold");
  await expect(pickStatus(page)).toHaveText(HELD);
  await expect(choice(page, "Nth Melbourne")).toBeFocused();
  for (const answer of await answers(page).all()) await expect(answer).toBeDisabled();
  await choice(page, "Bulldogs").click({ force: true });
  await page.keyboard.press("Enter");
  await expect(choice(page, "Nth Melbourne")).toHaveAttribute("aria-pressed", "true");
  await tab(page, "Goals").click();
  await expect(title(page)).toHaveText("How many goals in total?");
  await choice(page, "6 or 7").click({ force: true });
  await settle(page);
  expect(room.picks).toEqual(["q1_win home"]);
  reply(ANSWERS.open);
  await expectNextRead(page, server, 15_000);
  await expect(chip(page)).toHaveText("Picks open");
  await expect(pickStatus(page)).toHaveText(PROMPT);
  await save(page, "6 or 7");
});
test("joining while on hold: the picks of the visitor wait, then leave", async ({ page }) => {
  const { room, server, reply } = await openRoom(page);
  await choice(page, "Bulldogs").click();
  reply(HOLD);
  await expectNextRead(page, server, 15_000);
  await expect(chip(page)).toHaveText("On hold");
  await enter(page);
  await run(page, 10_000);
  expect(room.picks).toEqual([]);
  await expect(choice(page, "Bulldogs")).toHaveAttribute("aria-pressed", "true");
  reply(ANSWERS.open);
  await run(page, 5_000);
  await expect(chip(page)).toHaveText("Picks open");
  await expect.poll(() => room.picks).toEqual(["q1_win away"]);
  await expect(pickStatus(page)).toHaveText(SAVED);
});
test("a pick without an answer is not sent again while on hold, but after it", async ({ page }) => {
  const { room, server, reply } = await openPlayer(page);
  await run(page, 14_000);
  room.pickAnswer = "silent";
  reply(HOLD);
  await choice(page, "Bulldogs").click();
  await expectNextRead(page, server, 1_000);
  await expect(chip(page)).toHaveText("On hold");
  await run(page, 14_000);
  expect(room.picks).toHaveLength(1);
  await expect(notice(page)).toBeEmpty();
  room.pickAnswer = "ok";
  reply(ANSWERS.open);
  await run(page, 1_000);
  await expect(pickStatus(page)).toHaveText(SAVED);
  expect(room.picks).toEqual(["q1_win away", "q1_win away"]);
});

// ---------- The room ----------

test("full: a sentence in place of the form, and no message about the connection", async ({ page }) => {
  await ROOM_STATES["room-full"](page);
  await expect(leaderboard(page)).toContainText("This match is full. You can still follow the score.");
  await expect(join(page)).toHaveCount(0);
  await expect(notice(page)).toBeEmpty();
  await choice(page, "Bulldogs").click();
  await expect(choice(page, "Bulldogs")).toHaveAttribute("aria-pressed", "true");
});
test("full, by the answer of the room to a press", async ({ page }) => {
  const { room } = await openRoom(page);
  room.joinAnswer = { type: "match_full" };
  await nameField(page).fill("Lee");
  await join(page).click();
  await expect(leaderboard(page)).toContainText("This match is full.");
  await expect(join(page)).toHaveCount(0);
  await expect(leaderboard(page).getByRole("heading")).toBeFocused();
  expect(await seats(page)).toBeNull();
});
test("full, but the connection is accepted: the form", async ({ page }) => {
  await openRoom(page, { host: openAt(SERVER_NOW + 25 * MINUTE, {}, { isFull: true }) });
  await expect(join(page)).toBeVisible();
  await expect(leaderboard(page)).not.toContainText("full");
});
test("the room is down: a message after the quick retries. The score, the questions and the reads go on, then it is back", async ({ page }) => {
  const room = roomOf();
  room.door = "refused";
  const { server } = await openAnswer(page, { host: ANSWERS.open, room, beforeOpening: withSeat(page) });
  await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
  await untilDown(page);
  expect(room.connections).toBe(5); // the first one, then four quick retries
  await expect.poll(() => server.homeReads).toBeGreaterThanOrEqual(1);
  await expect(tabs(page)).toHaveCount(4);
  await expect(join(page)).toHaveCount(0);
  room.door = "open";
  await run(page, 60_000);
  await expectIn(page);
  expect(room.joins).toHaveLength(1);
});
test("a player comes back: a message while the room is slow to give the spot back", async ({ page }) => {
  const room = roomOf();
  room.joinAnswer = "silent";
  await openRoom(page, { room, beforeOpening: withSeat(page) });
  await expect(notice(page)).toBeEmpty();
  await run(page, 400);
  await expect(notice(page)).toHaveText("Getting your spot back…");
  await expect(join(page)).toHaveCount(0);
  room.send({ type: "joined", name: "Lee", picks: {} });
  await expectIn(page);
});
test("the room does not answer within 8 seconds: the connection is given up", async ({ page }) => {
  const room = new MatchRoom();
  room.door = "silent";
  await openAnswer(page, { host: ANSWERS.open, room });
  await expect.poll(() => room.syncs).toBe(1);
  await run(page, 7_999);
  await expect(notice(page)).toBeEmpty();
  await run(page, 1);
  await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
});
/** With the time to answer the public reads. */
const wait = async (page: Page, ms: number) => { for (let left = ms; left > 0; left -= 15_000) await run(page, Math.min(left, 15_000)); };
test("5 minutes of silence: a sync, and the silence starts again with each message", async ({ page }) => {
  const { room } = await openRoom(page);
  await wait(page, 4 * MINUTE);
  room.send({ type: "player_joined", name: "Zoe", players: 3 });
  await expect(leaderboard(page)).toContainText("Zoe");
  await wait(page, 5 * MINUTE - 1);
  expect(room.syncs).toBe(1);
  await run(page, 1);
  await expect.poll(() => room.syncs).toBe(2);
  await settle(page);
  await wait(page, 5 * MINUTE);
  await expect.poll(() => room.syncs).toBe(3);
  expect(room.connections).toBe(1);
});
test("a hidden tab never syncs, and does when it is back", async ({ page }) => {
  const { room } = await openRoom(page);
  await wait(page, 4 * MINUTE);
  await setTabHidden(page, true);
  await run(page, MINUTE);
  expect(room.syncs).toBe(1);
  await setTabHidden(page, false);
  await expect.poll(() => room.syncs).toBe(2);
  expect(room.connections).toBe(1);
});
test("unreadable messages: no effect, no error", async ({ page }) => {
  const { room } = await openPlayer(page);
  await save(page, "Bulldogs");
  const { state, closed } = room.played, before = await page.locator("body").innerText();
  const live = { type: "live", from: 0, rev: 5, state, closed, changed: [] };
  for (const message of [
    "", "{", "null", "3", "[]", "{}", { type: "party" }, { type: 3 }, { ...live, rev: "5" }, { ...live, state: null }, { ...live, state: { ...state, phase: "nap" } },
    { ...live, state: { ...state, quarter: 9, phase: "playing" } }, { ...live, closed: null }, { ...live, changed: [{ n: 1 }] }, { ...live, from: undefined },
    { ...live, type: "match", plays: null }, { ...live, type: "match", plays: [], sourceAt: "x", heardAt: null, players: 1, serverNow: SERVER_NOW },
    { type: "standings", rev: 9, rows: {} }, { type: "standings", rev: 9, rows: [{ rank: 1 }] }, { type: "standings", rows: [] }, { type: "player_joined", name: 3, players: 1 },
    { type: "joined", name: "Ada", picks: null }, { type: "joined", name: "", picks: {} }, { type: "pick_ok", questionId: "q1_win" },
    { type: "pick_rejected", questionId: "q1_win", reason: "party", kept: null }, { type: "pick_rejected", questionId: "q1_win", reason: "locked" }, { type: "name_invalid", reason: "party" },
    { type: "joined", name: "Ada", picks: {} }, { type: "name_taken" }, { type: "match_full" }, { type: "pick_ok", questionId: "q1_win", choice: "home" }, // readable, but asked by nobody
  ]) room.send(message);
  await settle(page);
  expect(await page.locator("body").innerText()).toBe(before);
});

test("a visitor's pick, full: nothing invites to join", async ({ page }) => {
  await ROOM_STATES["room-full"](page);
  await choice(page, "Bulldogs").click();
  await expect(pickStatus(page)).toHaveText(SOLO_ONLY);
});
test("a visitor's pick, full by the answer to a press: nothing invites to join any more", async ({ page }) => {
  const { room } = await openRoom(page);
  await choice(page, "Bulldogs").click();
  await expect(pickStatus(page)).toHaveText(SOLO);
  room.joinAnswer = { type: "match_full" };
  await nameField(page).fill("Lee");
  await join(page).click();
  await expect(pickStatus(page)).toHaveText(SOLO_ONLY);
});
test("a visitor's pick, the room down then back: joining is offered only when it can be done", async ({ page }) => {
  const room = new MatchRoom();
  room.door = "refused";
  await openAnswer(page, { host: ANSWERS.open, room });
  await choice(page, "Bulldogs").click();
  await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
  await expect(pickStatus(page)).toHaveText(SOLO); // the quick retries are not over
  await untilDown(page);
  expect(room.connections).toBe(5); // the first one, then four quick retries
  await expect(pickStatus(page)).toHaveText(SOLO_ONLY);
  room.door = "open";
  await run(page, 60_000);
  await expect(join(page)).toBeVisible();
  await expect(pickStatus(page)).toHaveText(SOLO);
  await expect(choice(page, "Bulldogs")).toHaveAttribute("aria-pressed", "true");
});

// ---------- The leaderboard ----------

for (const total of [0, 21]) {
  for (const hasPick of [false, true]) {
    test(`my points are in line with the others, ${hasPick ? "with" : "without"} a pick, ${total ? "with" : "without"} a count`, async ({ page }) => {
      const room = new MatchRoom();
      room.rows = [row(1, "Zoe", 210, { total }), row(2, "Lee", 90, { total }), row(3, "Chalk", 0, { total, isBot: true })];
      await openRoom(page, { room });
      await enter(page);
      if (hasPick) await save(page, "Nth Melbourne");
      for (const width of [320, 390, 899]) {
        await page.setViewportSize({ width, height: 844 });
        const places = await leaderboard(page).getByRole("listitem").evaluateAll((all) => all.map((e) => {
          const [name, pick, count, points] = [...e.children].slice(1).map((cell) => cell.getBoundingClientRect());
          const edge = (cell: Element) => { const range = document.createRange(); range.selectNodeContents(cell); return range.getBoundingClientRect(); };
          return { points: edge(e.lastElementChild!).right, row: e.getBoundingClientRect().right, name: name.left, pick: pick.left, isUnder: pick.top >= name.bottom, mark: e.children[2].firstElementChild?.getBoundingClientRect().left, isCountOnLine: count.width === 0 || count.right <= points.left };
        }));
        for (const place of places) {
          expect(place.points, `${width} px`).toBeCloseTo(places[0].points, 1);
          expect(place.points, `${width} px`).toBeCloseTo(place.row, 1);
          expect(place.isCountOnLine, `${width} px`).toBe(true);
        }
        if (hasPick && total) {
          expect(places[1].isUnder, `${width} px`).toBe(true);
          expect(places[1].mark, `${width} px`).toBeCloseTo(places[1].name, 1);
        }
      }
    });
  }
}

test("an older leaderboard or an older moment is left aside, whatever the order", async ({ page }) => {
  const { room } = await openRoom(page);
  room.sendStandings([row(1, "New", 50)], 4);
  await expect(leaderboard(page)).toContainText("New");
  room.sendStandings([row(1, "Old", 90)], 3);
  room.play("playing", 1, 100);
  await expect(tabs(page)).toHaveCount(5);
  room.send({ type: "live", from: 0, rev: 0, state: { ...room.played.state, clock: 500 }, closed: { q1_w10: {} }, changed: [] });
  await settle(page);
  expect(await rows(page)).toEqual(["1 New 5 of 21 5 correct out of 21 50"]);
  await expect(tab(page, "From 10:00")).toBeVisible();
  room.sendStandings([row(1, "Same", 60)], 4);
  await expect(leaderboard(page)).toContainText("Same");
});
test("the rows of the read until those of the room, then a player who joins before and after them", async ({ page }) => {
  const room = new MatchRoom();
  room.syncAnswer = "silent";
  await openAnswer(page, { host: openAt(SERVER_NOW + 25 * MINUTE, {}, { standings: [row(1, "Zoe", 20), row(2, "Ada", 0)] }), room });
  await expect.poll(() => room.syncs).toBe(1);
  expect(await rows(page)).toEqual(["1 Zoe 2 of 21 2 correct out of 21 20", "2 Ada 0 of 21 0 correct out of 21 0"]);
  room.send({ type: "player_joined", name: "Lou", players: 3 });
  await expect(leaderboard(page)).toContainText("Lou");
  expect((await rows(page)).map((words) => words.slice(0, 5))).toEqual(["1 Zoe", "2 Ada", "2 Lou"]);
  room.sendStandings([row(1, "Zoe", 20, { total: 0 }), row(2, "Kim", 0, { total: 0 })], 1);
  await expect(leaderboard(page)).toContainText("Kim");
  expect(await rows(page)).toEqual(["1 Zoe 20", "2 Kim 0", "2 Lou 0"]);
  room.send({ type: "player_joined", name: "Kim", players: 3 });
  await settle(page);
  expect(await rows(page)).toHaveLength(3);
});
test("before any row: a sentence", async ({ page }) => {
  const room = new MatchRoom();
  room.syncAnswer = "silent";
  await openAnswer(page, { host: ANSWERS.open, room });
  await expect(leaderboard(page)).toContainText("The leaderboard will show up here.");
});
test("my row follows the question on screen, and says what I have picked", async ({ page }) => {
  await openPlayer(page);
  const mine = leaderboard(page).locator("[data-mine]");
  await save(page, "Nth Melbourne");
  await expect(mine).toHaveText(/^3?1? ?Lee You Nth Melbourne\s+0$/);
  await expect(mine.locator("[data-mark], svg")).not.toHaveCount(0);
  await tab(page, "Goals").click();
  await expect(mine).not.toContainText("Nth Melbourne");
  await save(page, "8 or more");
  await expect(mine).toContainText("8 or more");
  await expect(leaderboard(page)).not.toContainText("correct");
});
test("alone with the CPU players: a sentence, until someone joins. Not for a visitor", async ({ page }) => {
  const room = new MatchRoom();
  room.names = [];
  await openRoom(page, { room });
  const alone = leaderboard(page).getByText("Just you and the CPUs for now.");
  await expect(alone).toHaveCount(0);
  await enter(page);
  await expect(alone).toBeVisible();
  room.send({ type: "player_joined", name: "Zoe", players: 2 });
  await expect(alone).toHaveCount(0);
});
test("53 rows, in the order received, with the longest nickname", async ({ page }) => {
  await ROOM_STATES["room-longest"](page);
  const shown = await rows(page);
  expect(shown).toHaveLength(53);
  expect(shown.map((words) => words.split(" ")[0])).toEqual(LONG_BOARD.map(({ rank }) => String(rank)));
  await expect(me(page)).toContainText("210 pts");
});

// ---------- The token ----------

test("the token is neither in the page, nor in an address, nor in the console", async ({ page }) => {
  const { room } = await openPlayer(page); // checked after every test too
  const token = String(room.joins[0].token);
  await save(page, "Bulldogs");
  expect(await page.content()).not.toContain(token);
  expect(page.url()).not.toContain(token);
  expect(await page.evaluate(() => JSON.stringify(performance.getEntriesByType("resource")))).not.toContain(token);
  expect(await keptNickname(page)).toBe("Lee");
});

// ---------- Layout, keyboard, accessibility ----------

const LAYOUTS: Record<string, (page: Page) => Promise<unknown>> = {
  ...ROOM_STATES,
  "two long names, a pick": async (page) => { await openRoom(page, { host: openAt(SERVER_NOW + MINUTE, LONGEST) }); await choice(page, "Collingwood").click(); },
  "two long names, my pick on the longest": async (page) => { await openRoom(page, { host: openAt(SERVER_NOW + MINUTE, LONGEST) }); await choice(page, "Nth Melbourne").click(); },
  "three answers, the other one picked": async (page) => { await openPlaying(page, LONGEST); await choice(page, "Collingwood").click(); },
  "three answers, level picked": async (page) => { await openPlaying(page, { home: "North Melbourne", away: "Collingwood" }, 480); await choice(page, "Level").click(); },
  "the longest name of all": (page) => openPlaying(page, { home: "Greater Western Sydney", away: "North Melbourne" }),
};
/** With the edges of the sizes of the answers. */
const PANEL_WIDTHS = [...WIDTHS, 346, 389, 1_339, 1_340, 1_599].sort((a, b) => a - b);
// In px. The browser of the CI draws the same text about 2 px wider: the 6 px are there to absorb it, so they cannot all be left over there.
const SPARE = process.env.CI ? 3 : 6;
/** What the panel must respect at every size, in addition to the checks of the two pages. */
const panelFlaws = (page: Page) => page.evaluate((spare) => {
  const flaws: string[] = [], zone = document.querySelector<HTMLElement>(".prediction")!;
  if (innerWidth < 900) {
    if (zone.offsetHeight > 320) flaws.push(`the panel is ${zone.offsetHeight} px high`);
    scrollTo(0, document.documentElement.scrollHeight);
    const last = document.querySelector("footer")!.getBoundingClientRect().bottom, top = zone.getBoundingClientRect().top;
    if (last > top + 0.5) flaws.push("the panel hides the bottom of the page");
    scrollTo(0, 0);
  }
  for (const e of zone.querySelectorAll<HTMLElement>("[data-option] > span:last-child, [data-tab] > span:first-child")) {
    const range = document.createRange(), box = e.closest("button")!.getBoundingClientRect();
    range.selectNodeContents(e);
    const lines = new Set([...range.getClientRects()].map(({ top }) => top)), text = range.getBoundingClientRect();
    if (lines.size !== 1) flaws.push(`"${e.textContent}" is on ${lines.size} lines`);
    if (text.left < box.left + 1 || text.right > box.right - 1) flaws.push(`"${e.textContent}" leaves its button`);
  }
  // What an answer leaves free once its mark, the gap and its name on one line have their place.
  for (const button of zone.querySelectorAll<HTMLElement>("[data-option]")) {
    const name = button.lastElementChild as HTMLElement, { paddingLeft, paddingRight, columnGap } = getComputedStyle(button), range = document.createRange();
    name.style.whiteSpace = "nowrap";
    range.selectNodeContents(name);
    const marks = [...button.children].slice(0, -1).map((mark) => mark.getBoundingClientRect().width + parseFloat(columnGap));
    const left = button.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - marks.reduce((sum, width) => sum + width, 0) - range.getBoundingClientRect().width;
    name.style.whiteSpace = "";
    if (left < spare) flaws.push(`"${name.textContent}" has ${left.toFixed(1)} px to spare`);
  }
  const all = [...document.querySelectorAll<HTMLElement>("header > *, header [data-me] > *")].filter((e) => e.checkVisibility() && e.role !== "status" && !e.matches("[data-me]"));
  const places = all.map((e) => e.getBoundingClientRect());
  for (const [i, { left, right }] of places.entries()) {
    if (right > innerWidth) flaws.push(`"${all[i].textContent}" leaves the header`);
    if (i > 0 && left - places[i - 1].right < 6) flaws.push(`"${all[i].textContent}" is too close in the header`);
  }
  return flaws;
}, SPARE);
for (const [state, open] of Object.entries(LAYOUTS)) {
  test(`layout from 320 to 1440 px: ${state}`, async ({ page }) => {
    await open(page);
    await expectNoFlaw(page);
    for (const width of PANEL_WIDTHS) for (const height of [844, 700]) {
      await page.setViewportSize({ width, height });
      expect.soft(await panelFlaws(page), `${width} x ${height}`).toEqual([]);
    }
  });
}
test("the message under the header takes the whole width, at every size", async ({ page }) => {
  await ROOM_STATES["room-down"](page);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    const box = (await notice(page).boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.width).toBe(width);
    expect(box.y).toBeGreaterThanOrEqual(48);
  }
});
test("on a phone, the panel steps aside while the nickname is typed", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openRoom(page);
  await nameField(page).focus();
  await expect(panel(page)).not.toBeInViewport();
});
test("with the keys: the picks, the tabs, the form", async ({ page }) => {
  const { room } = await openRoom(page);
  const names: string[] = [];
  for (let i = 0; i < 11; i++) {
    await page.keyboard.press("Tab");
    names.push(await page.evaluate(() => document.activeElement!.textContent!.trim() || document.activeElement!.tagName));
    expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe("solid");
  }
  expect(names).toEqual(["Rally", "All matches", "Nth Melbourne", "Bulldogs", "Q1 winner", "First goal", "Goals", "Match", "INPUT", "Join the match", "Scores by Squiggle (squiggle.com.au)"]);
  await nameField(page).focus();
  await page.keyboard.type("Lee");
  await page.keyboard.press("Enter");
  await expectIn(page);
  await expect(leaderboard(page).getByRole("heading")).toBeFocused();
  await tab(page, "Goals").focus();
  await page.keyboard.press("Space");
  await choice(page, "6 or 7").focus();
  await page.keyboard.press("Enter");
  await expect(pickStatus(page)).toHaveText(SAVED);
  await expect(choice(page, "6 or 7")).toBeFocused();
  expect(room.picks).toEqual(["q1_goals mid"]);
});
for (const state of Object.keys(ROOM_STATES)) {
  test(`the headings are in order: ${state}`, async ({ page }) => {
    await ROOM_STATES[state](page);
    expect(await page.locator("h1, h2, h3, h4").evaluateAll((all) => all.map((e) => Number(e.tagName[1])))).toEqual([1, 2, 2, 2]);
  });
}
for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const [state, open] of Object.entries(ROOM_STATES)) {
        test(`accessibility: ${state}`, async ({ page }) => {
          await open(page);
          await page.evaluate(() => Promise.all(document.getAnimations().map(({ finished }) => finished))); // the colours of the answers
          expect(await violationsOf(page)).toEqual([]);
        });
      }
    });
  }
}
