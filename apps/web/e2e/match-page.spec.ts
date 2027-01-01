// The page of a football match: what the server of the site sends, what the browser reads, and everything a match that is over shows.
import { FOOTBALL_QUESTIONS, answersOf, scriptMatch, type FootballState } from "@rally/engine";
import { expect, test, type Page } from "@playwright/test";
import {
  answerHost, checkConsoleAfterEachTest, expectFontsLoaded, openMatchPage, receivedByHost, requestedHosts, setTabHidden, violationsOf, type LiveReply,
} from "./app";
import { WIDTHS, expectNextRead, expectNoFlaw, run } from "./footballChecks";
import { blocks, chip, textOf } from "./footballStates";
import {
  ANSWERS, LABELS, LONG_BOARD, MATCH_STATES, SCRIPT, finalAnswer, many, matchAnswer, newSlug, openAnswer, openMatch, playScript, row, stateOf, withSlug,
  type MatchState,
} from "./matchStates";

checkConsoleAfterEachTest();

const main = (page: Page) => page.locator("main");
const h1 = (page: Page) => page.getByRole("heading", { level: 1 });
const quarter = (page: Page, n: number) => textOf(page, `[data-quarter="${n}"]`);
const tally = (page: Page, n: number) => textOf(page, `[data-quarter="${n}"] [data-tally]`);
const block = (page: Page, name: "result" | "board" | "plays" | "grid") => page.locator(`[data-block=${name}]`);
const playRows = (page: Page) => block(page, "plays").getByRole("listitem");
const showAll = (page: Page) => page.getByRole("button", { name: /^Show all/ });
const path = (page: Page) => page.locator("[data-line] path");
const openState = (page: Page, state: FootballState, changes = {}, match = {}) => openAnswer(page, { host: finalAnswer(state, changes, match) });

const SITE = "https://rally.lucas-attali.me";
const NAMES = "North Melbourne v Western Bulldogs";

// ---------- The server of the site ----------

test.describe("the HTML of the server", () => {
  test.use({ javaScriptEnabled: false });

  test("a finished match: its score, its answers, its title and its tags, without an image. It is read once", async ({ page }) => {
    const slug = newSlug();
    await answerHost(slug, withSlug(ANSWERS.final, slug));
    expect((await page.goto(`/australian-football/${slug}`))!.status()).toBe(200);
    const { home, away } = SCRIPT.state.totals;
    await expect(page.locator("[data-side=home]")).toContainText(String(6 * home.goal + home.behind));
    await expect(page.locator("[data-side=away]")).toContainText(String(6 * away.goal + away.behind));
    await expect(page.locator("[data-question]")).toHaveCount(21);
    await expect(h1(page)).toHaveText(NAMES);
    const title = `Rally: ${NAMES}, Round 1`;
    const description = `${NAMES} on Rally: the score, the lead over time and the predictions, quarter by quarter.`;
    expect(await page.locator("head > title").allTextContents()).toEqual([title]);
    const tags = await page.locator("head > meta").evaluateAll((all) => all.map((tag) => [tag.getAttribute("property") ?? tag.getAttribute("name"), (tag as HTMLMetaElement).content])
      .filter(([name]) => /^(description|og:|twitter:)/.test(name ?? "")));
    expect(Object.fromEntries(tags)).toEqual({
      description, "og:title": title, "og:description": description, "og:url": `${SITE}/australian-football/${slug}`, "og:site_name": "Rally", "og:type": "website",
      "og:locale": "en_AU", "twitter:card": "summary", "twitter:title": title, "twitter:description": description,
    });
    await expect(page.locator("img")).toHaveCount(0);
    expect(await receivedByHost(slug)).toEqual([`GET /?view=match&slug=${slug}`]);
  });

  for (const state of ["scheduled", "open"] as const) {
    test(`${state}: no time of the visitor, which the server does not know`, async ({ page }) => {
      const slug = newSlug();
      await answerHost(slug, withSlug(ANSWERS[state], slug));
      await page.goto(`/australian-football/${slug}`);
      await expect(page.locator("[data-fixture]")).toContainText("North Melbourne");
      expect(await textOf(page, "[data-over]")).toBe(state === "open" ? "Starts in 25 min" : "");
      expect(await main(page).innerText()).not.toMatch(/\d (am|pm)|at the ground/);
    });
  }

  test("a match that cannot be read: the page all the same, with the title of the page of football", async ({ page }) => {
    const slug = newSlug();
    await answerHost(slug, "status-500");
    expect((await page.goto(`/australian-football/${slug}`))!.status()).toBe(200);
    expect(await page.locator("head > title").allTextContents()).toEqual(["Rally: Australian football"]);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", `${SITE}/australian-football/${slug}`);
    await expect(main(page)).toContainText("Loading match times…");
  });
});

