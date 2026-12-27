// The prediction panel in all its states: answers, last result, break, start, layout, keyboard and movement.
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  expectRejoining, checkConsoleAfterEachTest, expectJoined, expectPicks, expectRetryAfter, expectStandings, finalLabel, joinAsLee,
  lastResult, leaderboard, notice, openLocal, openPage, openSynced, option, panel, panelTitle, panelTop, pick, pickStatus, plays,
  recapLines, score, sharedLoop, standings, submitName, untilArmed, type Room,
} from "./app";
import { LEE, PANEL_STATES, TEXTS } from "./panelStates";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const Q1 = "pred_q1_leader", H1 = "pred_h1_topscorer", BRONZE = "pred_bronze";
const PHONE = { width: 390, height: 844 };

// ---------- Reading the panel ----------

/**
 * How each answer looks: "full" in the colour of its team or "empty", its border, and what is before its name, the mark
 * of the team or the one of my choice. Anything else is written as it is.
 */
const looksOf = (page: Page) => panel(page).evaluate((zone) => {
  const probe = zone.appendChild(document.createElement("i"));
  const colorOf = (value: string) => { probe.style.color = value; return getComputedStyle(probe).color; };
  const [fra, aus, onFra, onAus, empty, white, edge] =
    ["--fra", "--aus", "--on-fra", "--on-aus", "--panel", "--on-panel", "--ink-edge"].map((name) => colorOf(`var(${name})`));
  const australians = ["Australia", "Ingles", "Mills"];
  const looks = [...zone.querySelectorAll("button")].map((button) => {
    const { backgroundColor, color, borderTopColor, borderTopStyle } = getComputedStyle(button), name = button.innerText.trim();
    const [team, onTeam] = australians.includes(name) ? [aus, onAus] : [fra, onFra];
    const fill = backgroundColor === team && color === onTeam ? "full" : backgroundColor === empty && color === white ? "empty" : `${backgroundColor} ${color}`;
    const border = borderTopColor === "rgba(0, 0, 0, 0)" ? "none" : borderTopColor === white ? borderTopStyle : borderTopColor === edge ? "edge" : borderTopColor;
    const marks = [...button.querySelectorAll("svg, [aria-hidden]")].map((e) => e.getAttribute("data-mark") ?? "team");
    return [name, `${fill} ${border} ${marks.join("+")}`];
  });
  probe.remove();
  return Object.fromEntries(looks);
});

const FREE = "full none team", EMPTY = "empty edge team";
/** The colours change progressively: they are read until they are the expected ones. */
const expectLooks = (page: Page, looks: Record<string, string>) => expect.poll(() => looksOf(page)).toEqual(looks);

const boxOf = async (zone: Locator) => (await zone.boundingBox())!;

