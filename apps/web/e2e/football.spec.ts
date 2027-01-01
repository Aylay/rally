// The page of football: the match of the moment, those to come, those that are over, and when all of it is read.
import { expect, test, type Page } from "@playwright/test";
import {
  SERVER_NOW, checkConsoleAfterEachTest, expectFontsLoaded, openSeason, requestedHosts, setTabHidden, settle, violationsOf, type LiveReply, type LiveServer,
} from "./app";
import {
  FOOTBALL_STATES, NO_TOTALS, PAST, SEASONS, SUMS, UPCOMING, block, blocks, chip, openFootballPage, openSeasonLoading, pastMatch, season, seasonMatch, textOf,
} from "./footballStates";
import { SLUG, matchOf, scoreAt, totalsOf } from "./liveStates";

checkConsoleAfterEachTest();

const MATCH_PAGE = `/australian-football/${SLUG}`;
const WHERE = "Round 1, Docklands";

const main = (page: Page) => page.locator("main");
/** The button of the match of the moment. */
const cta = (page: Page) => page.locator("[data-under] a");

async function run(page: Page, ms: number) {
  await settle(page);
  await page.clock.runFor(ms);
  await settle(page);
}
async function expectNextRead(page: Page, server: LiveServer, ms: number) {
  const before = server.homeReads;
  await run(page, ms - 1);
  expect(server.homeReads).toBe(before);
  await run(page, 1);
  await expect.poll(() => server.homeReads).toBe(before + 1);
}

// ---------- The match of the moment ----------

const SCORE = "North Melbourne 9.10 9 goals, 10 behinds 64 Western Bulldogs 8.9 8 goals, 9 behinds 57";
const TEAMS = "North Melbourne Western Bulldogs";
const PLAYED = ["coming", "past"], QUIET = ["past", "wait"];

const TABLE: [state: keyof typeof SEASONS, top: string, under: string | null, button: [string, string] | null, blocks: string[]][] = [
  ["live", `${SCORE} Q3 16:10 16:10 played in Q3 Nth Melbourne by 7`, `${WHERE} 12 playing`, ["Join the match", MATCH_PAGE], PLAYED],
  ["break", `${SCORE} Three-quarter time Nth Melbourne by 7`, `${WHERE} 12 playing`, ["Join the match", MATCH_PAGE], PLAYED],
  ["hold", `${SCORE} Q3 16:10 16:10 played in Q3 Nth Melbourne by 7`, `${WHERE} 12 playing`, ["Join the match", MATCH_PAGE], PLAYED],
  ["checking", `${SCORE} Full time Nth Melbourne by 7`, `${WHERE} 12 playing`, ["See the match", MATCH_PAGE], PLAYED],
  ["open", `${TEAMS} Starts in 25 min Fri 15 Jan, 9:25 am 7:25 pm at the ground`, `${WHERE} 12 playing`, ["Join the match", MATCH_PAGE], PLAYED],
  ["open-late", `${TEAMS} Waiting for the match to start.`, `${WHERE} 12 playing`, ["Join the match", MATCH_PAGE], PLAYED],
  ["hold-no-score", `${TEAMS} Waiting for the match to start.`, `${WHERE} 12 playing`, ["Join the match", MATCH_PAGE], PLAYED],
  ["next", `${TEAMS} Sun 17 Jan, 11:00 am 9:00 pm at the ground`, `${WHERE} Picks open one hour before the match`, ["See the match", MATCH_PAGE], [...PLAYED, "wait"]],
  ["postponed", `${TEAMS} Sun 17 Jan, 11:00 am 9:00 pm at the ground`, `${WHERE} Picks open one hour before the match`, ["See the match", MATCH_PAGE], [...PLAYED, "wait"]],
  ["next-unconfirmed", `${TEAMS} Time to be confirmed`, `${WHERE} Picks open one hour before the match`, null, [...PLAYED, "wait"]],
  ["none", "No match scheduled right now The next matches will show up here once their dates are published.", null, null, QUIET],
  ["down", "Match times are unavailable right now Our source for match times and scores isn't answering. Past matches are still here.", null, null, QUIET],
  ["down-no-past", "Match times are unavailable right now", null, null, QUIET],
];
test.describe("a visitor in Paris", () => {
  test.use({ timezoneId: "Europe/Paris" });
  for (const [state, top, under, button, shown] of TABLE) {
    test(`the top of the page and its blocks: ${state}`, async ({ page }) => {
      await openFootballPage(page, state);
      expect(await textOf(page, "main > :nth-child(2)")).toBe(top);
      await expect(page.locator("[data-under]")).toHaveCount(under ? 1 : 0);
      if (under) expect((await textOf(page, "[data-under] > p"))).toBe(under);
      await expect(cta(page)).toHaveCount(button ? 1 : 0);
      if (button) {
        await expect(cta(page)).toHaveText(button[0]);
        await expect(cta(page)).toHaveAttribute("href", button[1]);
      }
      expect(await blocks(page)).toEqual(shown);
    });
  }
});