test("an unknown address is a 404", async ({ request }) => {
  const slug = newSlug();
  expect((await request.get(`/australian-football/${slug}`)).status()).toBe(404);
  expect(await receivedByHost(slug)).toHaveLength(1);
});
for (const [title, slug] of [["capital letters", "2027-A-v-B"], ["a dot", "a.b"], ["a space", "a%20b"], ["an accent", "%C3%A9"], ["too long", "a".repeat(201)]]) {
  test(`an address that cannot be one is a 404, without a read: ${title}`, async ({ request }) => {
    expect((await request.get(`/australian-football/${slug}`)).status()).toBe(404);
    expect(await receivedByHost(slug)).toEqual([]);
  });
}
test("an old address leads to the new one, for now", async ({ request }) => {
  const old = newSlug(), slug = newSlug();
  await answerHost(old, withSlug(ANSWERS.final, slug));
  const response = await request.get(`/australian-football/${old}`, { maxRedirects: 0 });
  expect([response.status(), response.headers().location]).toEqual([307, `/australian-football/${slug}`]);
});

for (const host of ["silent", "network", "status-500", { body: "{" }, { status: "final" }] as LiveReply[]) {
  test(`the server of the site cannot read (${JSON.stringify(host)}): the browser does`, async ({ page }) => {
    const startedAt = Date.now();
    const { server } = await openAnswer(page, { host, browser: ANSWERS.final });
    await expect(chip(page)).toHaveText("Full time");
    await expect(h1(page)).toHaveText(NAMES);
    await expect(page).toHaveTitle("Rally: Australian football");
    await run(page, 10 * 60_000);
    expect(server.homeReads).toBe(1);
    if (host === "silent") expect(Date.now() - startedAt).toBeGreaterThan(4_900);
  });
}

test("nobody can read: loading, unavailable, then the match once the source is back", async ({ page }) => {
  const { server, reply } = await openAnswer(page, { host: "status-500" });
  await expect(chip(page)).toHaveText("Unavailable");
  await expect(main(page)).toHaveText("Australian footballMatch times are unavailable right now");
  await expectNextRead(page, server, 15_000);
  reply(ANSWERS.final);
  await expectNextRead(page, server, 15_000);
  await expect(chip(page)).toHaveText("Full time");
});
test("loading: the message alone", async ({ page }) => {
  await MATCH_STATES["match-loading"](page);
  await expect(chip(page)).toHaveCount(0);
  await expect(main(page)).toHaveText("Australian footballLoading match times…");
});

// ---------- The reads of the browser ----------

for (const state of ["final", "abandoned", "abandoned-before"] as const) {
  test(`${state}: the browser never reads`, async ({ page }) => {
    const { server } = await openMatch(page, state);
    await run(page, 10 * 60_000);
    await setTabHidden(page, true);
    await setTabHidden(page, false);
    await run(page, 60_000);
    expect(server.homeReads).toBe(0);
    await expect(chip(page)).toHaveText(LABELS[state]);
    expect([...requestedHosts()]).toEqual(["localhost"]);
  });
}
for (const [state, ms] of Object.entries({ open: 15_000, live: 15_000, hold: 15_000, checking: 15_000, scheduled: 60_000, postponed: 60_000, skipped: 60_000 })) {
  test(`${state}: the browser reads after ${ms / 1000} seconds, then again`, async ({ page }) => {
    const { server } = await openMatch(page, state as MatchState);
    await expectNextRead(page, server, ms);
    await expectNextRead(page, server, ms);
    expect(server.mostAtOnce).toBe(1);
  });
}
test("a match being checked becomes final without loading the page again, and is not read any more", async ({ page }) => {
  const { server, reply } = await openMatch(page, "checking");
  await page.evaluate(() => { (window as unknown as { isSame: boolean }).isSame = true; });
  reply(ANSWERS.final);
  await expectNextRead(page, server, 15_000);
  await expect(block(page, "board")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { isSame?: boolean }).isSame)).toBe(true);
  await run(page, 10 * 60_000);
  expect(server.homeReads).toBe(1);
  await expect(block(page, "board")).toBeVisible();
});
test("an answer is shown for 2 minutes at most", async ({ page }) => {
  await openAnswer(page, { host: ANSWERS.live, browser: "status-500" });
  await run(page, 119_999);
  await expect(chip(page)).toHaveText("Live");
  await run(page, 1);
  await expect(chip(page)).toHaveText("Unavailable");
  await expect(main(page)).toHaveText("Australian footballMatch times are unavailable right now");
});
test("its age counts from when the page has reached the browser, not from when its code runs", async ({ page }) => {
  const { server } = await openAnswer(page, {
    host: ANSWERS.live, browser: "status-500",
    beforeOpening: () => page.addInitScript(() => {
      const arrival = performance.now() - 50_000;
      performance.getEntriesByType = () => [{ responseStart: arrival } as unknown as PerformanceEntry];
    }),
  });
  await expect.poll(() => server.homeReads).toBe(1); // late already
  await run(page, 69_000);
  await expect(chip(page)).toHaveText("Live");
  await run(page, 1_000);
  await expect(chip(page)).toHaveText("Unavailable");
});
test("a hidden tab reads nothing", async ({ page }) => {
  const { server } = await openAnswer(page, { host: ANSWERS.live, isHidden: true });
  await run(page, 60_000);
  expect(server.homeReads).toBe(0);
  await setTabHidden(page, false);
  await expect.poll(() => server.homeReads).toBe(1);
});

