// The home page: what the two cards say, when football is read, and the order of the cards.
import { expect, test, type Page } from "@playwright/test";
import {
  SERVER_NOW, checkConsoleAfterEachTest, expectCanJoin, expectFontsLoaded, openHome, openPage, requestedHosts, setTabHidden, settle,
  violationsOf, type LiveReply, type LiveServer,
} from "./app";
import {
  ANSWERS, HOME_STATES, LIVE, SLUG, answer, card, cta, ink, matchOf, openFootball, openHomeLoading, order, readCard, scoreAt, totalsOf,
} from "./liveStates";

checkConsoleAfterEachTest();

const MINUTE = 60_000;
const MATCH_PAGE = `/australian-football/${SLUG}`, FOOTBALL_PAGE = "/australian-football";
const TITLE = "Australian football", NAME = "North Melbourne v Western Bulldogs";
const SCORE = ["Nth Melbourne", "64", "Bulldogs", "57"];

const chip = (page: Page) => card(page, "football").locator("[data-chip]");

/** Lets the time pass: what is on its way arrives first. */
async function run(page: Page, ms: number) {
  await settle(page);
  await page.clock.runFor(ms);
  await settle(page);
}
const expectReads = (server: LiveServer, count: number) => expect.poll(() => server.homeReads).toBe(count);
/** One more read, exactly `ms` after the last one. */
async function expectNextRead(page: Page, server: LiveServer, ms: number) {
  const before = server.homeReads;
  await run(page, ms - 1);
  expect(server.homeReads).toBe(before);
  await run(page, 1);
  await expectReads(server, before + 1);
}

// ---------- The card of football ----------

const TABLE: [title: string, reply: Record<string, unknown>, texts: string[], href: string][] = [
  ["live", ANSWERS.live, ["Live", "16:10 played in Q3", TITLE, ...SCORE, "12 playing", "Join the match"], MATCH_PAGE],
  ["hold", ANSWERS.hold, ["On hold", "16:10 played in Q3", TITLE, ...SCORE, "12 playing", "Join the match"], MATCH_PAGE],
  ["hold, without a score", ANSWERS["hold-no-score"], ["On hold", "Waiting for the match to start.", TITLE, NAME, "12 playing", "Join the match"], MATCH_PAGE],
  ["checking", ANSWERS.checking, ["Full time", TITLE, ...SCORE, "12 playing", "See the match"], MATCH_PAGE],
  ["open", ANSWERS.open, ["Picks open", "Starts in 25 min", TITLE, NAME, "12 playing", "Join the match"], MATCH_PAGE],
  ["open, rounded up", answer("open", matchOf({ startAt: SERVER_NOW + 1 })), ["Picks open", "Starts in 1 min", TITLE, NAME, "12 playing", "Join the match"], MATCH_PAGE],
  ["open, at its time", answer("open"), ["Picks open", "Waiting for the match to start.", TITLE, NAME, "12 playing", "Join the match"], MATCH_PAGE],
  ["open, after its time", answer("open", matchOf({ startAt: SERVER_NOW - 90_000 })), ["Picks open", "Waiting for the match to start.", TITLE, NAME, "12 playing", "Join the match"], MATCH_PAGE],
  ["none", ANSWERS.none, ["No match", TITLE, "No match scheduled right now.", "See past matches"], FOOTBALL_PAGE],
  ["down", ANSWERS.down, ["Unavailable", TITLE, "Match times are unavailable right now.", "See past matches"], FOOTBALL_PAGE],
];
for (const [title, reply, texts, href] of TABLE) {
  test(`the card of football: ${title}`, async ({ page }) => {
    await openHome(page, reply);
    await expect(chip(page)).toHaveText(texts[0]);
    expect(await readCard(page)).toEqual(texts);
    await expect(cta(page)).toHaveAttribute("href", href);
    const isInk = ["Live", "On hold", "Picks open"].includes(texts[0]);
    expect(await ink(page)).toEqual([isInk ? "football" : "basketball"]);
    await expect(page.locator("main").locator("[role=status], [role=alert], [aria-live]")).toHaveCount(0); // a change is never announced
  });
}