test("loading: the message alone", async ({ page }) => {
  await openSeasonLoading(page);
  await expect(chip(page)).toHaveCount(0);
  await expect(main(page)).toHaveText("Australian footballReal matches, real scores. Rally follows one match at a time.Loading match times…");
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the HTML of the server is the loading", async ({ page }) => {
    await page.goto("/australian-football");
    await expect(main(page)).toContainText("Loading match times…");
    await expect(page.locator("[data-chip], [data-block]")).toHaveCount(0);
  });
});

test("the header, the title and the footer", async ({ page }) => {
  await openFootballPage(page, "none");
  const home = page.getByRole("banner").getByRole("link");
  await expect(home).toHaveAccessibleName("Rally, all sports");
  await expect(home).toHaveAttribute("href", "/");
  await expect(home).not.toHaveAttribute("aria-current");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Australian football");
  expect(await page.getByRole("contentinfo").getByRole("link").evaluateAll((all) => all.map((e) => e.getAttribute("href"))))
    .toEqual(["/", "/campaign", "https://lucas-attali.me/en", "https://lucas-attali.me/en/projets/rally/write-up"]);
});

// ---------- The score ----------

for (const [title, score, shown, lead] of [
  ["in play", scoreAt("playing", 1, 5), "Q1 0:05 0:05 played in Q1", "Nth Melbourne by 7"],
  ["quarter time", scoreAt("break", 1), "Quarter time", "Nth Melbourne by 7"],
  ["half time", scoreAt("break", 2), "Half time", "Nth Melbourne by 7"],
  ["three-quarter time", scoreAt("break", 3), "Three-quarter time", "Nth Melbourne by 7"],
  ["before extra time", scoreAt("break", 4), "Extra time", "Nth Melbourne by 7"],
  ["extra time", scoreAt("extra", 5), "Extra time", "Nth Melbourne by 7"],
  ["level", scoreAt("playing", 1, 5, totalsOf(1, 0, 0, 6)), "Q1 0:05 0:05 played in Q1", "Scores level"],
  ["the second team ahead", scoreAt("playing", 1, 5, totalsOf(0, 0, 1, 0)), "Q1 0:05 0:05 played in Q1", "Bulldogs by 6"],
] as const) {
  test(`the clock and the lead: ${title}`, async ({ page }) => {
    await openSeason(page, season("live", matchOf({ score })));
    await expect(chip(page)).toHaveText("Live");
    expect((await page.locator("[data-over]").allInnerTexts()).map((words) => words.replaceAll(/\s+/g, " ").trim())).toEqual([shown, lead]);
  });
}

for (const [width, names] of [[899, ["GWS", "Nth Melbourne"]], [900, ["Greater Western Sydney", "North Melbourne"]]] as const) {
  test(`${width} px: one name for each team in the score, on screen and for a screen reader`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openSeason(page, season("live", matchOf({ home: "Greater Western Sydney", away: "North Melbourne", score: scoreAt("playing", 1, 5) })));
    await expect(page.locator("[data-side] > p:first-child")).toHaveText([...names], { useInnerText: true });
    const tree = await page.getByRole("region", { name: "Score" }).ariaSnapshot();
    for (const name of names) expect(tree.split(name)).toHaveLength(name === names[0] && width < 900 ? 3 : 2); // the lead has it too
    expect(tree).toContain("9 goals, 10 behinds");
    expect(tree).not.toContain("9.10");
  });
}

for (const [players, shown] of [[0, WHERE], [1, `${WHERE} 1 playing`], [2, `${WHERE} 2 playing`]] as const) {
  test(`${players} players in the room`, async ({ page }) => {
    await openSeason(page, season("open", matchOf({ players })));
    await expect(chip(page)).toHaveText("Picks open");
    expect(await textOf(page, "[data-under] > p")).toBe(shown);
  });
}

// ---------- Times ----------