// ---------- A match that is not over ----------

const TEAMS = "North Melbourne Western Bulldogs", WHERE = "Round 1, Docklands", OPENS = `${WHERE} Picks open one hour before the match`;
const TIME = `${TEAMS} Sun 17 Jan, 11:00 am 9:00 pm at the ground`, SCORE = "North Melbourne 2.0 2 goals, 0 behinds 12 Western Bulldogs 0.1 0 goals, 1 behinds 1 Q3 16:10 16:10 played in Q3 Nth Melbourne by 11";
const UNFINISHED: [MatchState, string, string][] = [
  ["scheduled", TIME, OPENS], ["postponed", TIME, OPENS],
  ["skipped", TIME, `${WHERE} Not followed, it overlaps with Greater Western Sydney v Brisbane Lions`],
  ["unconfirmed", `${TEAMS} Time to be confirmed`, OPENS], ["withdrawn", `${TEAMS} Time to be confirmed`, WHERE],
  ["open", `${TEAMS} Starts in 25 min Fri 15 Jan, 9:25 am 7:25 pm at the ground`, `${WHERE} 12 playing`],
  ["hold-no-score", `${TEAMS} Waiting for the match to start.`, `${WHERE} 12 playing`],
];
test.describe("a visitor in Paris", () => {
  test.use({ timezoneId: "Europe/Paris" });
  for (const [state, top, under] of UNFINISHED) {
    test(`not over: ${state}`, async ({ page }) => {
      await openMatch(page, state);
      expect(await textOf(page, "main > :nth-child(2)")).toBe(top);
      expect(await textOf(page, "[data-under] > p")).toBe(under);
    });
  }
});
test("not over: a score, in play and on hold", async ({ page }) => {
  const played = stateOf([["home", "goal", 1, 120], ["home", "goal", 1, 200], ["away", "behind", 2, 300]], { phase: "playing", quarter: 3, clock: 970, lengths: [1_850, 1_910, null, null], isConfirmed: false });
  const { server, reply } = await openAnswer(page, { host: matchAnswer("live", played) });
  await expect(chip(page)).toHaveText("Live");
  expect(await textOf(page, "main > :nth-child(2)")).toBe(SCORE);
  expect(await textOf(page, "[data-under] > p")).toBe(`${WHERE} 12 playing`);
  reply(matchAnswer("hold", played));
  await expectNextRead(page, server, 15_000);
  await expect(chip(page)).toHaveText("On hold");
  expect(await textOf(page, "main > :nth-child(2)")).toBe(SCORE);
});
for (const state of ["live", "hold", "hold-no-score", "checking", "open", "scheduled", "postponed", "skipped", "unconfirmed", "withdrawn"] as const) {
  test(`not over, ${state}: one button to every match, and nothing else`, async ({ page }) => {
    await openMatch(page, state);
    await expect(main(page).getByRole("link")).toHaveText(["All matches"]);
    await expect(main(page).getByRole("link")).toHaveAttribute("href", "/australian-football");
    expect(await blocks(page)).toEqual([]);
    await expect(main(page).locator("> *")).toHaveCount(3); // with the title, for a screen reader
    if (state === "checking") await expect(page.locator("[data-over]").first()).toHaveText("Full time");
  });
}

// ---------- The header ----------