test("loading: no label, no button, and basketball first", async ({ page }) => {
  await openHomeLoading(page);
  expect(await readCard(page)).toEqual([TITLE, "Loading match times…"]);
  await expect(cta(page)).toHaveCount(0);
  expect(await ink(page)).toEqual(["basketball"]);
  expect(await order(page)).toEqual(["basketball", "football"]);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the HTML of the server is the loading", async ({ page }) => {
    await page.goto("/");
    await expect(card(page, "football")).toContainText("Loading match times…");
    await expect(chip(page)).toHaveCount(0);
    await expect(cta(page)).toHaveCount(0);
    await expect(cta(page, "basketball")).toHaveAttribute("href", "/basketball/replay");
  });
});

for (const [title, score, shown, read] of [
  ["in play", scoreAt("playing", 3, 970), "Q3 16:10", "16:10 played in Q3"],
  ["the first second", scoreAt("playing", 1, 0), "Q1 0:00", "0:00 played in Q1"],
  ["quarter time", scoreAt("break", 1, 1_800), "Quarter time", "Quarter time"],
  ["half time", scoreAt("break", 2, 1_800), "Half time", "Half time"],
  ["three-quarter time", scoreAt("break", 3, 1_800), "Three-quarter time", "Three-quarter time"],
  ["a break after the fourth quarter", scoreAt("break", 4, 1_800), "Extra time", "Extra time"],
  ["extra time", scoreAt("extra", 5), "Extra time", "Extra time"],
] as const) {
  test(`the moment: ${title}`, async ({ page }) => {
    await openHome(page, answer("live", matchOf({ score })));
    await expect(chip(page)).toHaveText("Live");
    expect((await readCard(page))[1]).toBe(read);
    await expect(card(page, "football").getByText(shown, { exact: true })).toBeVisible();
    await run(page, 10_000);
    await expect(card(page, "football").getByText(shown, { exact: true })).toBeVisible(); // it never goes on by itself
  });
}

for (const [players, shown] of [[0, null], [1, "1 playing"], [200, "200 playing"]] as const) {
  test(`${players} players`, async ({ page }) => {
    await openHome(page, answer("live", matchOf({ players, score: scoreAt("playing", 1, 60) })));
    await expect(chip(page)).toHaveText("Live");
    await expect(card(page, "football").getByText(/playing/)).toHaveCount(shown ? 1 : 0);
    if (shown) await expect(card(page, "football").getByText(shown, { exact: true })).toBeVisible();
  });
}

test("6 points for a goal and 1 for a behind, up to three figures", async ({ page }) => {
  await openHome(page, answer("live", matchOf({ score: scoreAt("playing", 4, 1_200, totalsOf(20, 7, 0, 3)) })));
  await expect(chip(page)).toHaveText("Live");
  expect((await readCard(page)).slice(3, 7)).toEqual(["Nth Melbourne", "127", "Bulldogs", "3"]);
});

for (const [club, short] of [
  ["Greater Western Sydney", "GWS"], ["Western Bulldogs", "Bulldogs"], ["North Melbourne", "Nth Melbourne"], ["Brisbane Lions", "Brisbane"],
  ["Port Adelaide", "Port"], ["Collingwood", "Collingwood"],
]) {
  test(`${club} is ${short} in the score, and keeps its name elsewhere`, async ({ page }) => {
    const server = await openHome(page, answer("live", matchOf({ home: club, away: "Essendon", score: scoreAt("playing", 1, 60) })));
    await expect(chip(page)).toHaveText("Live");
    expect((await readCard(page)).slice(3, 7)).toEqual([short, "64", "Essendon", "57"]);
    server.home = answer("open", matchOf({ home: "Essendon", away: club }));
    await run(page, 15_000);
    await expect(chip(page)).toHaveText("Picks open");
    expect(await readCard(page)).toContain(`Essendon v ${club}`);
  });
}

// ---------- The time of the next match ----------