const CALENDAR = [
  { at: "2027-03-17T08:30:00Z", localTime: "2027-03-17T19:30", shown: {
    "Europe/Paris": ["Wed 17 Mar, 9:30 am", "7:30 pm at the ground"], "Australia/Sydney": ["Wed 17 Mar, 7:30 pm", "7:30 pm at the ground"],
    "America/Los_Angeles": ["Wed 17 Mar, 1:30 am", "7:30 pm at the ground"],
  } },
  { at: "2027-03-20T01:35:00Z", localTime: "2027-03-20T12:35", shown: {
    "Europe/Paris": ["Sat 20 Mar, 2:35 am", "12:35 pm at the ground"], "Australia/Sydney": ["Sat 20 Mar, 12:35 pm", "12:35 pm at the ground"],
    "America/Los_Angeles": ["Fri 19 Mar, 6:35 pm", "Sat 20 Mar, 12:35 pm at the ground"],
  } },
  { at: "2027-03-21T07:10:00Z", localTime: "2027-03-21T15:10", shown: {
    "Europe/Paris": ["Sun 21 Mar, 8:10 am", "3:10 pm at the ground"], "Australia/Sydney": ["Sun 21 Mar, 6:10 pm", "3:10 pm at the ground"],
    "America/Los_Angeles": ["Sun 21 Mar, 12:10 am", "3:10 pm at the ground"],
  } },
] as const;
for (const timezoneId of ["Europe/Paris", "Australia/Sydney", "America/Los_Angeles"] as const) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });
    for (const { at, localTime, shown } of CALENDAR) {
      test(`the match of ${localTime} at the ground`, async ({ page }) => {
        const startAt = Date.parse(at), [mine, ground] = shown[timezoneId];
        const row = { ...seasonMatch(1, "Carlton", "Essendon", startAt), localTime };
        await openSeason(page, season("next", matchOf({ startAt, localTime }), { upcoming: [row], past: [pastMatch(2, "Sydney", "Geelong", totalsOf(1, 0, 0, 0), { startAt, localTime })] }));
        await expect(chip(page)).toHaveText("Next match");
        expect(await textOf(page, "[data-over]")).toBe(`${mine} ${ground}`);
        expect(await textOf(page, "[data-block=coming] li")).toBe(`${mine.replace(",", "")} Carlton v Essendon M.C.G.`);
        // A match that is over has the day of the ground, for everyone.
        await expect(block(page, "past")).toContainText({ "17": "Wed 17 Mar 2027", "20": "Sat 20 Mar 2027", "21": "Sun 21 Mar 2027" }[localTime.slice(8, 10)]!);
      });
    }
  });
}

// ---------- The matches to come ----------

test("the matches to come: a link only when it is followed, and no time that is not confirmed", async ({ page }) => {
  await openFootballPage(page, "live");
  const rows = block(page, "coming").getByRole("listitem");
  await expect(rows).toHaveCount(4);
  await expect(block(page, "coming")).toContainText("Times are yours");
  expect(await rows.evaluateAll((all) => all.map((e) => e.querySelector("a")?.getAttribute("href") ?? null)))
    .toEqual(["/australian-football/2027-11-v-x", null, "/australian-football/2027-13-v-x", null]);
  expect(await textOf(page, "[data-block=coming] li:nth-child(2)")).toMatch(/Greater Western Sydney v Brisbane Lions Not followed, it overlaps with Carlton v Essendon$/);
  await expect(rows.nth(1)).not.toContainText("Showground");
  expect(await textOf(page, "[data-block=coming] li:nth-child(4)")).toBe("Time to be confirmed Hawthorn v St Kilda York Park");
  await expect(main(page)).not.toContainText("Fremantle"); // withdrawn
});

for (const [title, upcoming] of [["empty", []], ["withdrawn only", [UPCOMING[4]]]] as const) {
  test(`no block for the matches to come when the list is ${title}`, async ({ page }) => {
    await openSeason(page, season("live", matchOf({ score: scoreAt("playing", 1, 5) }), { upcoming }));
    await expect(chip(page)).toHaveText("Live");
    expect(await blocks(page)).toEqual(["past"]);
  });
}

// ---------- The past matches ----------

