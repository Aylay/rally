// The states of the leaderboard and of the nickname form, shared by the checks of layout and accessibility and by the screenshots.
import { PREDICTIONS } from "@rally/engine";
import { expect, type Page } from "@playwright/test";
import {
  expectJoined, expectPicks, finalLabel, joinButton, joiningButton, leaderboard, myRow, nameStatus, notice, openPage, openSynced, scoresStatus, sharedLoop,
  standingRows, submitName, untilArmed, type Choices,
} from "./app";
import { LEE } from "./panelStates";

const at = (sequence: number, loop = 1) => ({ loop, sequence });
export const Q1 = "pred_q1_leader", H1 = "pred_h1_topscorer", BRONZE = "pred_bronze";
export const picksOf = (q1?: string, h1?: string, bronze?: string): Choices =>
  Object.fromEntries([[Q1, q1], [H1, h1], [BRONZE, bronze]].filter(([, choice]) => choice));

/** Lee, Bob and Cobra have answered everything, Chloé nothing. */
export const ANSWERS: Record<string, Choices> = {
  Lee: picksOf("team_aus", "player_fournier", "team_fra"),
  Bob: picksOf("team_fra", "player_ingles", "team_fra"),
  Cobra: picksOf("team_aus", "player_ingles", "team_aus"),
};
const OTHERS = ["Bob", "Cobra", "Chloé"];
export const ALONE = "Just you and the CPUs for now.";
export const LONG = "W".repeat(20);

/** The room, for a visitor. The server knows `answers`. */
export async function openRoom(page: Page, sequence: number, { answers = ANSWERS, others = OTHERS } = {}) {
  const app = await openSynced(page, at(sequence)), { room } = app;
  room.others = others;
  room.knows(answers);
  room.sendRoster();
  room.sendStandings();
  await room.handled();
  return app;
}

/** Those whose prediction is open, at least: nobody can pick before. */
const pickedBy = (sequence: number, choices: Choices = {}) =>
  Object.fromEntries(PREDICTIONS.filter((p) => p.openAtSequence <= sequence && choices[p.id]).map((p) => [p.id, choices[p.id]]));

/** The same, once I am in: Lee, unless `name` is given. */
export async function openRoomIn(page: Page, sequence: number, options: Parameters<typeof openRoom>[2] = {}, name = "Lee") {
  const app = await openRoom(page, sequence, options), { room } = app;
  room.savedPicks = pickedBy(sequence, (options.answers ?? ANSWERS)[name]);
  await submitName(page, name);
  await expectJoined(page, room.others.length + 1);
  room.sendStandings();
  await room.handled();
  return app;
}

/** Lee comes back after a reload, and waits for their spot. `isKnown`: the standings already have their row. */
export async function openRejoining(page: Page, sequence: number, isKnown: boolean) {
  const room = await openPage(page, at(sequence), { storage: LEE, door: "stuck" });
  await expect(sharedLoop(page, 1)).toBeVisible();
  const { Lee, ...others } = ANSWERS;
  room.others = OTHERS;
  room.joinAnswer = "silent";
  room.savedPicks = pickedBy(sequence, Lee);
  room.knows(isKnown ? ANSWERS : others);
  room.unblock("open");
  await expect(notice(page)).toHaveText("Getting your spot back…");
  await expect(standingRows(page)).toHaveCount(isKnown ? 7 : 6);
  await expect(myRow(page, "Lee")).toHaveCount(isKnown ? 1 : 0);
  return room;
}

/** 99 players once I am in, with the longest names, a rank of three digits and the longest answers. */
export function crowd() {
  const others = [LONG, "Constantinople Smith", ...Array.from({ length: 96 }, (_, i) => `Player ${i + 1}`)];
  const answers = Object.fromEntries(others.slice(0, 95).map((name, i): [string, Choices] =>
    [name, picksOf("team_aus", i < 3 ? "player_ingles" : "player_fournier", i % 3 ? "team_aus" : "team_fra")]));
  return { others, answers };
}

/** `silence`: how long the server does not answer the request that follows a result. */
async function openSilent(page: Page, message: string, silence: number) {
  const app = await openRoomIn(page, 30);
  app.room.syncAnswer = "silent";
  await untilArmed(page, 400, () => app.jumpTo(at(31)));
  await app.run(400 + silence);
  await expect(scoresStatus(page)).toHaveText(message);
}

async function refuse(page: Page, name: string, message: string) {
  await openRoom(page, 8);
  if (name) await submitName(page, name);
  else await joinButton(page).click();
  await expect(nameStatus(page)).toHaveText(message);
}

export const BOARD_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "loop-start": (page) => openRoomIn(page, 1),
  "arrival": (page) => openRoom(page, 8),
  "room-empty": (page) => openRoom(page, 40, { others: [], answers: {} }),
  "joining": async (page) => {
    const { room } = await openRoom(page, 8);
    room.joinAnswer = "silent";
    await submitName(page, "Lee");
    await expect(joiningButton(page)).toBeDisabled();
  },
  "name-taken": async (page) => {
    const { room } = await openRoom(page, 8);
    room.joinAnswer = { type: "name_taken", name: "Cobra" };
    await submitName(page, "Cobra");
    await expect(nameStatus(page)).toHaveText("That name is taken. Try another.");
  },
  "name-charset": (page) => refuse(page, "ada_99", "Use letters and numbers, with single spaces or hyphens between them."),
  "name-empty": (page) => refuse(page, "", "Use 2 to 20 characters."),
  "ties": (page) => openRoomIn(page, 62),
  "busy": async (page) => {
    await openRoomIn(page, 62, crowd(), "M".repeat(20));
    await expect(standingRows(page)).toHaveCount(102);
  },
  "alone": async (page) => {
    await openRoomIn(page, 40, { others: [], answers: { Lee: picksOf("team_aus", "player_fournier") } });
    await expect(leaderboard(page).getByText(ALONE)).toBeVisible();
  },
  "pick-open": (page) => openRoomIn(page, 40),
  "pick-locked": (page) => openRoomIn(page, 65),
  "pick-locked-three": async (page) => {
    await openRoomIn(page, 25);
    await expectPicks(page, { Lee: "Fournier", Bob: "Ingles", Cobra: "Ingles", "Chloé": "", Chalk: "Mills", Flip: "Mills", Rebel: "Fournier" });
  },
  "rejoining": async (page) => {
    await openRejoining(page, 40, false);
    await page.clock.runFor(400);
    await expect(scoresStatus(page)).toHaveText("Updating points…");
  },
  "rejoining-with-row": (page) => openRejoining(page, 40, true),
  "updating": (page) => openSilent(page, "Updating points…", 400),
  "stale": (page) => openSilent(page, "Points may be out of date.", 12_000),
  "loop-end": async (page) => {
    const { room, jumpToBreak } = await openRoomIn(page, 62);
    await jumpToBreak(1);
    await expect(finalLabel(page)).toBeVisible();
    room.sendStandings();
    await room.handled();
  },
  "replaced": async (page) => {
    const { room } = await openRoomIn(page, 40);
    room.replace();
    await expect(notice(page)).toHaveText("You're now playing in another tab.");
  },
};
