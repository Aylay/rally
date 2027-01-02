// The states of the page of a match whose picks are open, shared by its checks and by the screenshots.
import { expect, type Page } from "@playwright/test";
import { SERVER_NOW, leaderboard, nameField, notice, panel, settle } from "./app";
import { run } from "./footballChecks";
import { chip } from "./footballStates";
import { MatchRoom, answers, choice, enter, join, save, tab } from "./matchRoom";
import { ANSWERS, LONG_BOARD, matchAnswer, openAnswer } from "./matchStates";

const MINUTE = 60_000;
/** The longest short name on one side, and the longest one of all on the other. */
export const LONGEST = { home: "Collingwood", away: "North Melbourne" };
export const openAt = (startAt: number, match: object = {}, changes: Record<string, unknown> = {}) =>
  matchAnswer("open", null, changes, { startAt, localTime: "2027-01-15T19:25", ...match });

type Replies = Omit<Parameters<typeof openAnswer>[1], "host"> & { host?: Parameters<typeof openAnswer>[1]["host"] };
/** Opens a match whose picks are open, by default, and waits for the leaderboard of its room. */
export async function openRoom(page: Page, { host = ANSWERS.open, ...options }: Replies = {}) {
  const opened = await openAnswer(page, { host, ...options });
  await expect(leaderboard(page).getByRole("listitem").first()).toBeVisible();
  await settle(page);
  return opened;
}
/** With a quarter in progress in the room: five questions are open. */
export async function openPlaying(page: Page, match: object = {}, clock = 100) {
  const room = new MatchRoom();
  const opened = await openRoom(page, { host: openAt(SERVER_NOW + 25 * MINUTE, match), room });
  room.play("playing", 1, clock);
  await expect(answers(page)).toHaveCount(3);
  return opened;
}
export const DOWN = "Predictions are unavailable right now. We'll keep trying.";
/** Lets the time pass until the quick retries have all failed. */
export async function untilDown(page: Page) {
  await expect.poll(async () => {
    await run(page, 1_000);
    return notice(page).innerText();
  }, { intervals: [20], timeout: 15_000 }).toBe(DOWN);
}
async function openPicked(page: Page) {
  const opened = await openRoom(page);
  await enter(page);
  await save(page, "Nth Melbourne");
  for (const [name, answer] of [["First goal", "Bulldogs"], ["Goals", "6 or 7"], ["Match", "Bulldogs"]]) {
    await tab(page, name).click();
    await save(page, answer);
  }
  return opened;
}

export const ROOM_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "room-visitor": (page) => openRoom(page),
  "room-visitor-picked": async (page) => {
    await openRoom(page);
    await choice(page, "Bulldogs").click();
    await expect(panel(page).getByRole("status")).toContainText("Playing solo.");
  },
  "room-player": async (page) => { await openRoom(page); await enter(page); },
  "room-player-four-picks": openPicked,
  "room-name-taken": async (page) => {
    await openRoom(page);
    await nameField(page).fill("Zed");
    await join(page).click();
    await expect(leaderboard(page).getByRole("alert")).toHaveText("That name is taken in this match. Try another.");
  },
  "room-full": async (page) => {
    const room = new MatchRoom();
    room.door = "refused";
    await openAnswer(page, { host: matchAnswer("open", null, { isFull: true }, { startAt: SERVER_NOW + 25 * MINUTE, localTime: "2027-01-15T19:25" }), room });
    await expect(leaderboard(page).getByText("This match is full.")).toBeVisible();
  },
  "room-full-picked": async (page) => {
    await ROOM_STATES["room-full"](page);
    await choice(page, "Bulldogs").click();
    await expect(panel(page).getByRole("status")).toContainText("Solo pick.");
  },
  "room-down": async (page) => {
    const room = new MatchRoom();
    room.door = "refused";
    await openAnswer(page, { host: ANSWERS.open, room });
    await untilDown(page);
  },
  "room-hold": async (page) => {
    const { server, reply } = await openPicked(page);
    reply({ ...ANSWERS["hold-no-score"], match: ANSWERS.open.match });
    await settle(page);
    await page.clock.runFor(15_000);
    await expect.poll(() => server.homeReads).toBe(1);
    await expect(chip(page)).toHaveText("On hold");
  },
  "room-late": async (page) => {
    await openRoom(page, { host: openAt(SERVER_NOW - MINUTE) });
    await expect(page.getByText("Waiting for the match to start.")).toBeVisible();
  },
  "room-three-answers": (page) => openPlaying(page, LONGEST),
  "room-three-answers-picked": async (page) => {
    await openPlaying(page, LONGEST);
    await enter(page);
    await save(page, "Nth Melbourne");
  },
  "room-longest": async (page) => {
    const room = new MatchRoom();
    room.rows = LONG_BOARD.slice(0, 53);
    await openRoom(page, { host: openAt(SERVER_NOW + 25 * MINUTE, { home: "Greater Western Sydney", away: "North Melbourne" }), room });
    await enter(page, "Bartholomew-Maximus2");
    await save(page, "Nth Melbourne");
  },
};
