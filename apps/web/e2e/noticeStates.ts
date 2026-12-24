// The messages about the connection, shared by their checks, those of accessibility and the screenshots.
import { expect, type Page } from "@playwright/test";
import { expectJoined, expectPoints, expectRejoining, expectRetryAfter, joinAsLee, notice, openPage, openSynced, standings, submitName } from "./app";
import { LONG } from "./boardStates";
import { LEE } from "./panelStates";

const at = (sequence: number, loop = 1) => ({ loop, sequence });

export const NOTICE_TEXTS: Record<string, string> = {
  "rejoining": "Getting your spot back…",
  "reconnecting": "Connection lost. Reconnecting…",
  "solo-offline": "Shared play is unavailable. You're playing solo against the CPUs.",
  "local-replay": "Playing a local replay. Not synced with other visitors.",
  "replaced": "You're now playing in another tab.",
};

export const NOTICE_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "rejoining": async (page) => {
    await openPage(page, at(40), { storage: LEE, door: "stuck" });
    await expectRejoining(page);
  },
  "reconnecting": async (page) => {
    const { room } = await openSynced(page, at(40));
    await joinAsLee(page);
    await room.cutConnection();
    await expect(notice(page)).toHaveText(NOTICE_TEXTS.reconnecting);
  },
  "solo-offline": async (page) => {
    await openPage(page, at(40), { door: "refused" });
    await expect(notice(page)).toHaveText(NOTICE_TEXTS["solo-offline"]);
  },
  "local-replay": async (page) => {
    await openPage(page, at(40), { anchor: ["network"] });
    await expect(notice(page)).toHaveText(NOTICE_TEXTS["local-replay"]);
  },
  "replaced": async (page) => {
    const { room } = await openSynced(page, at(40));
    await joinAsLee(page);
    room.replace();
    await expect(notice(page)).toHaveText(NOTICE_TEXTS.replaced);
  },
};

/** The longest name, and a rank of three digits. */
export async function openRanked(page: Page) {
  const app = await openSynced(page, at(51));
  await submitName(page, LONG);
  await expectJoined(page);
  const others = Array.from({ length: 99 }, (_, i) => `1 P${i} 40`);
  app.room.send(standings(at(51), [...others, `100 ${LONG} 30`], { picks: { [LONG]: { pred_q1_leader: "team_aus" } } }));
  await expect(page.getByRole("banner").getByText("Rank 100")).toBeVisible();
  await expectPoints(page, 30);
  return app;
}

/** Each message with the longest name, as far as the state has one: a visitor is "You". */
export const LONG_NAME_STATES: Record<string, (page: Page) => Promise<unknown>> = {
  "rejoining": async (page) => {
    await openPage(page, at(40), { storage: JSON.stringify({ ...JSON.parse(LEE), name: LONG }), door: "stuck" });
    await expectRejoining(page);
  },
  "reconnecting": async (page) => {
    const { room } = await openRanked(page);
    await room.cutConnection();
    await expect(notice(page)).toHaveText(NOTICE_TEXTS.reconnecting);
  },
  "solo-offline": async (page) => {
    const { room } = await openRanked(page);
    room.door = "refused";
    await room.cutConnection();
    for (const delay of [2000, 4000, 8000, 15000]) await expectRetryAfter(page, "socket", delay);
    await expect(notice(page)).toHaveText(NOTICE_TEXTS["solo-offline"]);
  },
  "local-replay": async (page) => {
    await openPage(page, at(40), { anchor: ["network"], storage: JSON.stringify({ ...JSON.parse(LEE), name: LONG }) });
    await expect(notice(page)).toHaveText(NOTICE_TEXTS["local-replay"]);
  },
  "replaced": async (page) => {
    const { room } = await openRanked(page);
    room.replace();
    await expect(notice(page)).toHaveText(NOTICE_TEXTS.replaced);
  },
};
