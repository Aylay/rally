import { expect, test, type Page } from "@playwright/test";
import {
  HIDDEN, MAX_RANDOM, bannersSeen, checkConsoleAfterEachTest, expectPicks, expectPoints, expectRetryAfter, expectStandings,
  joinAsLee, openLocal, openSynced, pick, scoresStatus, standingRows, standings, status, submitName, untilArmed,
} from "./app";

checkConsoleAfterEachTest();

// pred_q1_leader: opens at 3, locks at 11, resolves at 16 (team_aus).
// pred_h1_topscorer: 17, 24, 31 (player_ingles). pred_bronze: 32, 60, 72 (team_fra).
// In loop 1, only Rebel has the first answer right.
const at = (sequence: number, loop = 1) => ({ loop, sequence });
const START = at(5);
const Q1 = "pred_q1_leader", H1 = "pred_h1_topscorer";
const AUS = { [Q1]: "team_aus" };
const UPDATING = "Updating scores…", STALE = "Scores may be out of date.";
const RECONNECTING = "Connection lost. Reconnecting…";

type App = Awaited<ReturnType<typeof openSynced>>;

/** Zed answers the first question, then the match jumps to `sequence`, where a request is planned after `delay`. */
async function planSync(page: Page, { room, jumpTo }: App, sequence: number, delay = 400) {
  room.sendPicked("Zed", Q1);
  await room.handled();
  await untilArmed(page, delay, () => jumpTo(at(sequence)));
}

const expectSyncs = async ({ room }: App, count: number) => {
  await room.handled();
  expect(room.syncs).toBe(count);
};