test("the past matches: the winner, a draw, an abandoned match, and the players", async ({ page }) => {
  await openFootballPage(page, "none");
  const rows = block(page, "past").getByRole("listitem");
  await expect(rows).toHaveText([
    "Sydney 81 Geelong 76 Thu 14 Jan 2027 24 players", "Greater Western Sydney 132 Western Bulldogs 132 Wed 13 Jan 2027 1 player",
    "Richmond 20 Gold Coast 34 Tue 12 Jan 2027 0 players Abandoned",
  ].map((words) => new RegExp(`^\\s*${words.replaceAll(" ", "\\s+")}\\s*$`)), { useInnerText: true });
  await expect(block(page, "past").locator("[data-won]")).toHaveText(["Sydney"]);
  await expect(block(page, "past").locator("[data-won]")).toHaveCSS("font-weight", "800");
  expect(await rows.evaluateAll((all) => all.map((e) => e.querySelector("a")!.getAttribute("href")))).toEqual([1, 2, 3].map((id) => `/australian-football/2027-${id}-v-x`));
  await expect(block(page, "past")).toContainText("Latest first");
  await expect(block(page, "past")).toContainText("Matches followed: 3 · Times joined: 1,025 · Picks made: 12,340 · Correct: 6,170");
});

test("two players, and the second team ahead", async ({ page }) => {
  await openSeason(page, season("none", null, { past: [pastMatch(1, "Sydney", "Geelong", totalsOf(0, 1, 1, 0), { players: 2 })] }));
  await expect(block(page, "past").locator("[data-won]")).toHaveText(["Geelong"]);
  await expect(block(page, "past")).toContainText("2 players");
});

test("no past match: the sentence, without the order nor the totals", async ({ page }) => {
  await openFootballPage(page, "next-no-past");
  await expect(block(page, "past")).toHaveText("Past matchesNo matches played on Rally yet. The first one will show up here.");
});

test("the totals count the earlier seasons, even without a match in the list", async ({ page }) => {
  await openSeason(page, season("none", null, { past: [], totals: { matches: 1, joined: 0, picks: 0, correct: 0 } }));
  await expect(block(page, "past")).toContainText("Matches followed: 1 · Times joined: 0 · Picks made: 0 · Correct: 0");
});

test("while you wait: the replay of basketball, by a link", async ({ page }) => {
  await openFootballPage(page, "none");
  await expect(block(page, "wait")).toHaveText("While you waitPlay the basketball replayFrance v Australia, 2019 bronze medal game. The whole game in just over two minutes, on repeat.Play the replay");
  await expect(block(page, "wait").getByRole("link")).toHaveAttribute("href", "/basketball/replay");
});

// ---------- Failures ----------

const wrong = (path: string, value: unknown): Record<string, unknown> => {
  const reply = structuredClone(SEASONS.live) as Record<string, unknown>, keys = path.split("."), last = keys.pop()!;
  const parent = keys.reduce((object, key) => object[key] as Record<string, unknown>, reply);
  if (value === undefined) delete parent[last]; else parent[last] = value;
  return reply;
};
const FAILURES: [string, LiveReply][] = [
  ["network", "network"], ["status 500", "status-500"], ["unreadable", { body: "{" }],
  ...([
    ["match.venue", undefined], ["match.roundName", ""], ["match.localTime", "x"], ["match.players", -1],
    ["upcoming", undefined], ["upcoming", {}], ["upcoming.0", null], ["upcoming.0.slug", "A b"], ["upcoming.0.home", 3], ["upcoming.1.venue", null], ["upcoming.0.startAt", "x"],
    ["upcoming.0.localTime", "2027-13-01T10:00"], ["upcoming.0.follow", "party"], ["upcoming.1.overlaps", { home: "Carlton" }], ["upcoming.1.overlaps", null],
    ["past", undefined], ["past", null], ["past.0.score", null], ["past.0.score.home", undefined], ["past.0.score.away.goal", -1], ["past.1.isAbandoned", undefined], ["past.2.players", "3"],
    ["past.0.localTime", undefined], ["totals", undefined], ["totals", null], ["totals.matches", "3"], ["totals.joined", -1], ["totals.picks", 1.5], ["totals.correct", undefined],
  ] as const).map(([path, value]): [string, LiveReply] => [`${path}: ${JSON.stringify(value)}`, wrong(path, value)]),
];
for (const [title, reply] of FAILURES) {
  test(`a failure before any answer: ${title}`, async ({ page }) => {
    const server = await openSeason(page, reply);
    await expect(chip(page)).toHaveText("Unavailable");
    await expect(main(page)).toContainText("Match times are unavailable right now");
    await expect(main(page)).not.toContainText("Past matches");
    expect(await blocks(page)).toEqual(["wait"]);
    await expectNextRead(page, server, 15_000);
  });
}