for (const [timezoneId, times] of Object.entries({
  "Europe/Paris": [
    ["2027-03-16T22:30:00Z", "Tue 16 Mar, 11:30 pm"], ["2027-03-17T11:00:00Z", "Wed 17 Mar, 12:00 pm"], ["2027-09-24T22:00:00Z", "Sat 25 Sep, 12:00 am"],
  ],
  "Australia/Sydney": [
    ["2027-03-16T22:30:00Z", "Wed 17 Mar, 9:30 am"], ["2027-03-17T01:00:00Z", "Wed 17 Mar, 12:00 pm"], ["2027-09-24T14:00:00Z", "Sat 25 Sep, 12:00 am"],
  ],
})) {
  test.describe(timezoneId, () => {
    test.use({ timezoneId });
    for (const [at, shown] of times) for (const status of ["next", "postponed"]) {
      test(`${status}, ${at}: ${shown}`, async ({ page }) => {
        await openHome(page, answer(status, matchOf({ startAt: Date.parse(at) })));
        await expect(chip(page)).toHaveText("Next match");
        expect(await readCard(page)).toEqual(["Next match", TITLE, NAME, `${shown}, your time`, "See the match"]);
        await expect(cta(page)).toHaveAttribute("href", FOOTBALL_PAGE);
        expect(await ink(page)).toEqual(["basketball"]);
      });
    }
  });
}

test("a time that is not confirmed is never shown", async ({ page }) => {
  await openHome(page, ANSWERS.unconfirmed);
  await expect(chip(page)).toHaveText("Next match");
  expect(await readCard(page)).toEqual(["Next match", TITLE, NAME, "Time to be confirmed", "See the match"]);
  await expect(cta(page)).toHaveAttribute("href", FOOTBALL_PAGE);
});

// ---------- The card of basketball ----------

test("the card of basketball is there whatever happens, and its link loads the game", async ({ page }) => {
  await openHomeLoading(page);
  await expect(card(page, "basketball")).toHaveText(
    /^ReplayBasketballFrance v Australia2019 bronze medal gameThe whole game in just over two minutes, on repeat\.Play the replay$/);
  await expect(cta(page, "basketball")).toHaveAttribute("href", "/basketball/replay");
});