test.describe("requests", () => {
  test("one when the connection opens, for a visitor and for a player, and at each return", async ({ page }) => {
    const app = await openSynced(page, START);
    await expectSyncs(app, 1);
    await app.room.cutConnection();
    await expectRetryAfter(page, "socket", 2000);
    await expectSyncs(app, 2);
    await joinAsLee(page);
    await expectSyncs(app, 2);
    await app.room.cutConnection();
    await expectRetryAfter(page, "socket", 2000);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    await expectSyncs(app, 3);
  });

  for (const [who, choice] of [["nobody answers", null], ["only a visitor answers", "Australia"]] as const) {
    test(`one for the whole loop if ${who}`, async ({ page }) => {
      const app = await openSynced(page, START);
      if (choice) await pick(page, choice);
      for (const sequence of [11, 16, 24, 31, 60, 72]) {
        await app.jumpTo(at(sequence));
        await app.run(2000);
      }
      await expectSyncs(app, 1);
      await expectStandings(page, choice
        ? ["1 Rebel 20", "2 You 10", "3 Chalk 0", "3 Flip 0", "3 Zed 0"]
        : ["1 Rebel 20", "2 Chalk 0", "2 Flip 0", "2 You 0", "2 Zed 0"]);
    });
  }

  for (const [title, random, delay] of [["the shortest", 0, 400], ["the longest", MAX_RANDOM, 1900]] as const) {
    test(`at the lock and at the resolution, after ${title} delay`, async ({ page }) => {
      const app = await openSynced(page, START, { random });
      await planSync(page, app, 11, delay);
      await app.run(delay - 1);
      await expectSyncs(app, 1);
      await app.run(1);
      await expectSyncs(app, 2);

      await untilArmed(page, delay, () => app.jumpTo(at(16)));
      await app.run(delay - 1);
      await expectSyncs(app, 2);
      await app.run(1);
      await expectSyncs(app, 3);
      await app.run(5000);
      await expectSyncs(app, 3);
    });
  }

  test("my own saved pick counts as an answer", async ({ page }) => {
    const app = await openSynced(page, START);
    await joinAsLee(page);
    app.room.savedPicks = AUS;
    await app.room.cutConnection();
    await expectRetryAfter(page, "socket", 2000);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    await expectSyncs(app, 3); // the standings had no row for me: see the last test of this group
    await untilArmed(page, 400, () => app.jumpTo(at(11)));
    await app.run(400);
    await expectSyncs(app, 4);
  });

  test("the answers told by `standings` count too", async ({ page }) => {
    const app = await openSynced(page, START);
    app.room.send(standings(START, [], { picked: [Q1, "Zed"] }));
    await app.room.handled();
    await untilArmed(page, 400, () => app.jumpTo(at(11)));
    await app.run(400);
    await expectSyncs(app, 2);
  });

  test("the lock of a question that nobody has answered asks for nothing, a resolution does", async ({ page }) => {
    const app = await openSynced(page, START);
    await planSync(page, app, 16);
    await app.run(400);
    await expectSyncs(app, 2);
    await app.jumpTo(at(24));
    await app.run(2000);
    await expectSyncs(app, 2);
    await untilArmed(page, 400, () => app.jumpTo(at(31)));
    await app.run(400);
    await expectSyncs(app, 3);
  });

  test("a tab that jumps over several of them asks once", async ({ page }) => {
    const app = await openSynced(page, START);
    await planSync(page, app, 40);
    await app.run(5000);
    await expectSyncs(app, 2);
  });

  test("a new reason replaces the request that is planned, which still has to be reached", async ({ page }) => {
    const app = await openSynced(page, START, { random: MAX_RANDOM });
    await planSync(page, app, 11, 1900);
    await app.run(500);
    app.room.syncAnswer = "silent";
    app.room.savedPicks = AUS;
    await joinAsLee(page); // the standings have no row for me: asked at once
    await expectSyncs(app, 2);
    await app.run(1500);
    await expectSyncs(app, 2);
    await untilArmed(page, 1500, () => app.room.send(standings(at(10), [], { picked: [Q1, "Lee"] })));
    app.room.send(standings(at(11), [], { picks: { Lee: AUS } }));
    await app.room.handled();
    await app.run(3000);
    await expectSyncs(app, 2);
  });

  test("a request that comes due during another one leaves after its answer", async ({ page }) => {
    const app = await openSynced(page, START);
    app.room.syncAnswer = "silent";
    await planSync(page, app, 16);
    app.room.sendPicked("Zed", H1);
    await app.run(8400);
    await expectSyncs(app, 4); // two of them are retries, and the last one is still waited for
    await untilArmed(page, 400, () => app.run(3000)); // sequence 24
    await app.run(400);
    await expectSyncs(app, 4);
    app.room.send(standings(at(24), [], { picks: { Zed: AUS } }));
    await expectSyncs(app, 5);
  });

  test("picks given back by the server are looked for in the standings", async ({ page }) => {
    const app = await openSynced(page, START);
    await app.room.handled();
    app.room.savedPicks = AUS;
    await joinAsLee(page);
    await expectSyncs(app, 2);

    app.room.send(standings(START, ["1 Lee 0"], { picked: [Q1, "Lee"] }));
    await app.room.cutConnection();
    app.room.syncAnswer = "silent";
    await expectRetryAfter(page, "socket", 2000);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    await expectSyncs(app, 3);
  });
});

