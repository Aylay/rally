// Every state of the prediction panel, shared by the checks of layout and accessibility and by the screenshots.
import { expect, type Page } from "@playwright/test";
import {
  expectJoined, joinAsLee, lastResult, notice, openPage, openSynced, option, panel, panelTitle, pick, pickStatus, recapLines, sharedLoop, standings,
  untilArmed,
} from "./app";

export const LEE = JSON.stringify({ name: "Lee", token: "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11" });
export const TEXTS = {
  saved: "Pick saved. You can change it until picks close.",
  sending: "Saving your pick…",
  unsaved: "Not saved yet. We'll retry if picks are still open.",
  late: "Too late. Picks were already closed.",
  lateKept: "Too late to change. Your earlier pick stands.",
  limit: "Too many changes. Your last saved pick stands.",
  failed: "That pick didn't go through. Try again.",
  lockedNone: "Picks are closed. You sat this one out.",
  noPick: "Full time. France win bronze.",
};

const at = (sequence: number, loop = 1) => ({ loop, sequence });

/** Lee joins, picks (or not), and the first prediction resolves. */
export async function openResult(page: Page, choice: string | null, message: string) {
  const app = await openSynced(page, at(5));
  await joinAsLee(page);
  if (choice) await pick(page, choice);
  await app.jumpTo(at(16));
  await expect(pickStatus(page)).toHaveText(message);
  return app;
}

/** Lee has France saved, or nothing, then clicks on Australia: the server refuses. */
async function refusePick(page: Page, reason: string, kept: string | null, message: string) {
  const app = await openSynced(page, at(5)), { room } = app;
  await joinAsLee(page);
  if (kept) await pick(page, "France");
  room.pickAnswer = "silent";
  await option(page, "Australia").click();
  await expect.poll(() => room.picks.length).toBe(kept ? 2 : 1);
  room.refuse(reason, kept);
  await expect(pickStatus(page)).toHaveText(message);
  if (reason !== "locked") return;
  await app.jumpTo(at(12));
  await expect(panel(page).getByText("Locked", { exact: true })).toBeVisible();
  await expect(pickStatus(page)).toHaveText(message);
}

/** The first result is recalled while the second prediction, which has three answers, is open. */
async function recall(page: Page, choice: string | null, message: string) {
  const app = await openSynced(page, at(5));
  if (choice) await pick(page, choice);
  await app.jumpTo(at(18));
  await expect(lastResult(page)).toHaveText(message);
}

const PICKS = { pred_q1_leader: "team_aus", pred_h1_topscorer: "player_fournier", pred_bronze: "team_fra" };

/** Lee, whose picks are saved, opens the page during the break. The server gives these rows. */
async function openBreak(page: Page, picks: Record<string, string>, rows: string[], title: string) {
  const room = await openPage(page, at(76), { storage: LEE, door: "stuck" });
  await expect(sharedLoop(page, 1)).toBeVisible();
  room.savedPicks = picks;
  room.syncAnswer = standings(at(73), rows, { picks: { Lee: picks, Zed: PICKS } });
  room.unblock("open");
  await expectJoined(page);
  await expect(panelTitle(page)).toHaveText(title);
  await expect(recapLines(page)).toHaveCount(3);
}

/** Lee comes back, and the server has not given their picks yet. */
async function rejoinAt(page: Page, sequence: number) {
  await openPage(page, at(sequence), { storage: LEE, door: "stuck" });
  await expect(sharedLoop(page, 1)).toBeVisible();
  await expect(notice(page)).toHaveText("Getting your spot back…");
}