test("the header, the title and the footer", async ({ page }) => {
  await openFootball(page, "none");
  const home = page.getByRole("banner").getByRole("link");
  await expect(home).toHaveText("Rally");
  await expect(home).toHaveAccessibleName("Rally, all sports");
  await expect(home).toHaveAttribute("href", "/");
  await expect(home).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Pick a sport");
  await expect(page.getByText("Everyone sees the same score, makes predictions and climbs the leaderboard.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2 })).toHaveText(["Basketball", "Australian football"]);
  const links = await page.getByRole("contentinfo").getByRole("link").evaluateAll((all) => all.map((e) => e.getAttribute("href")));
  expect(links).toEqual(["/campaign", "https://lucas-attali.me/en", "https://lucas-attali.me/en/projets/rally/write-up"]);
});

// ---------- Failures ----------

/** A correct answer, with one field changed. */
const wrong = (path: string, value: unknown): Record<string, unknown> => {
  const reply = structuredClone(LIVE), keys = path.split("."), last = keys.pop()!;
  const parent = keys.reduce((object, key) => object[key] as Record<string, unknown>, reply);
  if (value === undefined) delete parent[last]; else parent[last] = value;
  return reply;
};
const FAILURES: [string, LiveReply][] = [
  ["network", "network"], ["status 500", "status-500"], ["unreadable", { body: "{" }],
  ...["null", "3", "[]", "{}"].map((body): [string, LiveReply] => [`the answer ${body}`, { body }]),
  ...([
    ["serverNow", "now"], ["serverNow", undefined], ["isLiveEnabled", undefined], ["status", "party"], ["status", undefined],
    ["match", null], ["match", undefined], ["match", []], ["match.id", 3], ["match.slug", undefined], ["match.slug", ""], ["match.slug", "A-v-b"], ["match.slug", "a/../b"], ["match.slug", "a b"],
    ["match.home", undefined], ["match.away", ""], ["match.startAt", "soon"], ["match.startAt", 1e20], ["match.localTime", undefined], ["match.localTime", "2027-03-17 19:30"], ["match.localTime", "2027-02-30T19:30"], ["match.localTime", "2027-03-17T25:30"],
    ["match.follow", undefined], ["match.follow", "party"], ["match.follow", "unconfirmed"], ["match.players", -1], ["match.players", 1.5], ["match.players", undefined],
    ["match.score", null], ["match.score", undefined], ["match.score.phase", "party"], ["match.score.phase", "before"], ["match.score.phase", "full"],
    ["match.score.quarter", 0], ["match.score.quarter", 5], ["match.score.quarter", "3"], ["match.score.clock", -1], ["match.score.clock", null],
    ["match.score.totals", undefined], ["match.score.totals.home", undefined], ["match.score.totals.home.goal", "9"], ["match.score.totals.away.behind", -1],
  ] as const).map(([path, value]): [string, LiveReply] => [`${path}: ${JSON.stringify(value)}`, wrong(path, value)]),
  ...["open", "next", "postponed", "hold", "checking"].map((status): [string, LiveReply] => [`${status}, without a match`, answer(status, null)]),
  ["checking, without a score", answer("checking")],
];
const expectDown = async (page: Page) => {
  await expect(chip(page)).toHaveText("Unavailable");
  expect(await readCard(page)).toEqual(["Unavailable", TITLE, "Match times are unavailable right now.", "See past matches"]);
  expect(await ink(page)).toEqual(["basketball"]);
};

for (const [title, reply] of FAILURES) {
  test(`a failure says "Unavailable" at once: ${title}`, async ({ page }) => {
    const server = await openHome(page, reply);
    await expectDown(page);
    await expect(cta(page, "basketball")).toBeVisible();
    await expectNextRead(page, server, 15_000);
  });
}

test("a silent server: 8 seconds of loading, then \"Unavailable\"", async ({ page }) => {
  const server = await openHomeLoading(page);
  await run(page, 7_999);
  await expect(chip(page)).toHaveCount(0);
  await run(page, 1);
  await expectDown(page);
  await expectNextRead(page, server, 15_000);
});

for (const reply of ["network", "silent"] as const) {
  test(`football is down (${reply}): basketball is played from the home page`, async ({ page }) => {
    await openPage(page, { loop: 1, sequence: 5 });
    await expectCanJoin(page);
    // The home page, in the same browser, with the simulated room already there.
    await page.route("https://live.test/**", (route) => (reply === "silent" ? undefined : route.abort()));
    await page.goto("/");
    if (reply === "network") await expectDown(page);
    await cta(page, "basketball").click();
    await expect(page).toHaveURL("/basketball/replay");
    await expectCanJoin(page);
  });
}

test("the last answer stays for 2 minutes of failures, then it is gone. A good one brings it back", async ({ page }) => {
  const server = await openFootball(page, "live");
  server.home = "status-500";
  for (let i = 1; i <= 7; i++) {
    await run(page, 15_000);
    await expectReads(server, 1 + i);
  }
  await run(page, 14_999);
  expect(await readCard(page)).toContain("64");
  await run(page, 1);
  await expectDown(page);
  expect(await readCard(page)).not.toContain("64");

  server.home = LIVE;
  await run(page, 15_000);
  await expect(chip(page)).toHaveText("Live");
  expect(await readCard(page)).toContain("64");
});

// ---------- Reads ----------

for (const [state, ms] of Object.entries({
  live: 15_000, hold: 15_000, "hold-no-score": 15_000, checking: 15_000, open: 15_000, next: 60_000, unconfirmed: 60_000, postponed: 60_000, none: 60_000, down: 60_000,
} as const)) {
  test(`${state}: the next read comes after ${ms / 1000} seconds`, async ({ page }) => {
    const server = await openFootball(page, state as keyof typeof ANSWERS);
    await expectNextRead(page, server, ms);
    await expectNextRead(page, server, ms);
    expect(server.mostAtOnce).toBe(1);
  });
}

test("the delay runs from the end of a read, and there are never two at the same time", async ({ page }) => {
  const server = await openFootball(page, "live");
  server.isHeld = true;
  await run(page, 15_000);
  await expectReads(server, 2);
  await run(page, 7_000);
  await setTabHidden(page, true);
  await setTabHidden(page, false);
  await settle(page);
  expect(server.homeReads).toBe(2);
  const answered = page.waitForEvent("requestfinished");
  server.release();
  await answered;
  await expectNextRead(page, server, 15_000);
  expect(server.mostAtOnce).toBe(1);
});

test("a hidden tab reads nothing. It reads at once when it comes back late, and waits otherwise", async ({ page }) => {
  const server = await openFootball(page, "live");
  await setTabHidden(page, true);
  await run(page, 10_000);
  await setTabHidden(page, false);
  await settle(page);
  expect(server.homeReads).toBe(1);
  await expectNextRead(page, server, 5_000);

  await settle(page);
  await setTabHidden(page, true);
  await run(page, 50_000);
  expect(server.homeReads).toBe(2);
  await setTabHidden(page, false);
  await expectReads(server, 3);
  await expectNextRead(page, server, 15_000);
});

test("a score from before a long absence is never shown as the one of now", async ({ page }) => {
  const server = await openFootball(page, "live");
  await setTabHidden(page, true);
  await run(page, 10 * MINUTE);
  server.isHeld = true;
  await setTabHidden(page, false);
  await expectReads(server, 2);
  await expectDown(page);
  server.release();
  await expect(chip(page)).toHaveText("Live");
});

test("a page opened in a hidden tab reads nothing until it is seen", async ({ page }) => {
  const server = await openHome(page, LIVE, { isHidden: true });
  await run(page, 5 * MINUTE);
  expect(server.homeReads).toBe(0);
  expect(await readCard(page)).toEqual([TITLE, "Loading match times…"]);
  await setTabHidden(page, false);
  await expect(chip(page)).toHaveText("Live");
  expect(server.homeReads).toBe(1);
});

test("the page calls our server alone: neither the clock, nor the room, nor the numbers", async ({ page }) => {
  await openFootball(page, "live");
  await expectFontsLoaded(page);
  await run(page, 60_000);
  expect([...requestedHosts()].sort()).toEqual(["live.test", "localhost"]); // a WebSocket would be a problem
  expect(await page.evaluate(() => [Object.keys(sessionStorage), Object.keys(localStorage), document.cookie])).toEqual([[], [], ""]);
});

// ---------- Order ----------

test("an answer within 3 seconds puts football first when it can be played, and the focus stays on its link", async ({ page }) => {
  const server = await openHome(page, ANSWERS.open, { isHeld: true });
  await expectReads(server, 1);
  await cta(page, "basketball").focus();
  await run(page, 2_900);
  server.release();
  await expect(chip(page)).toHaveText("Picks open");
  expect(await order(page)).toEqual(["football", "basketball"]);
  await expect(cta(page, "basketball")).toBeFocused();
  const [first, second] = [(await card(page, "football").boundingBox())!, (await card(page, "basketball").boundingBox())!];
  expect(first.x).toBeLessThan(second.x);

  server.home = ANSWERS.none;
  await run(page, 15_000);
  await expect(chip(page)).toHaveText("No match");
  expect(await order(page)).toEqual(["football", "basketball"]); // only the colours follow
  expect(await ink(page)).toEqual(["basketball"]);
});

test("after 3 seconds, the order does not change", async ({ page }) => {
  const server = await openHome(page, LIVE, { isHeld: true });
  await expectReads(server, 1);
  await run(page, 3_000);
  server.release();
  await expect(chip(page)).toHaveText("Live");
  expect(await order(page)).toEqual(["basketball", "football"]);
  expect(await ink(page)).toEqual(["football"]);
});

test("a first good answer that comes after a failure is too late", async ({ page }) => {
  const server = await openHome(page, "status-500");
  await expectDown(page);
  server.home = LIVE;
  await run(page, 15_000);
  await expect(chip(page)).toHaveText("Live");
  expect(await order(page)).toEqual(["basketball", "football"]);
});

test("from the next match to its picks, with the page open: the colours change, not the places", async ({ page }) => {
  const server = await openFootball(page, "next");
  await cta(page).focus();
  server.home = ANSWERS.open;
  await run(page, 60_000);
  await expect(chip(page)).toHaveText("Picks open");
  expect(await order(page)).toEqual(["basketball", "football"]);
  expect(await ink(page)).toEqual(["football"]);
  await expect(cta(page)).toBeFocused();
  await expect(cta(page)).toHaveAttribute("href", MATCH_PAGE);
});

// ---------- Layout ----------

/** What is cut, goes past the screen, or covers a drawing. */
const flawsOf = (page: Page) => page.evaluate(() => {
  const flaws: string[] = [], root = document.documentElement;
  if (root.scrollWidth > innerWidth) flaws.push("the page scrolls sideways");
  const pictos = [...document.querySelectorAll("[data-sport] > svg")].map((e) => e.getBoundingClientRect());
  for (const e of document.querySelectorAll<HTMLElement>("main *:not(.sr, svg, svg *), header *, footer *:not(.sr, svg, svg *)")) {
    if (e.clientWidth > 0 && !e.matches("[data-strip]") && (e.scrollWidth > e.clientWidth || (e.matches("[data-sport]") && e.scrollHeight > e.clientHeight))) flaws.push(`"${e.textContent}" is cut`);
    for (const node of e.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE || !node.textContent!.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const zone = e.closest("[data-sport]")?.getBoundingClientRect();
      for (const rect of range.getClientRects()) {
        if (rect.left < 0 || rect.right > innerWidth || (zone && (rect.left < zone.left || rect.right > zone.right || rect.bottom > zone.bottom))) flaws.push(`"${node.textContent}" leaves its place`);
        for (const picto of pictos) {
          if (rect.left < picto.right && rect.right > picto.left && rect.top < picto.bottom && rect.bottom > picto.top) flaws.push(`"${node.textContent}" is on a drawing`);
        }
      }
    }
  }
  for (const zone of document.querySelectorAll("[data-sport]")) {
    const link = zone.querySelector("a")?.getBoundingClientRect(), strip = zone.querySelector("[data-strip]")!.getBoundingClientRect();
    if (strip.height > 0 && Math.abs(strip.bottom - zone.getBoundingClientRect().bottom) > 1) flaws.push("the line is not at the bottom");
    if (link && strip.height > 0 && link.bottom > strip.top) flaws.push("the button is on the line");
  }
  return flaws;
});
const WIDTHS = [320, 360, 390, 430, 600, 768, 899, 900, 1024, 1199, 1200, 1280, 1439, 1440];

for (const state of Object.keys(HOME_STATES)) {
  test(`layout from 320 to 1440 px: ${state}`, async ({ page }) => {
    await HOME_STATES[state](page);
    await expectFontsLoaded(page);
    for (const width of WIDTHS) for (const height of [844, 700]) {
      await page.setViewportSize({ width, height });
      expect.soft(await flawsOf(page), `${width} x ${height}`).toEqual([]);
    }
  });
}

for (const state of Object.keys(HOME_STATES)) {
  test(`390 x 844, without scrolling: every button is in view, ${state}`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await HOME_STATES[state](page);
    await expectFontsLoaded(page);
    await expect(cta(page, "basketball")).toBeInViewport({ ratio: 1 });
    if (state !== "home-loading") await expect(cta(page)).toBeInViewport({ ratio: 1 });
  });
}

// ---------- Accessibility ----------

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${viewport.width} px, ${colorScheme}`, () => {
      test.use({ viewport, colorScheme });
      for (const [state, open] of Object.entries(HOME_STATES)) {
        test(`accessibility: ${state}`, async ({ page }) => {
          await open(page);
          const shown = await page.locator("main").innerText();
          expect(await violationsOf(page)).toEqual([]);
          expect(await page.locator("main").innerText()).toBe(shown);
        });
      }
    });
  }
}