test.describe("answers", () => {
  test("too early: asks again after 1.5 seconds, twice at most, then says so", async ({ page }) => {
    const app = await openSynced(page, START);
    app.room.syncAnswer = standings(at(10), ["1 Zed 0"], { picked: [Q1, "Zed"] });
    await planSync(page, app, 11);
    await untilArmed(page, 1500, () => app.run(400));
    await expectSyncs(app, 2);
    await app.run(399);
    await expect(scoresStatus(page)).toHaveText("");
    await app.run(1);
    await expect(scoresStatus(page)).toHaveText(UPDATING);
    await app.run(1099);
    await expectSyncs(app, 2);
    await untilArmed(page, 1500, () => app.run(1));
    await expectSyncs(app, 3);
    await expect(scoresStatus(page)).toHaveText(UPDATING);
    await app.run(1499);
    await expectSyncs(app, 3);
    await app.run(1);
    await expectSyncs(app, 4);
    await expect(scoresStatus(page)).toHaveText(STALE);
    await app.run(3000);
    await expectSyncs(app, 4);

    app.room.send(standings(at(10), ["1 Zed 0"], { picked: [Q1, "Zed"] }));
    await app.room.handled();
    await expect(scoresStatus(page)).toHaveText(STALE); // still too early
    app.room.send(standings(at(11), ["1 Zed 0"], { picks: { Zed: AUS } }));
    await expect(scoresStatus(page)).toHaveText("");
  });

  test("silence: asks again after 4 seconds, twice at most, then says so until the next loop", async ({ page }) => {
    const app = await openSynced(page, START);
    app.room.syncAnswer = "silent";
    await planSync(page, app, 16);
    await app.run(400);
    await expectSyncs(app, 2);
    await app.run(399);
    await expect(scoresStatus(page)).toHaveText("");
    await app.run(1);
    await expect(scoresStatus(page)).toHaveText(UPDATING);
    for (const count of [3, 4]) {
      await app.run(count === 3 ? 3599 : 3999);
      await expectSyncs(app, count - 1);
      await app.run(1);
      await expectSyncs(app, count);
    }
    await app.run(3999);
    await expect(scoresStatus(page)).toHaveText(UPDATING);
    await app.run(1);
    await expect(scoresStatus(page)).toHaveText(STALE);
    await expectSyncs(app, 4);

    await app.jumpTo(at(2, 2));
    await expect(page.getByText("LOOP #2 · SERVER-SYNCED")).toBeVisible();
    await expect(scoresStatus(page)).toHaveText("");
  });

  test("silence and early answers share the two retries", async ({ page }) => {
    const app = await openSynced(page, START);
    app.room.syncAnswer = "silent";
    await planSync(page, app, 11);
    await app.run(4400);
    await expectSyncs(app, 3);
    app.room.syncAnswer = standings(at(10), [], {});
    await untilArmed(page, 1500, () => app.room.send(standings(at(10), [], {})));
    await app.run(1500);
    await expectSyncs(app, 4);
    await expect(scoresStatus(page)).toHaveText(STALE);
  });

  test("nothing is said without a connection", async ({ page }) => {
    const app = await openSynced(page, START);
    await joinAsLee(page);
    app.room.syncAnswer = "silent";
    await planSync(page, app, 11);
    await app.run(800);
    await expect(scoresStatus(page)).toHaveText(UPDATING);
    await app.room.cutConnection();
    await expect(status(page)).toHaveText(RECONNECTING);
    await expect(scoresStatus(page)).toHaveText("");

    await expectRetryAfter(page, "socket", 2000);
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    await app.run(12_000);
    await expect(scoresStatus(page)).toHaveText(STALE);
    await app.room.cutConnection();
    await expect(status(page)).toHaveText(RECONNECTING);
    await expect(scoresStatus(page)).toHaveText("");
  });

  test("an older one, or one of another loop, is ignored", async ({ page }) => {
    const { room } = await openSynced(page, at(20));
    const rows = ["1 Zed 10", "2 Chalk 0", "2 Flip 0", "2 Rebel 0", "2 You 0"];
    room.send(standings(at(20), rows.slice(0, 4), { picks: { Zed: AUS } }));
    await expectStandings(page, rows);
    room.send(standings(at(19), ["1 Zed 30"], { picks: { Zed: AUS } }));
    room.send(standings(at(21, 2), ["1 Zed 30"], { picks: { Zed: AUS } }));
    await room.handled();
    await expectStandings(page, rows);
  });
});