export const PANEL_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "start": async (page) => {
    await openSynced(page, at(1));
    await expect(panelTitle(page)).toHaveText("Tip-off! First prediction opens in a moment.");
  },
  "pick-open": (page) => openSynced(page, at(40)),
  "pick-open-three": (page) => openSynced(page, at(23)),
  "solo-pick": async (page) => {
    await openSynced(page, at(5));
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText("Playing solo. Join to get on the shared board.");
  },
  "pick-saved": async (page) => {
    await openSynced(page, at(5));
    await joinAsLee(page);
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText(TEXTS.saved);
  },
  "pick-saved-three": async (page) => {
    await openSynced(page, at(18));
    await joinAsLee(page);
    await pick(page, "Fournier");
    await expect(pickStatus(page)).toHaveText(TEXTS.saved);
  },
  "pick-sending": async (page) => {
    const { room, run } = await openSynced(page, at(5));
    await joinAsLee(page);
    room.pickAnswer = "silent";
    await pick(page, "Australia", null);
    await run(400);
    await expect(pickStatus(page)).toHaveText(TEXTS.sending);
  },
  "pick-unconfirmed": async (page) => {
    const { room } = await openSynced(page, at(18));
    await joinAsLee(page);
    await room.cutConnection();
    await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
    await pick(page, "Fournier", null);
    await expect(pickStatus(page)).toHaveText(TEXTS.unsaved);
  },
  "pick-late": (page) => refusePick(page, "locked", null, TEXTS.late),
  "pick-late-kept": (page) => refusePick(page, "locked", "team_fra", TEXTS.lateKept),
  "pick-limit": (page) => refusePick(page, "rate_limited", "team_fra", TEXTS.limit),
  "pick-failed": (page) => refusePick(page, "not_open", null, TEXTS.failed),
  "last-result-hit": (page) => recall(page, "Australia", "Q1 leader: Australia. You got it, +10 pts."),
  "last-result-miss": (page) => recall(page, "France", "Q1 leader: Australia. You picked France."),
  "last-result-none": (page) => recall(page, null, "Q1 leader: Australia. No pick from you."),
  "pick-locked": async (page) => {
    const { jumpTo } = await openSynced(page, at(5));
    await joinAsLee(page);
    await pick(page, "Australia");
    await jumpTo(at(12));
    await expect(pickStatus(page)).toHaveText("Your pick: Australia. Waiting for the result.");
  },
  "pick-locked-none": async (page) => {
    await openSynced(page, at(25));
    await expect(pickStatus(page)).toHaveText(TEXTS.lockedNone);
  },
  "result-correct": (page) => openResult(page, "Australia", "Australia. You got it: +10 pts."),
  "result-missed": (page) => openResult(page, "France", "Australia. You picked France."),
  "result-missed-three": async (page) => {
    const { jumpTo } = await openSynced(page, at(18));
    await pick(page, "Fournier");
    await jumpTo(at(31));
    await expect(pickStatus(page)).toHaveText("Ingles. You picked Fournier.");
  },
  "result-no-pick": (page) => openResult(page, null, "Australia. No pick from you this time."),
  "unknown-locked": (page) => rejoinAt(page, 12),
  "unknown-result": (page) => rejoinAt(page, 16),
  "unknown-last-result": (page) => rejoinAt(page, 18),
  "unknown-break": (page) => rejoinAt(page, 76),
  "break": (page) => openBreak(page, PICKS, ["1 Lee 20", "2 Rebel 10", "2 Zed 10", "4 Chalk 0", "4 Flip 0"], "Full time. You finished 1st."),
  "break-equal": (page) =>
    openBreak(page, PICKS, ["1 Lee 20", "1 Rebel 20", "1 Zed 20", "4 Chalk 0", "4 Flip 0"], "Full time. You finished equal 1st."),
  "break-no-pick": (page) => openBreak(page, {}, ["1 Rebel 20", "1 Zed 20", "3 Chalk 0", "3 Flip 0", "3 Lee 0"], TEXTS.noPick),
  "break-stale": async (page) => {
    const { room, jumpToBreak, run } = await openSynced(page, at(40));
    await joinAsLee(page);
    await pick(page, "France");
    await expect(pickStatus(page)).toHaveText(TEXTS.saved);
    room.syncAnswer = "silent";
    await untilArmed(page, 400, () => jumpToBreak(1, 0));
    await run(12_400);
    await expect(page.getByText("Points may be out of date.")).toBeVisible();
    await expect(panelTitle(page)).toHaveText(TEXTS.noPick);
  },
};