test("the header: the label, the link, then the match and its date from 1200 px", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 844 });
  await openMatch(page, "final");
  const header = page.getByRole("banner"), name = header.getByText(`${NAMES}, Fri 15 Jan 2027`);
  await expect(name).toBeVisible();
  await expect(header.getByRole("link")).toHaveText(["Rally", "All matches"]);
  await expect(header.getByRole("link").last()).toHaveAttribute("href", "/australian-football");
  await page.setViewportSize({ width: 1199, height: 844 });
  await expect(name).toBeHidden();
  expect(await page.getByRole("contentinfo").getByRole("link").evaluateAll((all) => all.map((e) => e.getAttribute("href"))))
    .toEqual(["/", "/campaign", "https://lucas-attali.me/en", "https://lucas-attali.me/en/projets/rally/write-up"]);
});
for (const [state, shown] of [["unconfirmed", NAMES], ["withdrawn", NAMES], ["scheduled", `${NAMES}, Sun 17 Jan 2027`]] as const) {
  test(`the header has the date of a match only when it is sure: ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 1200, height: 844 });
    await openMatch(page, state);
    const name = page.getByRole("banner").getByText(NAMES);
    await expect(name).toBeVisible();
    await expect(name).toHaveText(shown);
  });
}
for (const state of ["abandoned", "scheduled", "widest"] as const) {
  test(`the header fits from 320 to 1440 px: ${state}`, async ({ page }) => {
    await openMatch(page, state);
    await expectFontsLoaded(page);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      const places = await page.locator("header > *").evaluateAll((all) => all.filter((e) => e.checkVisibility())
        .map((e) => ({ left: e.getBoundingClientRect().left, right: e.getBoundingClientRect().right, isCut: e.scrollWidth > e.clientWidth + 1 })));
      for (const [i, { left, right, isCut }] of places.entries()) {
        expect.soft(isCut, `${width} px`).toBe(false);
        expect.soft(right, `${width} px`).toBeLessThanOrEqual(width);
        if (i > 0) expect.soft(left - places[i - 1].right, `${width} px`).toBeGreaterThanOrEqual(6);
      }
    }
  });
}

// ---------- The result ----------

const HOME_BY_7 = stateOf([["home", "goal", 1, 300], ["home", "behind", 2, 300]]);
test("the result: a winner by its long name, and its links", async ({ page }) => {
  await openState(page, HOME_BY_7);
  expect(await textOf(page, "[data-block=result]")).toBe("Fri 15 Jan 2027, Round 1, Docklands North Melbourne win by 7 12 people played this match. Picks made: 1,204 · Correct: 517 All matches");
  await expect(block(page, "result").getByRole("link")).toHaveAttribute("href", "/australian-football");
  await expect(page.getByRole("region", { name: "Lead over time" }).locator(".sr")).toHaveText("North Melbourne win by 7");
  await expect(page.locator("[data-over]").first()).toHaveText("Full time");
});
test("the result: a draw", async ({ page }) => {
  await openMatch(page, "final-draw");
  await expect(block(page, "result").getByRole("heading")).toHaveText("It's a draw");
  await expect(page.getByRole("region", { name: "Lead over time" }).locator(".sr")).toHaveText("It's a draw");
});
test("the result: an abandoned match, with the last moment received and no winner", async ({ page }) => {
  await openMatch(page, "abandoned");
  expect(await textOf(page, "[data-block=result]"))
    .toBe("Fri 15 Jan 2027, Round 1, Docklands Abandoned This match was abandoned. Finished predictions still count. 12 people played this match. Picks made: 88 · Correct: 31 All matches");
  await expect(page.locator("[data-over]").first()).toContainText("16:10");
  await expect(page.getByRole("region", { name: "Lead over time" }).locator(".sr")).toHaveText("Nth Melbourne by 5");
  await expect(main(page)).not.toContainText(/win by|draw/);
  await expect(page.locator("[data-quarter]")).toHaveCount(3); // those that have started
  await expect(page.locator("[data-question=match] dd")).toHaveText("No result");
  expect(await tally(page, 3)).toBe("Nth Melbourne No result Bulldogs No result"); // points may be missing
});
test("abandoned level", async ({ page }) => {
  await openAnswer(page, { host: matchAnswer("abandoned", stateOf([], { phase: "break", quarter: 1, lengths: [1_800, null, null, null], isConfirmed: false })) });
  await expect(page.getByRole("region", { name: "Lead over time" }).locator(".sr")).toHaveText("Scores level");
  await expect(page.locator("[data-quarter]")).toHaveCount(1);
});
test("abandoned before its start: the teams and the result, nothing else", async ({ page }) => {
  await openMatch(page, "abandoned-before");
  expect(await textOf(page, "main")).toBe(`${NAMES} ${TEAMS} Abandoned Fri 15 Jan 2027, Round 1, Docklands Abandoned 1 person played this match. All matches`);
});
for (const [players, shown] of [[0, "Nobody played this match."], [1, "1 person played this match."], [12, "12 people played this match."], [1_234, "1,234 people played this match."]] as const) {
  for (const [title, result, picks] of [["no result kept", null, null], ["no pick", { players, picks: 0, correct: 0 }, null], ["picks", { players, picks: 1, correct: 0 }, "Picks made: 1 · Correct: 0"]] as const) {
    test(`${players} players, ${title}`, async ({ page }) => {
      await openState(page, HOME_BY_7, { players, result });
      await expect(block(page, "result").locator("p")).toHaveText(["Fri 15 Jan 2027, Round 1, Docklands", shown, ...(picks ? [picks] : [])]);
    });
  }
}

// ---------- The lead over time ----------

for (const [lead, scale] of [[0, null], [24, null], [25, 48], [49, 72], [-24, null], [-25, 48], [-49, 72]] as const) {
  test(`a lead of ${lead}: the scale, on the side where the line does not end`, async ({ page }) => {
    const side = lead < 0 ? "away" : "home", size = Math.abs(lead);
    await openState(page, stateOf([...many(side, "goal", Math.floor(size / 6)), ...many(side, "behind", size % 6, 2)]));
    await expect(page.locator("[data-line] svg")).toHaveAttribute("viewBox", `0 -${scale ?? 24} 100 ${2 * (scale ?? 24)}`);
    const label = page.locator("[data-scale]");
    await expect(label).toHaveCount(scale ? 1 : 0);
    if (!scale) return;
    await expect(label).toHaveText(`Scale: ${scale} pts`);
    const [box, line] = [(await label.boundingBox())!, (await page.locator("[data-line]").boundingBox())!];
    expect(box.y + box.height / 2 > line.y + line.height / 2).toBe(lead > 0);
  });
}
test("a level match that had a large lead: the scale is at the bottom", async ({ page }) => {
  await openState(page, stateOf([...many("home", "goal", 5), ...many("away", "goal", 5, 2)]));
  const [box, line] = [(await page.locator("[data-scale]").boundingBox())!, (await page.locator("[data-line]").boundingBox())!];
  expect(box.y).toBeGreaterThan(line.y + line.height / 2);
});
for (const [length, x] of [[1_200, 12.5], [2_400, 6.25]]) {
  test(`a quarter of ${length / 60} minutes takes a quarter of the width`, async ({ page }) => {
    await openState(page, stateOf([["home", "goal", 1, 600], ["away", "behind", 2, 0]], { lengths: [length, 1_800, 1_800, 1_800] }));
    await expect(path(page)).toHaveAttribute("d", `M0 0V0H${x}V-6H25V-5H100`);
  });
}
test("the drawing is not read, and nothing of it moves", async ({ page }) => {
  await openMatch(page, "final");
  await expect(page.locator("[data-line]")).toHaveAttribute("aria-hidden", "true");
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
});

// ---------- The leaderboard ----------

test("the leaderboard: every row in the order received, with equal ranks", async ({ page }) => {
  await openMatch(page, "widest");
  const rows = block(page, "board").getByRole("listitem");
  await expect(rows).toHaveCount(53);
  await expect(block(page, "board")).toContainText("Kept until the end of the season");
  const shown = (await rows.allInnerTexts()).map((words) => words.replaceAll(/\s+/g, " ").trim());
  expect(shown).toEqual(LONG_BOARD.map(({ rank, name, isBot, correct, total, points }) => `${rank} ${name}${isBot ? " CPU" : ""} ${correct} of ${total} ${correct} correct out of ${total} ${points}`));
});
test("the leaderboard is not sorted again", async ({ page }) => {
  await openState(page, HOME_BY_7, { standings: [row(2, "Zed", 10), row(1, "Lee", 50)] });
  await expect(block(page, "board").getByRole("listitem")).toContainText(["Zed", "Lee"]);
});
test("the leaderboard once the nicknames are deleted: a sentence", async ({ page }) => {
  await openMatch(page, "final-no-board");
  await expect(block(page, "board")).toHaveText("Final leaderboardNicknames and points were deleted at the end of the season.");
  await expect(block(page, "board").getByRole("list")).toHaveCount(0);
});

// ---------- The scoring plays ----------

for (const count of [0, 8, 9, 51]) {
  test(`${count} scoring plays`, async ({ page }) => {
    await openState(page, stateOf(many("home", "behind", count)));
    await expect(playRows(page)).toHaveCount(Math.min(count, 8));
    await expect(block(page, "plays").getByText("No points were scored.")).toHaveCount(count === 0 ? 1 : 0);
    await expect(showAll(page)).toHaveCount(count > 8 ? 1 : 0);
    if (count <= 8) return;
    await expect(showAll(page)).toHaveText(`Show all ${count} scoring plays`);
    await showAll(page).press("Enter");
    await expect(playRows(page)).toHaveCount(count);
    await expect(showAll(page)).toHaveCount(0);
    await expect(playRows(page).nth(8)).toBeFocused();
    await expect(playRows(page).nth(8)).toBeInViewport();
  });
}
test("the scoring plays: the latest first, and no time that is not known", async ({ page }) => {
  await openState(page, stateOf([
    ["home", "goal", 1, 75], ["away", "behind", 1, 600, 1, 700], ["home", "behind", 2, 1_700, 3, 20], ["away", "goal", 4, null], ["home", "goal", 5, null],
  ], { quarter: 5, clock: 0, hasExtraTime: true }));
  expect((await playRows(page).allInnerTexts()).map((words) => words.replaceAll(/\s+/g, " ").trim())).toEqual([
    "Time unknown Nth Melbourne, goal +6", "Time unknown Bulldogs, goal +6", "Time unknown Nth Melbourne, behind +1", "Time unknown Bulldogs, behind +1",
    "Q1 1:15 Nth Melbourne, goal +6",
  ]);
  const source = block(page, "plays").getByRole("link");
  await expect(source).toHaveAttribute("href", "https://squiggle.com.au");
  await expect(source).toHaveAccessibleName("Scores by Squiggle (squiggle.com.au)");
});

// ---------- Quarter by quarter ----------

const WORDS: Record<string, string> = { home: "Nth Melbourne", away: "Bulldogs", level: "Level", low: "5 or fewer", mid: "6 or 7", high: "8 or more" };
for (const [seed, corrections] of [["rally-44", 0], ["corrected", 0.3]] as const) {
  test(`the 21 answers are those of the engine, and the scores those of the match: ${seed}`, async ({ page }) => {
    const { state } = playScript(seed, { corrections });
    await openState(page, state);
    const shown = await page.locator("[data-question]").evaluateAll((all) => all.map((e) => [(e as HTMLElement).dataset.question, e.querySelector("dd")!.textContent]));
    expect(shown).toEqual(FOOTBALL_QUESTIONS.map((question) => {
      const answers = answersOf(question, state)!;
      return [question.id, answers.length === 0 ? "No result" : answers.length === 2 ? "Level, both count" : WORDS[answers[0]]];
    }));
    const truth = scriptMatch(seed, { corrections }).plays;
    for (const n of [1, 2, 3, 4]) {
      const count = (side: string, kind: string) => truth.filter((play) => play.side === side && play.kind === kind && play.time.quarter <= n).length;
      const lineOf = (side: string) => { const g = count(side, "goal"), b = count(side, "behind"); return `${WORDS[side]} ${g}.${b} ${g} goals, ${b} behinds ${6 * g + b}`; };
      expect(await tally(page, n)).toBe(`${lineOf("home")} ${lineOf("away")}`);
    }
  });
}

test("a small match by hand: every kind of answer", async ({ page }) => {
  await openState(page, stateOf([
    ["home", "goal", 1, 60], ["away", "behind", 1, 650],
    ["home", "goal", 2, 100], ["home", "goal", 2, 200], ["home", "goal", 2, 300], ["away", "goal", 2, 400], ["away", "goal", 2, 500], ["away", "goal", 2, 600],
    ...Array.from({ length: 8 }, (_, i): ["away", "goal", number, number] => ["away", "goal", 3, 100 + 10 * i]), ["home", "behind", 3, 1_100, 3, 1_300],
    ["away", "behind", 4, 1_750],
  ]));
  expect(await quarter(page, 1)).toBe("Q1 Nth Melbourne 1.0 1 goals, 0 behinds 6 Bulldogs 0.1 0 goals, 1 behinds 1 Winner Nth Melbourne First goal Nth Melbourne Total goals 5 or fewer 10:00 to 15:00 Bulldogs 20:00 to 25:00 Level");
  expect(await quarter(page, 2)).toBe("Q2 Nth Melbourne 4.0 4 goals, 0 behinds 24 Bulldogs 3.1 3 goals, 1 behinds 19 Winner Level, both count First goal Nth Melbourne Total goals 6 or 7 10:00 to 15:00 Bulldogs 20:00 to 25:00 Level");
  expect(await quarter(page, 3)).toBe("Q3 Nth Melbourne 4.1 4 goals, 1 behinds 25 Bulldogs 11.1 11 goals, 1 behinds 67 Winner Bulldogs First goal Bulldogs Total goals 8 or more 10:00 to 15:00 Level 20:00 to 25:00 No result");
  expect(await quarter(page, 4)).toBe("Q4 Nth Melbourne 4.1 4 goals, 1 behinds 25 Bulldogs 11.2 11 goals, 2 behinds 68 Winner Bulldogs First goal No result Total goals 5 or fewer 10:00 to 15:00 Level 20:00 to 25:00 Level");
  await expect(page.locator("[data-question=match]")).toHaveText("Match winner Bulldogs");
  await expect(block(page, "grid").locator("[data-question=q1_win] [data-mark]")).toHaveCount(1);
  await expect(block(page, "grid")).toContainText("The score and the answers");
});
test("a draw: both teams are right", async ({ page }) => {
  await openMatch(page, "final-draw");
  await expect(page.locator("[data-question=match] dd")).toHaveText("Level, both count");
});
test("extra time: the match has a winner, and the fourth quarter keeps its own score", async ({ page }) => {
  await openState(page, stateOf([["home", "goal", 1, 60], ["away", "goal", 4, 60], ["away", "behind", 5, null]], { quarter: 5, clock: 0, hasExtraTime: true }));
  await expect(page.locator("[data-quarter]")).toHaveCount(4);
  expect(await tally(page, 4)).toBe("Nth Melbourne 1.0 1 goals, 0 behinds 6 Bulldogs 1.0 1 goals, 0 behinds 6");
  await expect(page.locator("[data-question=match] dd")).toHaveText("Bulldogs");
});
test("a point between two quarters: no score for the first one, nor any answer that depends on it", async ({ page }) => {
  await openState(page, stateOf([["home", "goal", 1, 60], ["away", "goal", 2, 1_700, 3, 200]]));
  expect(await tally(page, 1)).toContain("1.0");
  expect(await tally(page, 2)).toBe("Nth Melbourne No result Bulldogs No result");
  expect(await tally(page, 3)).toBe("Nth Melbourne 1.0 1 goals, 0 behinds 6 Bulldogs 1.0 1 goals, 0 behinds 6");
  for (const id of ["q2_win", "q2_first", "q3_win", "q3_first"]) await expect(page.locator(`[data-question=${id}] dd`)).toHaveText("No result");
  await expect(page.locator("[data-question=q2_goals] dd")).toHaveText("5 or fewer"); // whatever the quarter of the goal
});

test("the title of each answer is on one line, with 6 px to spare, from 320 to 1440 px", async ({ page }) => {
  await openMatch(page, "final");
  await expectFontsLoaded(page);
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    const titles = await page.locator("[data-question] dt").evaluateAll((all) => all.map((e) => {
      const range = document.createRange();
      range.selectNodeContents(e);
      const lines = new Set([...range.getClientRects()].map(({ top }) => top)).size;
      return { title: e.textContent, lines, left: e.getBoundingClientRect().right - range.getBoundingClientRect().right };
    }));
    expect(titles).toHaveLength(21);
    expect.soft(titles.filter(({ lines, left }) => lines !== 1 || left < 6), `${width} px`).toEqual([]);
  }
});

// ---------- Answers that cannot be read ----------

const wrong = (at: string, value: unknown): Record<string, unknown> => {
  const reply = structuredClone(ANSWERS.final) as Record<string, unknown>, keys = at.split("."), last = keys.pop()!;
  const parent = keys.reduce((object, key) => object[key] as Record<string, unknown>, reply);
  if (value === undefined) delete parent[last]; else parent[last] = value;
  return reply;
};
const WRONG: [string, unknown][] = [
  ["serverNow", "x"], ["isLiveEnabled", undefined], ["status", "party"], ["status", "next"], ["status", "live"], ["match", null], ["match.id", ""], ["match.slug", "A b"], ["match.home", 3],
  ["match.away", undefined], ["match.venue", null], ["match.roundName", ""], ["match.startAt", "x"], ["match.localTime", "2027-13-01T10:00"], ["match.follow", "party"],
  ["match.follow", "skipped"], ["match.overlaps", { home: "Carlton" }], ["players", -1], ["isFull", "no"],
  ["live", null], ["live", undefined], ["live.rev", "9"], ["live.closed", null], ["live.sourceAt", null], ["live.heardAt", "x"], ["live.state", null],
  ["live.state.phase", "playing"], ["live.state.phase", "before"], ["live.state.quarter", 6], ["live.state.clock", -1], ["live.state.lengths", [1, 2]], ["live.state.lengths.0", "x"],
  ["live.state.totals", null], ["live.state.totals.home.goal", 99], ["live.state.totals.away.behind", undefined], ["live.state.nextN", null], ["live.state.gapFrom", undefined],
  ["live.state.gapFrom", { quarter: 0, clock: 0 }], ["live.state.correctedAt", "x"], ["live.state.isConfirmed", undefined], ["live.state.isTimeLost", 1], ["live.state.hasExtraTime", null],
  ["live.plays", null], ["live.plays", []], ["live.plays.0", null], ["live.plays.0.n", "1"], ["live.plays.0.n", 2], ["live.plays.0.side", "left"], ["live.plays.0.kind", "try"],
  ["live.plays.0.from", undefined], ["live.plays.0.from.quarter", 0], ["live.plays.0.from.clock", "x"], ["live.plays.0.to", null], ["live.plays.0.to.quarter", 6], ["live.plays.0.to.clock", 1.5],
  ["live.plays.0.receivedAt", null],
  ["standings", undefined], ["standings", {}], ["standings.0", null], ["standings.0.rank", 0], ["standings.0.name", ""], ["standings.0.isBot", undefined], ["standings.0.points", "10"],
  ["standings.0.correct", -1], ["standings.0.total", null], ["result", undefined], ["result", 3], ["result.players", "1"], ["result.picks", -1], ["result.correct", undefined],
];
for (const [at, value] of WRONG) {
  test(`unreadable: ${at}: ${JSON.stringify(value)}`, async ({ page }) => {
    const slug = newSlug(), reply = wrong(at, value);
    await openMatchPage(page, { slug, host: at === "match.slug" ? reply : withSlug(reply, slug) });
    await expect(chip(page)).toHaveText("Unavailable");
    await expect(main(page)).toHaveText("Australian footballMatch times are unavailable right now");
  });
}

// ---------- Layout ----------

const LONG = { home: "Greater Western Sydney", away: "North Melbourne" }, REVERSED = { home: LONG.away, away: LONG.home };
const LAYOUTS: Record<string, (page: Page) => Promise<unknown>> = {
  ...MATCH_STATES,
  "a lead of 120, first team": (page) => openState(page, stateOf(many("home", "goal", 20)), {}, LONG),
  "a lead of 120, second team": (page) => openState(page, stateOf(many("away", "goal", 20)), {}, LONG),
  "a lead of 120, first team, the other way round": (page) => openState(page, stateOf(many("home", "goal", 20)), {}, REVERSED),
  "a lead of 120, second team, the other way round": (page) => openState(page, stateOf(many("away", "goal", 20)), {}, REVERSED),
  "132 all, the other way round": (page) => openAnswer(page, { host: { ...ANSWERS.widest, match: { ...(ANSWERS.widest.match as object), ...REVERSED } } }),
  "nothing certain": (page) => openState(page, stateOf([["home", "goal", 1, 0, 4, null], ["away", "behind", 1, 0, 4, null]]), {}, REVERSED),
};
for (const [state, open] of Object.entries(LAYOUTS)) {
  test(`layout from 320 to 1440 px: ${state}`, async ({ page }) => {
    await open(page);
    await expect(h1(page)).toHaveCount(1);
    await expectNoFlaw(page);
  });
}
test("the scale is 120 points on both sides", async ({ page }) => {
  await LAYOUTS["a lead of 120, second team"](page);
  await expect(page.locator("[data-scale]")).toHaveText("Scale: 120 pts");
});

// ---------- Headings, keyboard, accessibility ----------

for (const state of Object.keys(MATCH_STATES)) {
  test(`the headings are in order: ${state}`, async ({ page }) => {
    await MATCH_STATES[state](page);
    const levels = await page.locator("h1, h2, h3, h4").evaluateAll((all) => all.map((e) => Number(e.tagName[1])));
    expect(levels.filter((level) => level === 1)).toHaveLength(1);
    for (const [i, level] of levels.entries()) expect(level - (levels[i - 1] ?? 0)).toBeLessThanOrEqual(1);
    if (state === "match-final") expect(levels).toEqual([1, 2, 2, 2, 2, 3, 3, 3, 3]);
  });
}
test("with the keys: every link and the button, in the order of the page", async ({ page }) => {
  await openMatch(page, "final");
  const names: string[] = [];
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press("Tab");
    names.push(await page.evaluate(() => document.activeElement!.textContent!.trim()));
    expect(await page.evaluate(() => getComputedStyle(document.activeElement!).outlineStyle)).toBe("solid");
  }
  expect(names).toEqual(["Rally", "All matches", "All matches", "Scores by Squiggle (squiggle.com.au)", `Show all ${SCRIPT.state.plays.length} scoring plays`, "All sports", "Campaign results",
    "Lucas Attali (on lucas-attali.me)", "How it works (on lucas-attali.me)"]);
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const [state, open] of Object.entries(MATCH_STATES)) {
        test(`accessibility: ${state}`, async ({ page }) => {
          await open(page);
          const shown = await main(page).innerText();
          expect(await violationsOf(page)).toEqual([]);
          expect(await main(page).innerText()).toBe(shown);
        });
      }
    });
  }
}