for (const [title, past, totals, isSaid] of [["with past matches", PAST, SUMS, true], ["without any", [], NO_TOTALS, false]] as const) {
  test(`the source stops answering, ${title}: what is over stays, the rest goes after 2 minutes`, async ({ page }) => {
    const server = await openSeason(page, season("live", matchOf({ score: scoreAt("playing", 3, 970) }), { past, totals }));
    await expect(chip(page)).toHaveText("Live");
    const before = await block(page, "past").innerText();
    server.home = "status-500";
    for (let i = 1; i <= 7; i++) await expectNextRead(page, server, 15_000);
    await run(page, 14_999);
    await expect(chip(page)).toHaveText("Live");
    await run(page, 1);
    await expect(chip(page)).toHaveText("Unavailable");
    await expect(page.getByRole("region", { name: "Score" })).toHaveCount(0);
    expect(await blocks(page)).toEqual(["past", "wait"]);
    expect(await block(page, "past").innerText()).toBe(before);
    await expect(page.getByText("Our source for match times and scores isn't answering.")).toHaveCount(isSaid ? 1 : 0);
    await run(page, 10 * 60_000);
    expect(await block(page, "past").innerText()).toBe(before);

    server.home = SEASONS.live;
    await run(page, 15_000);
    await expect(chip(page)).toHaveText("Live");
  });
}

// ---------- Reads ----------

for (const [state, ms] of Object.entries({ live: 15_000, "hold-no-score": 15_000, checking: 15_000, open: 15_000, next: 60_000, postponed: 60_000, none: 60_000, down: 60_000 })) {
  test(`${state}: the next read comes after ${ms / 1000} seconds`, async ({ page }) => {
    const server = await openFootballPage(page, state as keyof typeof SEASONS);
    await expectNextRead(page, server, ms);
    await expectNextRead(page, server, ms);
    expect(server.mostAtOnce).toBe(1);
  });
}

test("a hidden tab reads nothing, and reads once when it comes back late", async ({ page }) => {
  const server = await openFootballPage(page, "live");
  await setTabHidden(page, true);
  await run(page, 10 * 60_000);
  expect(server.homeReads).toBe(1);
  await setTabHidden(page, false);
  await expect.poll(() => server.homeReads).toBe(2);
  await expectNextRead(page, server, 15_000);
  expect(server.mostAtOnce).toBe(1);
});

test("the page calls our server alone, and keeps nothing in the browser", async ({ page }) => {
  const server = await openFootballPage(page, "live");
  await expectFontsLoaded(page);
  await run(page, 60_000);
  expect([...requestedHosts()].sort()).toEqual(["live.test", "localhost"]);
  expect(server.playsReads).toEqual([]);
  expect(await page.evaluate(() => [Object.keys(sessionStorage), Object.keys(localStorage), document.cookie])).toEqual([[], [], ""]);
});

// ---------- Layout ----------

/** Texts that touch each other, are cut, leave their place, or go under the clock, the lead or the time. */
const flawsOf = (page: Page) => page.evaluate(() => {
  // What only a screen reader reads takes no room on screen.
  const hidden = [...document.querySelectorAll<HTMLElement>(".sr")];
  for (const e of hidden) e.style.display = "none";
  const flaws: string[] = [], context = document.createElement("canvas").getContext("2d")!;
  if (document.documentElement.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  type Ink = { node: Node; e: Element; left: number; right: number; top: number; bottom: number };
  /** What is drawn of each line of a text: the letters alone, as the boxes of large letters are higher than their line. */
  const inks: Ink[] = [], texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const node = texts.currentNode, e = node.parentElement!;
    if (!node.textContent!.trim() || e.closest(".sr, script, style, header, next-route-announcer") || !e.checkVisibility()) continue;
    const style = getComputedStyle(e), range = document.createRange();
    context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const { fontBoundingBoxAscent: ascent, actualBoundingBoxAscent: up, actualBoundingBoxDescent: down } = context.measureText(node.textContent!);
    range.selectNodeContents(node);
    for (const { left, right, top, width } of range.getClientRects()) if (width > 1) inks.push({ node, e, left, right, top: top + ascent - up, bottom: top + ascent + down });
  }
  const touches = (a: Omit<Ink, "node" | "e">, b: Omit<Ink, "node" | "e">) =>
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;
  const over = [...document.querySelectorAll("[data-over]")];
  for (const ink of inks) {
    const words = `"${ink.node.textContent}"`, zone = (ink.e.closest("[data-side], [data-over], [data-fixture] > p") ?? ink.e.closest("section, main, footer")!).getBoundingClientRect();
    if (ink.left < 0 || ink.right > innerWidth) flaws.push(`${words} leaves the screen`);
    if (ink.left < zone.left - 0.5 || ink.right > zone.right + 0.5 || ink.top < zone.top - 1 || ink.bottom > zone.bottom + 1) flaws.push(`${words} leaves its place`);
    for (const e of over) if (!e.contains(ink.node) && touches({ ...ink, left: ink.left - 6, right: ink.right + 6 }, e.getBoundingClientRect())) flaws.push(`${words} is under "${e.textContent}", or less than 6 px from it`);
    for (const other of inks) if (other.node !== ink.node && touches(ink, other)) flaws.push(`${words} is on "${other.node.textContent}"`);
  }
  for (const a of over) for (const b of over) if (a !== b && touches(a.getBoundingClientRect(), b.getBoundingClientRect())) flaws.push("two boxes touch");
  for (const e of document.querySelectorAll<HTMLElement>("main *:not(.sr, svg *)")) if (e.clientWidth > 0 && e.scrollWidth > e.clientWidth) flaws.push(`"${e.textContent}" is cut`);
  for (const e of hidden) e.style.display = "";
  return flaws;
});
const WIDTHS = [320, 360, 374, 375, 390, 430, 600, 768, 899, 900, 980, 1024, 1199, 1200, 1280, 1440];