test.describe("leaderboard", () => {
  const ROWS = ["1 Zed 20", "2 Chalk 10", "3 Flip 0", "3 Lee 0", "3 Rebel 0"]; // not what the page would compute
  const KNOWN = { picks: { Zed: AUS } };

  test("shows the rows of the server as they are, with the players who are missing", async ({ page }) => {
    const { room } = await openSynced(page, at(20));
    await joinAsLee(page);
    room.send(standings(at(20), ROWS, KNOWN));
    await expectStandings(page, ROWS);
    room.sendRoster(["Lee", "Zoe"]); // Zed has left, Zoe has just joined
    await expectStandings(page, [...ROWS, "3 Zoe 0"]);
  });

  test("a visitor gets the same rows, and their own", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, START);
    await pick(page, "Australia");
    await jumpTo(at(20));
    room.send(standings(at(20), ROWS, KNOWN));
    await expectStandings(page, ["1 Zed 20", "2 Chalk 10", "2 You 10", "4 Flip 0", "4 Lee 0", "4 Rebel 0"]);
    await expectPoints(page, 10);
  });

  test("standings without any answer do not freeze the points of the bots", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, START);
    room.send(standings(START, ["1 Chalk 0", "1 Flip 0", "1 Rebel 0", "1 Zed 0"]));
    await room.handled();
    await jumpTo(at(18));
    const rows = ["1 Rebel 10", "2 Chalk 0", "2 Flip 0", "2 You 0", "2 Zed 0"];
    await expectStandings(page, rows);
    room.sendPicked("Zed", H1);
    await expect(standingRows(page).filter({ hasText: "Zed" })).toContainText("Picked");
    await expectStandings(page, rows);
    room.send(standings(at(18), ["1 Zed 30"], { picked: [H1, "Zed"] }));
    await expectStandings(page, ["1 Zed 30", "2 You 0"]);
  });

  test("the points are those of my row, and start again at 0 in each loop", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, START);
    await joinAsLee(page);
    await pick(page, "France");
    await jumpTo(at(16));
    await expect(page.getByText("Missed — Australia")).toBeVisible();
    room.send(standings(at(16), ["1 Lee 30", "2 Rebel 10"], { picks: { Lee: { [Q1]: "team_fra" } } }));
    await expectPoints(page, 30);
    await jumpTo(at(2, 2));
    await expectPoints(page, 0);
    await expectStandings(page, ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 Zed 0"]);
  });

  test("tells who has picked before the lock, and what only after", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, START);
    await joinAsLee(page);
    await pick(page, "Australia");
    room.sendRoster(["Lee", "Zed", "Zoe", "Max"]);
    room.sendPicked("Zed", Q1);
    room.send(standings(START, ["1 Lee 0", "1 Zoe 0"], { picked: [Q1, "Lee", "Zoe"] }));
    await expectPicks(page, { Lee: "AUS", Max: HIDDEN, Zed: "Picked", Zoe: "Picked" });
    // A choice that comes too early stays hidden.
    room.send(standings(START, ["1 Lee 0", "1 Zoe 0"], { picks: { Zoe: AUS }, picked: [Q1, "Lee", "Zoe"] }));
    await expectPicks(page, { Lee: "AUS", Max: HIDDEN, Zed: "Picked", Zoe: "Picked" });

    await jumpTo(at(11));
    await expect(page.getByText("PICKS CLOSED")).toBeVisible();
    room.send(standings(at(11), ["1 Chalk 0", "1 Flip 0", "1 Lee 0", "1 Rebel 0", "1 Zoe 0"],
      { picks: { Lee: AUS, Zoe: { [Q1]: "team_fra" } } }));
    await expectPicks(page, { Chalk: "FRA", Flip: "FRA", Lee: "AUS", Max: HIDDEN, Rebel: "AUS", Zed: "Picked", Zoe: "FRA" });
  });

  test("\"constructor\" is a player like any other", async ({ page }) => {
    const { room } = await openSynced(page, at(12));
    room.sendRoster(["constructor"]);
    await expectPicks(page, { You: HIDDEN, constructor: HIDDEN, Chalk: "FRA", Flip: "FRA", Rebel: "AUS" });
    room.send(standings(at(12), ["1 constructor 10"], { picks: { constructor: AUS } }));
    await expectStandings(page, ["1 constructor 10", "2 You 0"]);
    await expectPicks(page, { You: HIDDEN, constructor: "AUS" });
  });

  test("\"constructor\" can be me", async ({ page }) => {
    const { room, jumpTo } = await openSynced(page, START);
    await submitName(page, "constructor");
    await expect(page.getByText("2 WATCHING")).toBeVisible();
    await pick(page, "Australia");
    await jumpTo(at(16));
    await expectStandings(page, ["1 Rebel 10", "1 constructor 10", "3 Chalk 0", "3 Flip 0", "3 Zed 0"]);
    await expectPoints(page, 10);
    room.send(standings(at(16), ["1 constructor 20"], { picks: { constructor: AUS } }));
    await expectStandings(page, ["1 constructor 20", "2 Zed 0"]);
    await expectPicks(page, { constructor: "AUS", Zed: HIDDEN });
    await expectPoints(page, 20);
  });

  for (const [count, extra] of [[99, 2], [100, 0]] as const) {
    test(`${count} humans: ${extra ? "the missing ones are added" : "the table was cut, nothing is added"}`, async ({ page }) => {
      const { room } = await openSynced(page, at(12));
      const names = Array.from({ length: count }, (_, i) => `P${String(i + 1).padStart(3, "0")}`);
      room.send(standings(at(12), names.map((name) => `1 ${name} 0`), { picks: { P001: AUS } }));
      await expect(standingRows(page).filter({ hasText: "P001" })).toContainText("AUS");
      await expect(standingRows(page)).toHaveCount(count + extra); // Zed, and me
      await expectPoints(page, 0);
    });
  }

  test("stays while reconnecting, and is computed on the page once playing solo", async ({ page }) => {
    const { room } = await openSynced(page, at(18));
    await joinAsLee(page);
    room.send(standings(at(18), ROWS, KNOWN));
    await expectStandings(page, ROWS);
    room.door = "refused";
    await room.cutConnection();
    await expect(status(page)).toHaveText(RECONNECTING);
    await expectStandings(page, ROWS);
    for (const delay of [2000, 4000, 8000, 15000]) await expectRetryAfter(page, "socket", delay);
    await expect(status(page)).toHaveText("Shared play is unavailable. You're playing solo against the CPUs.");
    await expectStandings(page, ["1 Rebel 10", "2 Chalk 0", "2 Flip 0", "2 Lee 0"]);
  });

  test("a visitor without a connection only sees themselves and the bots", async ({ page }) => {
    const { room } = await openSynced(page, at(18));
    room.send(standings(at(18), ROWS, KNOWN));
    await expectStandings(page, ["1 Zed 20", "2 Chalk 10", "3 Flip 0", "3 Lee 0", "3 Rebel 0", "3 You 0"]);
    room.door = "refused";
    await room.cutConnection();
    await expectStandings(page, ["1 Rebel 10", "2 Chalk 0", "2 Flip 0", "2 You 0"]);
  });
});

test("players count themselves before the roster comes", async ({ page }) => {
  const { room } = await openSynced(page, START);
  room.sendsRosterOnOpen = false;
  await page.reload();
  await expect(page.getByText("JOIN THE GAME")).toBeVisible();
  room.joinAnswer = { type: "joined", name: "Lee", cycleIndex: 1, seq: 5, picks: {} };
  await submitName(page, "Lee");
  await expect(page.getByText("1 WATCHING")).toBeVisible();
  room.sendRoster(["Zed", "Lee"]);
  await expect(page.getByText("2 WATCHING")).toBeVisible();
  expect((await bannersSeen(page)).join()).not.toContain("0 WATCHING");
});

test("a local replay sends nothing and computes everything", async ({ page }) => {
  const replay = await openLocal(page);
  await replay.playTo(5);
  await pick(page, "Australia");
  await replay.playTo(16);
  await expectStandings(page, ["1 Rebel 10", "1 You 10", "3 Chalk 0", "3 Flip 0"]);
  await expectPoints(page, 10);
  await expect(scoresStatus(page)).toHaveText("");
});
