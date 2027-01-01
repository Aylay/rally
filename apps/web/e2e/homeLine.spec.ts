// The lead over time at the bottom of the cards, on a wide screen.
import type { Play } from "@rally/engine";
import { expect, test, type Page } from "@playwright/test";
import { footballLineOf, movedTo, type MatchClock } from "../app/footballLine";
import { checkConsoleAfterEachTest, openHome, settle, type LiveServer } from "./app";
import { ANSWERS, LIVE, PLAYS, SLUG, answer, card, matchOf, openFootball, playsAnswer, playsFrom, scoreAt, totalsOf } from "./liveStates";

// ---------- The calculation ----------

const clockOf = (phase: MatchClock["phase"], quarter: number, clock: number, lengths: (number | null)[] = [null, null, null, null]): MatchClock =>
  ({ phase, quarter, clock, lengths });
const points = (...all: Parameters<typeof playsFrom>[0]) => playsFrom(all) as Play[];
/** Where each lead starts, then where the line stops. */
const stepsOf = (match: MatchClock, plays: Play[]) => {
  const { segments } = footballLineOf(match, plays);
  for (const [i, { from }] of segments.entries()) if (i > 0) expect(from).toBe(segments[i - 1].to);
  return [...segments.slice(1).map(({ from, lead }) => [from, lead]), segments.at(-1)!.to];
};

test.describe("positions", () => {
  test("no point yet: a line from the start to the moment reached", () => {
    expect(footballLineOf(clockOf("playing", 1, 1_050), [])).toEqual({ scale: 24, segments: [{ from: 0, to: 0.125, lead: 0 }] });
  });
  test("a quarter that is over takes its own length, the one being played 2,100 seconds", () => {
    expect(stepsOf(clockOf("playing", 2, 525, [1_800, null, null, null]), points(["home", "goal", 1, 900], ["away", "behind", 2, 210])))
      .toEqual([[0.125, 6], [0.275, 5], 0.3125]);
  });
  test("a quarter being played takes more room once it lasts longer", () => {
    expect(stepsOf(clockOf("playing", 1, 2_400), points(["home", "goal", 1, 1_200]))).toEqual([[0.125, 6], 0.25]);
  });
  test("an unknown length is 2,100 seconds, or the time of its last point", () => {
    expect(stepsOf(clockOf("playing", 2, 0), points(["home", "goal", 1, 1_050]))).toEqual([[0.125, 6], 0.25]);
    expect(stepsOf(clockOf("playing", 2, 0), points(["home", "goal", 1, 1_200], ["home", "goal", 1, 2_400]))).toEqual([[0.125, 6], [0.25, 12], 0.25]);
  });
  test("a point without a time: the end of its quarter, or the moment reached", () => {
    expect(stepsOf(clockOf("playing", 2, 1_050, [1_800, null, null, null]), points(["home", "goal", 1, null], ["away", "goal", 2, null])))
      .toEqual([[0.25, 6], [0.375, 0], 0.375]);
  });
  test("extra time is at the right edge", () => {
    expect(stepsOf(clockOf("extra", 5, 0, [1_800, 1_800, 1_800, 1_800]), points(["home", "goal", 4, 900], ["away", "goal", 5, null], ["away", "behind", 5, null])))
      .toEqual([[0.875, 6], [1, -1], 1]);
  });
  test("nothing goes past the moment reached, not even a point whose quarter is not known", () => {
    expect(stepsOf(clockOf("playing", 2, 1_050, [1_800, null, null, null]), points(["home", "goal", 5, null]))).toEqual([[0.375, 6], 0.375]);
  });
  test("a break, and the end", () => {
    expect(stepsOf(clockOf("break", 2, 1_700, [1_800, 1_700, null, null]), [])).toEqual([0.5]);
    expect(stepsOf(clockOf("break", 4, 1_700), [])).toEqual([1]);
    expect(stepsOf(clockOf("full", 4, 1_700), [])).toEqual([1]);
  });
});

for (const [lead, scale] of [[0, 24], [24, 24], [25, 48], [48, 48], [49, 72], [-24, 24], [-25, 48]]) {
  test(`scale: a lead of ${lead} fits in ${scale} points`, () => {
    const side = lead < 0 ? "away" : "home", size = Math.abs(lead);
    const plays = points(
      ...Array.from({ length: Math.floor(size / 6) }, (_, i) => [side, "goal", 1, 10 + i] as [typeof side, "goal", number, number]),
      ...Array.from({ length: size % 6 }, (_, i) => [side, "behind", 1, 100 + i] as [typeof side, "behind", number, number]),
    );
    expect(footballLineOf(clockOf("playing", 1, 200), plays).scale).toBe(scale);
  });
}

test("a match moves on without its points, and never back", () => {
  const match = clockOf("playing", 2, 600, [1_800, null, null, null]);
  for (const same of [match, clockOf("playing", 2, 590), clockOf("break", 1, 1_800)]) expect(movedTo(match, same)).toBe(match);
  expect(movedTo(match, clockOf("playing", 2, 700))).toEqual({ ...match, clock: 700 });
  expect(movedTo(match, clockOf("break", 2, 1_900))).toEqual(clockOf("break", 2, 1_900, [1_800, 1_900, null, null]));
  expect(movedTo(match, clockOf("playing", 3, 10))).toEqual(clockOf("playing", 3, 10, [1_800, null, null, null])); // its break was not seen
});

// ---------- On the page ----------