async function expectNoFlaw(page: Page, title = "") {
  await expectFontsLoaded(page);
  for (const width of WIDTHS) for (const height of [844, 700]) {
    await page.setViewportSize({ width, height });
    expect.soft([...new Set(await flawsOf(page))], `${title} ${width} x ${height}`).toEqual([]);
  }
}

for (const state of Object.keys(FOOTBALL_STATES)) {
  test(`layout from 320 to 1440 px: ${state}`, async ({ page }) => {
    await FOOTBALL_STATES[state](page);
    await expectNoFlaw(page);
  });
}

const WIDE = totalsOf(20, 12, 20, 12);
for (const [title, score, clubs] of [
  ["every figure", scoreAt("playing", 4, 2_399, WIDE), {}],
  ["the largest lead", scoreAt("playing", 4, 2_399, totalsOf(20, 12, 1, 6)), {}],
  ["the longest names", scoreAt("playing", 4, 2_399, WIDE), { home: "Greater Western Sydney", away: "Greater Western Sydney" }],
  ["quarter time", scoreAt("break", 1, 0, WIDE), {}], ["half time", scoreAt("break", 2, 0, WIDE), {}], ["three-quarter time", scoreAt("break", 3, 0, WIDE), {}],
  ["extra time", scoreAt("extra", 5, 0, WIDE), {}],
] as const) {
  test(`layout of the score from 320 to 1440 px: ${title}`, async ({ page }) => {
    await openSeason(page, season("live", matchOf({ home: "North Melbourne", away: "North Melbourne", ...clubs, score })));
    await expect(chip(page)).toHaveText("Live");
    if (title === "the largest lead") await expect(page.locator("[data-over]").last()).toHaveText("Nth Melbourne by 120");
    await expectNoFlaw(page);
  });
}
test("layout of the score from 320 to 1440 px: full time", async ({ page }) => {
  await openSeason(page, season("checking", matchOf({ home: "North Melbourne", away: "North Melbourne", score: scoreAt("full", 4, 0, WIDE) })));
  await expect(chip(page)).toHaveText("Full time");
  await expectNoFlaw(page);
});

const CLUBS = ["Greater Western Sydney", "Western Bulldogs", "North Melbourne", "Collingwood"];
for (const status of ["open", "late", "next", "unconfirmed"]) for (const [i, club] of CLUBS.entries()) {
  test(`layout of the next match from 320 to 1440 px: ${club}, ${status}`, async ({ page }) => {
    const names = { home: club, away: CLUBS[(i + 1) % 4] };
    const startAt = SERVER_NOW + (status === "late" ? 0 : status === "open" ? 59 * 60_000 : 72 * 3_600_000);
    // Another day at the ground: the longest line.
    await openSeason(page, season(status === "open" || status === "late" ? "open" : "next",
      matchOf({ ...names, startAt, localTime: "2027-09-22T12:35", ...(status === "unconfirmed" && { follow: "unconfirmed" }) })));
    await expect(page.locator("[data-fixture]")).toBeVisible();
    await expectNoFlaw(page);
  });
}

// ---------- Accessibility ----------

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const [state, open] of Object.entries(FOOTBALL_STATES)) {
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