/** Whether a dashed border was seen at any render since the call. */
async function watchDashes(page: Page) {
  await page.evaluate(() => {
    const seen = { dashed: false };
    Object.assign(window, { seen });
    const zone = document.querySelector("section[aria-label=Prediction]")!;
    new MutationObserver(() => {
      seen.dashed ||= [...zone.querySelectorAll("button")].some((button) => getComputedStyle(button).borderTopStyle === "dashed");
    }).observe(zone, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  return () => page.evaluate(() => (window as unknown as { seen: { dashed: boolean } }).seen.dashed);
}

async function openAsLee(page: Page, sequence: number, options: Parameters<typeof openSynced>[2] = {}) {
  const app = await openSynced(page, at(sequence), options);
  await joinAsLee(page);
  return app;
}

/** Lee comes back: the server knows their spot, but has not given it yet. */
async function openRejoining(page: Page, sequence: number) {
  const room = await openPage(page, at(sequence), { storage: LEE, door: "stuck" });
  await expect(sharedLoop(page, 1)).toBeVisible();
  await expectRejoining(page);
  return room;
}

async function giveBack(page: Page, room: Room, picks: Record<string, string>) {
  room.savedPicks = picks;
  room.unblock("open");
  await expectJoined(page);
}

// ---------- Answers ----------

for (const { title, open, lock, result, mine, others, winner, options } of [
  { title: "two answers", open: 5, lock: 12, result: 16, mine: "Australia", others: ["France"], winner: "Australia", options: {} },
  { title: "three answers", open: 18, lock: 25, result: 31, mine: "Mills", others: ["Ingles", "Fournier"], winner: "Ingles", options: { halfTimeMs: 0 } },
]) {
  test.describe(title, () => {
    const all = [mine, ...others];
    /** The looks when `name` has its own, and every other answer is empty. */
    const only = (name: string | null, look = "") => Object.fromEntries(all.map((other) => [other, other === name ? look : EMPTY]));

    test("no pick: all full while open, all empty once closed, then the right one full", async ({ page }) => {
      const { jumpTo } = await openAsLee(page, open, options);
      await expectLooks(page, Object.fromEntries(all.map((name) => [name, FREE])));
      await expect(pickStatus(page)).toHaveText("All picks stay hidden until they close.");
      await jumpTo(at(lock));
      await expectLooks(page, only(null));
      await expect(pickStatus(page)).toHaveText(TEXTS.lockedNone);
      await jumpTo(at(result));
      await expectLooks(page, only(winner, FREE));
      await expect(pickStatus(page)).toHaveText(`${winner}. No pick from you this time.`);
    });

    test("a saved pick: mine alone is full, with a check, until the result", async ({ page }) => {
      const { jumpTo } = await openAsLee(page, open, options);
      await pick(page, mine);
      await expectLooks(page, only(mine, "full solid check"));
      await expect(pickStatus(page)).toHaveText(TEXTS.saved);
      await jumpTo(at(lock));
      await expectLooks(page, only(mine, "full solid check"));
      await expect(pickStatus(page)).toHaveText(`Your pick: ${mine}. Waiting for the result.`);
      await jumpTo(at(result));
      if (mine === winner) await expectLooks(page, only(mine, "full solid check"));
      else await expectLooks(page, { ...only(winner, FREE), [mine]: "empty solid cross" });
      await expect(pickStatus(page)).toHaveText(mine === winner ? `${mine}. You got it: +10 pts.` : `${winner}. You picked ${mine}.`);
    });

    test("the other outcome: a wrong pick has a cross, a right one a check", async ({ page }) => {
      const other = mine === winner ? others[0] : winner;
      const { jumpTo } = await openSynced(page, at(open), options);
      await pick(page, other);
      await expectLooks(page, only(other, "full solid check")); // a visitor
      await expect(pickStatus(page)).toHaveText("Playing solo. Join to get on the shared board.");
      await jumpTo(at(result));
      if (other === winner) await expectLooks(page, only(winner, "full solid check"));
      else await expectLooks(page, { ...only(winner, FREE), [other]: "empty solid cross" });
    });

    test("a pick on its way: no check, and a dashed border only after 400 ms", async ({ page }) => {
      const { room, run } = await openAsLee(page, open);
      room.pickAnswer = "silent";
      const hasDashed = await watchDashes(page);
      await pick(page, mine, null);
      await expectLooks(page, only(mine, "full solid team"));
      await run(399);
      await expectLooks(page, only(mine, "full solid team"));
      expect(await hasDashed()).toBe(false);
      await run(1);
      await expect(pickStatus(page)).toHaveText(TEXTS.sending);
      await expectLooks(page, only(mine, "full dashed team"));
      expect(await hasDashed()).toBe(true);
      room.accept();
      await expect(pickStatus(page)).toHaveText(TEXTS.saved);
      await expectLooks(page, only(mine, "full solid check"));
    });

    test("a quick answer never shows a dashed border, a change included", async ({ page }) => {
      await openAsLee(page, open);
      const hasDashed = await watchDashes(page);
      for (const name of all) {
        await pick(page, name);
        await expectLooks(page, only(name, "full solid check"));
      }
      expect(await hasDashed()).toBe(false);
    });

    test("not saved: a dashed border, no check, and the error symbol", async ({ page }) => {
      const { room } = await openAsLee(page, open);
      await room.cutConnection();
      await expect(notice(page)).toHaveText("Connection lost. Reconnecting…");
      await pick(page, mine, null);
      await expectLooks(page, only(mine, "full dashed team"));
      await expectErrorText(page, TEXTS.unsaved);
    });

    test("a refusal shows what the server has kept", async ({ page }) => {
      const { room } = await openAsLee(page, open);
      const kept = option(page, others[0]);
      await pick(page, others[0]);
      const id = title === "two answers" ? "team_fra" : "player_ingles";
      room.pickAnswer = "silent";
      for (const [reason, choice, text] of [
        ["rate_limited", id, TEXTS.limit], ["locked", id, TEXTS.lateKept], ["not_open", null, TEXTS.failed], ["locked", null, TEXTS.late],
      ] as const) {
        const sent = room.picks.length;
        await pick(page, mine, null);
        await expect.poll(() => room.picks.length).toBe(sent + 1);
        room.refuse(reason, choice);
        await expectErrorText(page, text);
        if (choice) await expectLooks(page, only(others[0], "full solid check"));
        else await expectLooks(page, Object.fromEntries(all.map((name) => [name, FREE])));
        await expect(kept).toHaveAttribute("aria-pressed", String(choice !== null));
      }
    });
  });
}

/** The text of an error: its colour, and a symbol that a screen reader does not read. */
async function expectErrorText(page: Page, text: string) {
  await expect(pickStatus(page)).toHaveText(text);
  await expect(pickStatus(page).locator("svg[data-mark=error][aria-hidden=true]")).toBeVisible();
  expect(await pickStatus(page).evaluate((e) => {
    const probe = e.appendChild(document.createElement("i"));
    probe.style.color = "var(--error-on-panel)";
    const isError = getComputedStyle(probe).color === getComputedStyle(e).color;
    probe.remove();
    return isError;
  })).toBe(true);
}

test("the other texts have no error symbol", async ({ page }) => {
  const { jumpTo } = await openAsLee(page, 5);
  await pick(page, "France");
  for (const sequence of [5, 12, 16]) {
    if (sequence > 5) await jumpTo(at(sequence));
    await expect(pickStatus(page)).toContainText(sequence === 5 ? "Pick saved" : sequence === 12 ? "Your pick" : "You picked");
    await expect(pickStatus(page).locator("svg")).toHaveCount(0);
  }
});

test("a screen reader hears what the countdown is about, while picks are open only", async ({ page }) => {
  const { jumpTo } = await openSynced(page, at(5));
  await expect(panelTop(page)).toHaveText("Prediction 1 of 3Picks close in 0:09");
  await expect(panel(page).getByText("Picks close in")).toHaveCSS("width", "1px");
  await expect(panel(page).getByText("0:09", { exact: true })).toBeVisible();
  await jumpTo(at(12));
  await expect(panelTop(page)).toHaveText("Prediction 1 of 3Locked");
  await jumpTo(at(16));
  await expect(panelTop(page)).toHaveText("Prediction 1 of 3Result");
});

// ---------- Picks that are not known ----------

test.describe("while the server has not given my picks back", () => {
  test("closed: nothing is said, then the truth", async ({ page }) => {
    const room = await openRejoining(page, 12);
    await expectLooks(page, { France: EMPTY, Australia: EMPTY });
    await expect(panelTop(page)).toContainText("Locked");
    await expect(pickStatus(page)).toHaveText("");
    await giveBack(page, room, { [Q1]: "team_aus" });
    await expect(pickStatus(page)).toHaveText("Your pick: Australia. Waiting for the result.");
    await expectLooks(page, { France: EMPTY, Australia: "full solid check" });
  });

  test("closed, and there was no pick", async ({ page }) => {
    const room = await openRejoining(page, 12);
    await expect(pickStatus(page)).toHaveText("");
    await giveBack(page, room, {});
    await expect(pickStatus(page)).toHaveText(TEXTS.lockedNone);
  });

  test("resolved: the right answer alone, then mine", async ({ page }) => {
    const room = await openRejoining(page, 16);
    await expectLooks(page, { France: EMPTY, Australia: FREE });
    await expect(pickStatus(page)).toHaveText("");
    await giveBack(page, room, { [Q1]: "team_fra" });
    await expect(pickStatus(page)).toHaveText("Australia. You picked France.");
    await expectLooks(page, { France: "empty solid cross", Australia: FREE });
  });

  test("the last result is not recalled, then it is", async ({ page }) => {
    const room = await openRejoining(page, 18);
    await expect(panelTitle(page)).toHaveText("Top scorer at half time?");
    await expect(lastResult(page)).toHaveCount(0);
    await giveBack(page, room, { [Q1]: "team_aus" });
    await expect(lastResult(page)).toHaveText("Q1 leader: Australia. You got it, +10 pts.");
  });

  test("a pick already on screen is known", async ({ page }) => {
    const { room, jumpTo } = await openAsLee(page, 5);
    await pick(page, "Australia");
    await expect(pickStatus(page)).toHaveText(TEXTS.saved);
    room.joinAnswer = "silent";
    await room.cutConnection();
    await expectRetryAfter(page, "socket", 2000);
    await expectRejoining(page);
    await jumpTo(at(12));
    await expect(pickStatus(page)).toHaveText("Your pick: Australia. Waiting for the result.");
  });
});

// ---------- Last result ----------

test.describe("last result", () => {
  test("during the first five sequences of the second and third predictions", async ({ page }) => {
    const { jumpTo } = await openSynced(page, at(5), { halfTimeMs: 0 });
    await pick(page, "Australia");
    const expectRecall = async (from: number, text: string, mark: string) => {
      await jumpTo(at(from - 1));
      await expect(panelTop(page)).toContainText("Result");
      await expect(lastResult(page)).toHaveCount(0);
      for (let sequence = from; sequence < from + 5; sequence++) {
        await jumpTo(at(sequence));
        await expect(line(page)).toHaveAttribute("data-now", String(sequence));
        await expect(lastResult(page)).toHaveText(text);
        await expect(lastResult(page).locator(`svg[data-mark=${mark}][aria-hidden=true]`)).toBeVisible();
      }
      await jumpTo(at(from + 5));
      await expect(line(page)).toHaveAttribute("data-now", String(from + 5));
      await expect(lastResult(page)).toHaveCount(0);
      await expect(panelTop(page)).toContainText("Picks close in");
    };
    await expectRecall(17, "Q1 leader: Australia. You got it, +10 pts.", "correct");
    await pick(page, "Mills");
    await expectRecall(32, "Top scorer: Ingles. You picked Mills.", "missed");
  });

  test("without a pick, and above the rest of the panel", async ({ page }) => {
    await openSynced(page, at(32), { halfTimeMs: 0 });
    await expect(lastResult(page)).toHaveText("Top scorer: Ingles. No pick from you.");
    await expect(lastResult(page).locator("[data-mark=none]")).toBeVisible();
    expect((await boxOf(lastResult(page))).y).toBeLessThan((await boxOf(panelTop(page))).y);
  });
});

const line = (page: Page) => page.locator("[data-now]");

// ---------- Break ----------

/** The width of the bar, as a share of the panel. */
const barShare = (page: Page) => panel(page).locator("[data-bar]").evaluate((bar) => parseFloat((bar as HTMLElement).style.width) / 100);

async function expectCountdown(page: Page, time: string, seconds: number) {
  await expect(panelTop(page)).toHaveText(`Next tip-off in${time}`);
  expect(await barShare(page)).toBeCloseTo(seconds / 15, 4);
}

test.describe("countdown of the break", () => {
  test("on the shared clock", async ({ page }) => {
    const { jumpToBreak, jumpTo } = await openSynced(page, at(70), { clockError: 3_600_000 });
    await jumpTo(at(73));
    await expect(panelTitle(page)).toHaveText("Who wins the bronze medal?");
    for (const [ms, time, seconds] of [[0, "0:15", 15], [7_000, "0:08", 8], [14_999, "0:01", 1]] as const) {
      await jumpToBreak(1, ms);
      await expectCountdown(page, time, seconds);
      await expect(panel(page).getByRole("button")).toHaveCount(0);
      await expect(recapLines(page)).toHaveCount(3);
    }
    await jumpTo(at(1, 2));
    await expect(panelTitle(page)).toHaveText("Tip-off! First prediction opens in a moment.");
  });

  test("for a tab that opens in the middle of it", async ({ page }) => {
    const { run } = await openSynced(page, at(78)); // 6.75 seconds after its start
    await expect(finalLabel(page)).toBeVisible();
    await expectCountdown(page, "0:09", 9);
    await run(1_000);
    await expectCountdown(page, "0:08", 8);
  });

  test("in the local replay, with its own break", async ({ page }) => {
    const replay = await openLocal(page);
    await replay.playTo(73);
    await replay.playToBreak();
    await expectCountdown(page, "0:15", 15);
    await replay.runInBreak(7_000);
    await expectCountdown(page, "0:08", 8);
    await replay.runInBreak(7_800);
    await expectCountdown(page, "0:01", 1);
    await replay.playToNextLoop();
    await expect(panelTitle(page)).toHaveText("Tip-off! First prediction opens in a moment.");
  });
});

const ANSWERS = ["Q1 leader: Australia", "Top scorer: Ingles", "Bronze medal: France"];
const BRANDS = ["", "Cuppledown CoffeeFictional brandCampaign results", ""]; // under the prediction that the sponsor presents

/** The three lines: the mark, its name for a screen reader, the text and the points. */
const expectRecap = (page: Page, marks: ("correct" | "missed" | "none" | "unknown")[]) =>
  expect.poll(() => recapLines(page).evaluateAll((lines) => lines.map((li) => {
    const mark = li.querySelector("svg")!;
    return [mark.getAttribute("data-mark"), mark.getAttribute("role"), mark.getAttribute("aria-label"), li.textContent];
  }))).toEqual(marks.map((mark, i) => [
    mark, mark === "unknown" ? null : "img", { correct: "Correct", missed: "Missed", none: "No pick", unknown: null }[mark],
    `${ANSWERS[i]}${mark === "correct" ? "+10" : ""}${BRANDS[i]}`,
  ]));

test.describe("recap", () => {
  const PICKED = { [Q1]: "team_aus", [H1]: "player_mills", [BRONZE]: "team_fra" };

  /** Lee has three picks, and the break starts. The server says nothing about the scores for now. */
  async function openLeeBreak(page: Page) {
    const app = await openSynced(page, at(70));
    app.room.savedPicks = PICKED;
    await joinAsLee(page);
    await expect(pickStatus(page)).toHaveText("Your pick: France. Waiting for the result.");
    app.room.syncAnswer = "silent";
    app.room.send(standings(at(70), ["1 Lee 10", "1 Rebel 10", "3 Chalk 0", "3 Flip 0", "3 Zed 0"], { picks: { Lee: PICKED } }));
    await app.room.handled();
    await app.jumpToBreak(1, 0);
    await expectRecap(page, ["correct", "missed", "correct"]);
    return app;
  }

  for (const [title, rows, text] of [
    ["alone at my rank", ["1 Zed 30", "2 Lee 20", "3 Rebel 10", "4 Chalk 0", "4 Flip 0"], "Full time. You finished 2nd."],
    ["with a player", ["1 Lee 20", "1 Zed 20", "3 Rebel 10", "4 Chalk 0", "4 Flip 0"], "Full time. You finished equal 1st."],
    ["with a CPU", ["1 Zed 30", "2 Lee 20", "2 Rebel 20", "4 Chalk 0", "4 Flip 0"], "Full time. You finished equal 2nd."],
  ] as const) {
    test(`the rank comes with the standings that count the last result: ${title}`, async ({ page }) => {
      const { room } = await openLeeBreak(page);
      await expect(panelTitle(page)).toHaveText(TEXTS.noPick);
      room.send(standings(at(71), [...rows], { picks: { Lee: PICKED } }));
      await expectStandings(page, [...rows]);
      await expect(panelTitle(page)).toHaveText(TEXTS.noPick); // the last result is missing
      room.send(standings(at(72), [...rows], { picks: { Lee: PICKED } }));
      await expect(panelTitle(page)).toHaveText(text);
    });
  }

  test("no rank while the points may be out of date", async ({ page }) => {
    const { room, run } = await openLeeBreak(page);
    await run(12_400);
    await expect(page.getByText("Points may be out of date.")).toBeVisible();
    await expect(panelTitle(page)).toHaveText(TEXTS.noPick);
    room.send(standings(at(73), ["1 Lee 20", "2 Rebel 10"], { picks: { Lee: PICKED } }));
    await expect(panelTitle(page)).toHaveText("Full time. You finished 1st.");
  });

  test("without a pick, the result of the match, whatever the rank", async ({ page }) => {
    const { jumpToBreak } = await openAsLee(page, 70);
    await jumpToBreak(1);
    await expectRecap(page, ["none", "none", "none"]);
    await expect(panelTitle(page)).toHaveText(TEXTS.noPick);
    await expect(pickStatus(page)).toHaveText("");
  });

  test("a visitor has their own rank, among the players of the server too", async ({ page }) => {
    const { room, jumpTo, jumpToBreak } = await openSynced(page, at(5));
    await pick(page, "Australia");
    room.sendPicked("Zed", BRONZE);
    room.syncAnswer = "silent";
    await jumpTo(at(18));
    await jumpToBreak(1);
    await expectRecap(page, ["correct", "none", "none"]);
    await expect(panelTitle(page)).toHaveText(TEXTS.noPick); // Zed has answered: their points are missing
    room.send(standings(at(73), ["1 Rebel 20", "2 Zed 10", "3 Chalk 0", "3 Flip 0"], { picks: { Zed: { [BRONZE]: "team_fra" } } }));
    await expectStandings(page, ["1 Rebel 20", "2 You 10", "2 Zed 10", "4 Chalk 0", "4 Flip 0"]);
    await expect(panelTitle(page)).toHaveText("Full time. You finished equal 2nd.");
  });

  test("the rank is known at once when the page computes the standings", async ({ page }) => {
    const { room, jumpToBreak } = await openSynced(page, at(5));
    await pick(page, "Australia");
    await room.handled();
    await jumpToBreak(1, 0);
    await expect(panelTitle(page)).toHaveText("Full time. You finished 2nd.");
    await expectStandings(page, ["1 Rebel 20", "2 You 10", "3 Chalk 0", "3 Flip 0", "3 Zed 0"]);
  });

  test("while my picks are not known: the answers alone, then mine", async ({ page }) => {
    const room = await openRejoining(page, 76);
    await expectRecap(page, ["unknown", "unknown", "unknown"]);
    await expect(panelTitle(page)).toHaveText(TEXTS.noPick);
    room.syncAnswer = standings(at(73), ["1 Lee 20", "2 Rebel 10"], { picks: { Lee: PICKED } });
    await giveBack(page, room, PICKED);
    await expectRecap(page, ["correct", "missed", "correct"]);
    await expect(panelTitle(page)).toHaveText("Full time. You finished 1st.");
  });
});

// ---------- Start ----------

for (const viewport of [PHONE, { width: 1440, height: 900 }]) {
  test.describe(`start of the match, ${viewport.width} px`, () => {
    test.use({ viewport });

    test("a message until the first prediction opens", async ({ page }) => {
      const { jumpTo } = await openSynced(page, at(1));
      for (const sequence of [1, 2]) {
        if (sequence > 1) await jumpTo(at(sequence));
        await expect(line(page)).toHaveAttribute("data-now", String(sequence));
        await expect(panel(page)).toHaveText(/^Prediction 1 of 3Tip-off! First prediction opens in a moment\.Three predictions, 10 points each\.$/);
        await expect(page.getByRole("heading", { level: 2 }))
          .toHaveText(["Tip-off! First prediction opens in a moment.", "Leaderboard", "Scoring plays"]);
        await expect(panelTitle(page)).toBeInViewport({ ratio: 1 });
      }
      await jumpTo(at(3));
      await expect(panelTitle(page)).toHaveText("Who leads at quarter time?");
      await expect(panel(page).getByText("Three predictions, 10 points each.")).toHaveCount(0);
      await expect(panelTitle(page)).toBeInViewport({ ratio: 1 });
    });

    test("the same in the local replay, at once", async ({ page }) => {
      await openLocal(page);
      await expect(panelTitle(page)).toHaveText("Tip-off! First prediction opens in a moment.");
      await expect(panelTitle(page)).toBeInViewport({ ratio: 1 });
    });
  });
}

test("the headings of the break: the panel, the leaderboard, then the plays", async ({ page }) => {
  const { jumpToBreak } = await openSynced(page, at(70));
  await jumpToBreak(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(["Rally"]);
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([TEXTS.noPick, "Leaderboard", "Scoring plays"]);
});

// ---------- Layout ----------

/** What goes past the edges of the screen or of the panel, and every text that is cut or that leaves its button. */
const flawsOf = (page: Page) => panel(page).evaluate((zone) => {
  const outer = zone.getBoundingClientRect(), flaws: string[] = [];
  if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  for (const e of zone.querySelectorAll<HTMLElement>("p, h2, li, button, span, b, svg")) {
    if (e.closest(".sr")) continue;
    const range = document.createRange();
    range.selectNodeContents(e);
    const name = `${e.tagName} "${e.textContent}"`, box = e.getBoundingClientRect(), text = range.getBoundingClientRect();
    if (box.left < outer.left - 1 || box.right > outer.right + 1 || box.bottom > outer.bottom + 1 || box.top < outer.top - 1) flaws.push(`${name} leaves the panel`);
    if (e instanceof SVGElement) continue;
    if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== "inline") flaws.push(`${name} is cut`);
    if (e.tagName === "BUTTON" && (text.left < box.left || text.right > box.right || text.top < box.top || text.bottom > box.bottom)) flaws.push(`${name} leaves its button`);
  }
  return flaws;
});

const SIZES = [[360, 844], [390, 844], [899, 844], [900, 844], [1200, 844], [1440, 900], [1440, 680]];

// The longest answer, next to the mark of my choice.
const LONGEST = ["pick-saved-three", "result-missed-three"];
const MORE_SIZES = [[393, 844], [412, 844], [430, 844], [1199, 844]];
const LEAST_ROOM = 4; // px. The width of the letters changes a little from one system to another

/** What is left for the name of an answer once its mark, the gap and the name have taken their place, in px. */
const roomOf = (page: Page, name: string) => option(page, name).evaluate((button) => {
  const { paddingLeft, paddingRight, columnGap } = getComputedStyle(button), [mark, label] = button.children;
  const text = document.createRange();
  text.selectNodeContents(label);
  return button.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - mark.getBoundingClientRect().width
    - parseFloat(columnGap) - text.getBoundingClientRect().width;
});

for (const [state, open] of Object.entries(PANEL_STATES)) {
  test(`layout at every size: ${state}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" }); // the positions are read at once
    await open(page);
    const isLongest = LONGEST.includes(state);
    for (const [width, height] of isLongest ? [...SIZES, ...MORE_SIZES] : SIZES) {
      await page.setViewportSize({ width, height });
      const size = `${width} x ${height}`;
      if (isLongest) {
        await expect(option(page, "Fournier").locator("[data-mark]")).toBeVisible();
        expect.soft(await roomOf(page, "Fournier"), size).toBeGreaterThanOrEqual(LEAST_ROOM);
      }
      expect(await flawsOf(page), size).toEqual([]);
      const { position, gap } = await panel(page).evaluate((zone) => {
        const status = [...zone.querySelectorAll("p")].filter((p) => p.textContent).at(-1);
        const content = zone.lastElementChild!;
        return {
          position: getComputedStyle(zone).position,
          gap: status && content.contains(status) ? content.getBoundingClientRect().bottom - status.getBoundingClientRect().bottom : 0,
        };
      });
      if (width < 900) {
        expect(position, size).toBe("fixed");
        await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
        const zone = await boxOf(panel(page));
        expect(zone.y + zone.height, size).toBe(height);
        const last = (await plays(page).getByRole("listitem").count()) ? plays(page).getByRole("listitem").last() : plays(page).getByText("Waiting for");
        const { y, height: rowHeight } = await boxOf(last);
        expect(y + rowHeight, size).toBeLessThanOrEqual(zone.y);
        await page.evaluate(() => scrollTo(0, 0));
      } else {
        const content = await boxOf(panel(page).locator(":scope > div").last());
        if (width >= 1200) {
          expect(content.height, size).toBeGreaterThanOrEqual(height <= 840 ? 236 : 286);
          if (!state.includes("break") && !state.startsWith("unknown")) expect(gap, size).toBeLessThanOrEqual(1);
        } else expect((await boxOf(panel(page))).width, size).toBe(width);
      }
    }
  });
}

test("no minimum height between 900 and 1199 px", async ({ page }) => {
  await page.setViewportSize({ width: 1199, height: 900 });
  await openSynced(page, at(1));
  expect((await boxOf(panel(page))).height).toBeLessThan(200);
  await page.setViewportSize({ width: 1200, height: 900 });
  expect((await boxOf(panel(page))).height).toBeGreaterThanOrEqual(286);
});

for (const height of [900, 680]) {
  test(`the content stays in view along a long leaderboard, 1440 x ${height} px`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height });
    const { room } = await openSynced(page, at(5));
    room.sendRoster(Array.from({ length: 60 }, (_, i) => `P${i}`));
    await expect(leaderboard(page).getByRole("listitem")).toHaveCount(64);
    await page.evaluate(() => scrollTo(0, 1200));
    await expect(score(page)).not.toBeInViewport();
    for (const part of [panelTop(page), panelTitle(page), option(page, "France"), pickStatus(page)]) await expect(part).toBeInViewport({ ratio: 1 });
  });
}

// ---------- Keyboard and movement ----------

test("keyboard: picking and changing keep the focus on the answer", async ({ page }) => {
  const { room, run } = await openAsLee(page, 18);
  await option(page, "Fournier").focus();
  await page.keyboard.press("Enter");
  await expect(pickStatus(page)).toHaveText(TEXTS.saved);
  await expect(option(page, "Fournier")).toBeFocused();
  await expectPicks(page, { Lee: "Fournier", Zed: "", Chalk: "", Flip: "", Rebel: "" });

  room.pickAnswer = "silent";
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(option(page, "Mills")).toHaveAttribute("aria-pressed", "true");
  await expect(option(page, "Mills")).toBeFocused();
  await run(400);
  await expect(pickStatus(page)).toHaveText(TEXTS.sending);
  await expect(option(page, "Mills")).toBeFocused();
  room.refuse("rate_limited", "player_fournier");
  await expect(pickStatus(page)).toHaveText(TEXTS.limit);
  await expect(option(page, "Mills")).toBeFocused();
  await expect(option(page, "Fournier")).toHaveAttribute("aria-pressed", "true");
});

test.describe("movement", () => {
  /** Records the transitions and animations that start in the panel. */
  async function watchMovements(page: Page) {
    await page.evaluate(() => {
      const moved: string[] = [];
      Object.assign(window, { moved });
      const zone = document.querySelector("section[aria-label=Prediction]")!;
      for (const type of ["transitionrun", "animationstart"] as const) {
        zone.addEventListener(type, (e) => moved.push(e instanceof TransitionEvent ? e.propertyName : "animation"));
      }
    });
    return () => page.evaluate(async () => {
      await new Promise((resolve) => { const channel = new MessageChannel(); channel.port1.onmessage = resolve; channel.port2.postMessage(0); });
      await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
      return [...new Set((window as unknown as { moved: string[] }).moved)].sort();
    });
  }

  /** A pick, the lock, the result, the next prediction and the break. */
  async function playThrough(page: Page) {
    const { jumpTo, jumpToBreak } = await openSynced(page, at(9));
    const movedSoFar = await watchMovements(page);
    await pick(page, "France");
    for (const sequence of [10, 11, 16, 17, 18]) {
      await jumpTo(at(sequence));
      await expect(line(page)).toHaveAttribute("data-now", String(sequence));
    }
    await jumpToBreak(1, 0);
    await jumpToBreak(1, 2_000);
    await expect(panelTop(page)).toHaveText("Next tip-off in0:13");
    return movedSoFar;
  }

  test("only the colours of the answers and the bar", async ({ page }) => {
    const movedSoFar = await playThrough(page);
    expect(await movedSoFar()).toEqual(["background-color", "color", "width"]);
  });

  test("the colours take the short time", async ({ page }) => {
    await openSynced(page, at(5));
    await expect(option(page, "France")).toHaveCSS("transition-property", "background-color, color");
    await expect(option(page, "France")).toHaveCSS("transition-duration", "0.18s, 0.18s");
  });

  test("none with reduced motion, the bar included", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const movedSoFar = await playThrough(page);
    expect(await movedSoFar()).toEqual([]);
    expect(await panel(page).evaluate((zone) => zone.getAnimations({ subtree: true }).length)).toBe(0);
  });

  test("none on a phone with reduced motion, when the panel comes in", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await page.emulateMedia({ reducedMotion: "reduce" });
    const replay = await openLocal(page);
    const movedSoFar = await watchMovements(page);
    await replay.playTo(3);
    await expect(panelTitle(page)).toHaveText("Who leads at quarter time?");
    expect(await movedSoFar()).toEqual([]);
  });
});

test("a long name of a player does not change the panel of the break", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 844 });
  const { room, jumpToBreak } = await openSynced(page, at(40));
  const name = "W".repeat(20);
  await submitName(page, name);
  await expectJoined(page);
  await pick(page, "France");
  await expect(pickStatus(page)).toHaveText(TEXTS.saved);
  const others = Array.from({ length: 99 }, (_, i) => `1 P${i} 40`);
  room.syncAnswer = standings(at(73), [...others, `100 ${name} 10`], { picks: { [name]: { [BRONZE]: "team_fra" } } });
  await untilArmed(page, 400, () => jumpToBreak(1, 0));
  await page.clock.runFor(400);
  await expect(panelTitle(page)).toHaveText("Full time. You finished 100th.");
  expect(await flawsOf(page)).toEqual([]);
});