test.describe("on the page", () => {
  checkConsoleAfterEachTest();
  test.use({ viewport: { width: 1440, height: 900 } });

  const path = (page: Page, sport: "football" | "basketball" = "football") => card(page, sport).locator("[data-strip] path");
  async function next(page: Page, server: LiveServer, home: Record<string, unknown>) {
    const before = server.homeReads;
    server.home = home;
    await settle(page);
    await page.clock.runFor(15_000);
    await expect.poll(() => server.homeReads).toBe(before + 1);
    await settle(page);
  }
  const later = (clock: number, totals?: ReturnType<typeof totalsOf>) => answer("live", matchOf({ score: scoreAt("playing", 3, clock, totals) }));

  test("basketball: the whole game, which ends with France 8 points ahead", async ({ page }) => {
    await openFootball(page, "none");
    await expect(path(page, "basketball")).toHaveAttribute("d", /V-8H100$/);
    await expect(card(page, "basketball").locator("rect").last()).toHaveAttribute("data-lead", "8");
    await expect(card(page, "basketball").locator("svg").last()).toHaveAttribute("viewBox", "0 -18 100 36");
    const leads = await card(page, "basketball").locator("rect").evaluateAll((all) => all.map((e) => Math.abs(Number((e as SVGElement).dataset.lead))));
    expect(Math.max(...leads)).toBeLessThanOrEqual(18);
    await expect(path(page)).toHaveCount(0); // flat
  });

  test("the lines have no text, and a screen reader skips them", async ({ page }) => {
    await openFootball(page, "live");
    await expect(page.locator("[data-strip][aria-hidden=true]")).toHaveText(["", ""]);
  });

  for (const state of ["live", "hold", "checking"] as const) {
    test(`football: the points are read once in ${state}, for the match on screen`, async ({ page }) => {
      const server = await openFootball(page, state);
      await expect(path(page)).toHaveAttribute("d", state === "checking" ? /H100$/ : /H61\.5476\d*$/);
      expect(server.playsReads).toEqual([SLUG]);
    });
  }

  for (const state of ["open", "next", "none", "down", "hold-no-score"] as const) {
    test(`football: a flat line and no read in ${state}`, async ({ page }) => {
      const server = await openFootball(page, state);
      await settle(page);
      expect(server.playsReads).toEqual([]);
      await expect(card(page, "football").locator("[data-strip]")).toBeVisible();
      await expect(path(page)).toHaveCount(0);
    });
  }

  test("the points are read again only when the totals change. The line goes on in between", async ({ page }) => {
    const server = await openFootball(page, "live");
    await next(page, server, later(1_050));
    await expect(path(page)).toHaveAttribute("d", /H62\.5$/);
    await next(page, server, later(1_260));
    await expect(path(page)).toHaveAttribute("d", /H65$/);
    expect(server.playsReads).toHaveLength(1);

    const totals = totalsOf(9, 11, 8, 9);
    server.plays = playsAnswer(scoreAt("playing", 3, 1_470, totals), [1_800, 1_800, null, null], [["home", "behind", 3, 1_470]]);
    await next(page, server, later(1_470, totals));
    await expect.poll(() => server.playsReads.length).toBe(2);
    await expect(path(page)).toHaveAttribute("d", "M0 0V0H67.5V-1H67.5");
    await next(page, server, later(1_470, totals));
    expect(server.playsReads).toHaveLength(2);
  });

  for (const reply of ["status-500", "network", { body: "{" }, { live: null }, { live: { state: {}, plays: [] } }] as const) {
    test(`the points cannot be read (${JSON.stringify(reply)}): flat, or the last line of the match`, async ({ page }) => {
      const server = await openHome(page, LIVE, { plays: reply as never });
      await expect.poll(() => server.playsReads.length).toBe(1);
      await settle(page);
      await expect(card(page, "football")).toContainText("64");
      await expect(path(page)).toHaveCount(0);

      server.plays = PLAYS.live;
      await next(page, server, later(1_000, totalsOf(9, 11, 8, 9)));
      await expect(path(page)).toHaveCount(1);
      const shown = await path(page).getAttribute("d");
      server.plays = reply as never;
      await next(page, server, later(1_100, totalsOf(10, 11, 8, 9)));
      await expect.poll(() => server.playsReads.length).toBe(3);
      await settle(page);
      await expect(path(page)).toHaveAttribute("d", shown!);

      await next(page, server, answer("live", matchOf({ id: "2027-40309", slug: "2027-03-18-a-v-b", score: scoreAt("playing", 1, 60) })));
      await expect(path(page)).toHaveCount(0); // another match
    });
  }

  for (const width of [390, 899]) {
    test(`${width} px: no line and no read, until the screen is wide`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      const server = await openFootball(page, "live");
      await next(page, server, later(1_100, totalsOf(10, 11, 8, 9)));
      await expect(card(page, "football")).toContainText("71");
      expect(server.playsReads).toEqual([]);
      await expect(card(page, "football").locator("[data-strip]")).toBeHidden();
      await page.setViewportSize({ width: 900, height: 844 });
      await expect.poll(() => server.playsReads.length).toBe(1);
      await expect(path(page)).toHaveCount(1); // the points have arrived
      await page.setViewportSize({ width, height: 844 });
      await page.setViewportSize({ width: 900, height: 844 });
      await settle(page);
      expect(server.playsReads).toHaveLength(1);
    });
  }

  test("the line stops while the last score is kept, and is flat once it is gone", async ({ page }) => {
    const server = await openFootball(page, "live");
    server.home = "status-500";
    await settle(page);
    await expect(path(page)).toHaveCount(1);
    for (let i = 0; i < 8; i++) { await page.clock.runFor(15_000); await settle(page); }
    await expect(card(page, "football")).toContainText("Unavailable");
    await expect(path(page)).toHaveCount(0);
    server.home = ANSWERS.live;
    await page.clock.runFor(15_000);
    await expect(path(page)).toHaveCount(1);
    expect(server.playsReads).toHaveLength(1);
  });
});
