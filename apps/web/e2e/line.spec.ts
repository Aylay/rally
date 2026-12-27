// The lead over time, and the track of the predictions below.
import { PREDICTIONS, SEED_EVENTS, deriveState } from "@rally/engine";
import { expect, test, type Page } from "@playwright/test";
import {
  expectRejoining, checkConsoleAfterEachTest, expectConnecting, expectFontsLoaded, expectJoined, expectScore,
  joinAsLee, line, nowLabel, openLocal, openPage, openSynced, pick, sharedLoop,
} from "./app";

checkConsoleAfterEachTest();

const at = (sequence: number, loop = 1) => ({ loop, sequence });
const SEQUENCES = SEED_EVENTS.map((event) => event.sequence);
const SAVED = JSON.stringify({ name: "Lee", token: "0b5f1c52-6b0e-4c0f-9a57-3f1f0f6f5d11" });

const leadAt = (sequence: number) => {
  const { team_fra = 0, team_aus = 0 } = deriveState(SEED_EVENTS, sequence).scoreByTeam;
  return team_fra - team_aus;
};

/** The ends of the quarters, in sequences: 0, 25, 50, 75 and 100% of the width. */
const QUARTER_ENDS = [0, 16, 31, 52, 73];

/** The end of a sequence, as a share of the width. */
function shareAt(sequence: number) {
  const quarter = QUARTER_ENDS.findIndex((end) => sequence <= end) || 1;
  const start = QUARTER_ENDS[quarter - 1], end = QUARTER_ENDS[quarter];
  return (quarter - 1 + (sequence - start) / (end - start)) / 4;
}

/** The sequence that ends at this position, in px. It throws when there is none. */
function sequenceAt(x: number, width: number, tolerance: number) {
  const found = [0, ...SEQUENCES].filter((sequence) => Math.abs(shareAt(sequence) * width - x) <= tolerance);
  if (found.length !== 1) throw new Error(`${x} px of ${width}: ${found.length} sequences end there`);
  return found[0];
}

const lock = (page: Page) => line(page).locator("[data-lock]");

/** The line shows this sequence, and nothing moves any more. */
async function expectAt(page: Page, sequence: number) {
  await expect(line(page).locator(`[data-now="${sequence}"]`)).toBeVisible();
  await page.evaluate(() => Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {}))));
}

/** The columns, measured: the lead in points, above zero for France, and the edges in sequences. */
async function columnsOf(page: Page) {
  const columns = await line(page).locator("[data-lead]").evaluateAll((elements) => elements.map((e) => {
    const zone = e.parentElement!.getBoundingClientRect(), box = e.getBoundingClientRect();
    const zero = zone.top + zone.height / 2, point = zone.height / 32;
    const above = (zero - box.top) / point, below = (box.bottom - zero) / point;
    return {
      left: box.left - zone.left, right: box.right - zone.left, width: zone.width,
      lead: Math.round((above > below ? above : -below) * 100) / 100,
      base: Math.round(Math.min(above, below)) + 0, // what goes past zero, on the other side
    };
  }));
  return columns.map(({ left, right, width, lead, base }) =>
    ({ sequence: sequenceAt(right, width, 1), start: sequenceAt(left, width, 1), lead, base }));
}

const expectedColumns = (upTo: number) => SEQUENCES.filter((s) => s <= upTo && leadAt(s) !== 0)
  .map((s) => ({ sequence: s, start: s - 1, lead: leadAt(s), base: 0 }));

/** The outline, measured, as the lead after each sequence. */
async function outlineOf(page: Page) {
  const { points, width } = await line(page).locator("[data-now]").evaluate((now) => {
    const zone = now.parentElement!.getBoundingClientRect();
    const path = now.parentElement!.querySelector<SVGPathElement>(":scope > svg path")!, matrix = path.getScreenCTM()!;
    const points = [...path.getAttribute("d")!.matchAll(/V(-?\d+)H([\d.]+)/g)]
      .map(([, y, x]) => ({ x: Number(x) * matrix.a + matrix.e - zone.left, lead: -Number(y) + 0 }));
    return { points, width: zone.width };
  });
  return points.map(({ x, lead }) => [sequenceAt(x, width, .1), lead]);
}

test.describe("lead", () => {
  test("one column per event where a team leads, down to 15 points below zero", async ({ page }) => {
    const { jumpTo } = await openSynced(page, at(38));
    await expectAt(page, 38);
    const columns = await columnsOf(page);
    expect(columns).toEqual(expectedColumns(38));
    expect(columns).toHaveLength(36); // no lead at 1 and 2
    expect(columns.at(-1)).toMatchObject({ sequence: 38, lead: -15 });

    await jumpTo(at(55));
    await expectAt(page, 55);
    const level = await columnsOf(page);
    expect(level).toEqual(expectedColumns(55));
    expect(level.map(({ sequence }) => sequence)).not.toContain(55);

    await jumpTo(at(73));
    await expectAt(page, 73);
    expect(await columnsOf(page)).toEqual(expectedColumns(73));
    expect(await outlineOf(page)).toEqual(SEQUENCES.map((s) => [s, leadAt(s)]));
  });

  test("each team has its colour, on its side", async ({ page }) => {
    await openSynced(page, at(73));
    for (const [sequence, name] of [[38, "--aus"], [73, "--fra"]] as const) {
      const [color, expected] = await line(page).locator(`[data-sequence="${sequence}"]`).evaluate((e, variable) => {
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.color = `var(${variable})`;
        const colors = [getComputedStyle(e).backgroundColor, getComputedStyle(probe).color];
        probe.remove();
        return colors;
      }, name);
      expect(color).toBe(expected);
    }
  });

  test("nothing after the current moment", async ({ page }) => {
    const { jumpTo } = await openSynced(page, at(6));
    for (const sequence of [6, 38, 60]) {
      if (sequence > 6) await jumpTo(at(sequence));
      await expectAt(page, sequence);
      const now = shareAt(sequence) * page.viewportSize()!.width;
      const rights = await line(page).locator("[data-lead], [data-now] ~ svg path, svg path[d^=M0]")
        .evaluateAll((drawn) => drawn.map((e) => e.getBoundingClientRect().right));
      expect(rights.length).toBeGreaterThan(1);
      expect(Math.max(...rights)).toBeLessThanOrEqual(now + 1);
      expect((await outlineOf(page)).at(-1)).toEqual([sequence, leadAt(sequence)]);
    }
  });
});

for (const width of [390, 1440]) {
  test.describe(`positions at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });
    test("the line and the track are on the same scale", async ({ page }) => {
      const { jumpTo } = await openSynced(page, at(1));
      const x = (sequence: number) => shareAt(sequence) * width;
      const boxOf = async (selector: string) => {
        const box = await line(page).locator(selector).boundingBox();
        if (!box) throw new Error(`${selector} is not displayed`);
        return { left: box.x, center: box.x + box.width / 2, right: box.x + box.width };
      };
      const expectNear = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(1);

      for (const [period, first] of [[2, 17], [3, 32], [4, 53]]) {
        expectNear((await boxOf(`[data-quarter="${period}"]`)).left, x(first - 1));
      }
      expectNear((await boxOf('[data-quarter="3"]')).left, width / 2); // half time
      for (const { id, openAtSequence, lockAtSequence, resolveAtSequence } of PREDICTIONS) {
        const box = await boxOf(`[data-window=${id}]`), closed = await boxOf(`[data-closed=${id}]`);
        expectNear(box.left, x(openAtSequence - 1));
        expectNear(box.right, x(resolveAtSequence));
        expectNear(closed.left, x(lockAtSequence - 1));
        expectNear(closed.right, x(resolveAtSequence));

        await jumpTo(at(openAtSequence));
        await expectAt(page, openAtSequence);
        const { center } = await boxOf("[data-lock]");
        expectNear(center, x(lockAtSequence - 1));
        expectNear(center, closed.left);
      }
      for (const [loop, sequences] of [[2, [1, 6, 16, 17, 31, 38, 60, 72]]] as const) {
        for (const sequence of sequences) {
          await jumpTo(at(sequence, loop));
          await expectAt(page, sequence);
          const { center } = await boxOf("[data-now]");
          expectNear(center, x(sequence));
          if (sequence === 31) expectNear(center, width / 2); // half time
        }
      }
      await jumpTo(at(73, 2));
      await expectAt(page, 73);
      const { left, right } = await boxOf("[data-now]"); // at the edge, and whole
      expect(right).toBeLessThanOrEqual(width);
      expect(left).toBeGreaterThanOrEqual(width - 4);
    });
  });
}

test.describe("closing of the picks", () => {
  test("its mark shows only while a prediction is open", async ({ page }) => {
    const { jumpTo, jumpToBreak } = await openSynced(page, at(2));
    await expectAt(page, 2);
    await expect(lock(page)).toHaveCount(0);
    for (const [sequence, count] of [[3, 1], [10, 1], [11, 0], [17, 1], [23, 1], [24, 0], [32, 1], [59, 1], [60, 0]]) {
      await jumpTo(at(sequence));
      await expectAt(page, sequence);
      await expect(lock(page)).toHaveCount(count);
    }
    await jumpToBreak(1);
    await expect(lock(page)).toHaveCount(0);
  });

  test("its words from 900 px, its padlock alone below", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await openSynced(page, at(6));
    const words = lock(page).getByText("Picks close", { exact: true });
    await expect(words).toBeVisible();
    await page.setViewportSize({ width: 899, height: 900 });
    await expect(words).toBeHidden();
    await expect(lock(page).locator("svg")).toBeVisible();
  });
});

/** The marks of the three windows, in order. null: none. */
const marksOf = (page: Page) => line(page).locator("[data-window]").evaluateAll((windows) =>
  windows.map((e) => e.querySelector("[data-mark]")?.getAttribute("data-mark") ?? null));
const expectMarks = (page: Page, marks: (string | null)[]) => expect.poll(() => marksOf(page)).toEqual(marks);

test.describe("track", () => {
  for (const isPlayer of [true, false]) {
    test(`a check, a cross and a dash, for a ${isPlayer ? "player" : "visitor"}`, async ({ page }) => {
      const { jumpTo } = await openSynced(page, at(5));
      if (isPlayer) await joinAsLee(page);
      await pick(page, "Australia");
      await expectMarks(page, [null, null, null]);
      await jumpTo(at(15));
      await expectAt(page, 15);
      await expectMarks(page, [null, null, null]);
      await jumpTo(at(16));
      await expectMarks(page, ["correct", null, null]);
      await jumpTo(at(18));
      await pick(page, "Fournier");
      await jumpTo(at(30));
      await expectAt(page, 30);
      await expectMarks(page, ["correct", null, null]);
      await jumpTo(at(31));
      await expectMarks(page, ["correct", "missed", null]);
      await jumpTo(at(71));
      await expectAt(page, 71);
      await expectMarks(page, ["correct", "missed", null]);
      await jumpTo(at(72));
      await expectMarks(page, ["correct", "missed", "none"]);
      await jumpTo(at(1, 2));
      await expect(sharedLoop(page, 2)).toBeVisible();
      await expectMarks(page, [null, null, null]);
    });
  }

  test("a dot until the server gives my picks back, then the real marks", async ({ page }) => {
    const room = await openPage(page, at(36), { door: "stuck", storage: SAVED });
    room.savedPicks = { pred_q1_leader: "team_aus" };
    await expectRejoining(page);
    await expectMarks(page, ["unknown", "unknown", null]);
    room.unblock("open");
    await expectJoined(page);
    await expectMarks(page, ["correct", "none", null]);
  });

  test("the name stands out while its prediction is not resolved", async ({ page }) => {
    const { jumpTo } = await openSynced(page, at(2));
    const INK = "rgb(13, 27, 22)", INK_2 = "rgb(70, 85, 78)";
    const expectColors = (colors: string[]) => expect.poll(() => line(page).locator("[data-window]")
      .evaluateAll((windows) => windows.map((e) => getComputedStyle(e).color))).toEqual(colors);
    await expect(line(page).locator("[data-window]")).toHaveText(["Q1 leader", "Top scorer", "Bronze medal"]);
    await expectColors([INK_2, INK_2, INK_2]);
    for (const [sequence, colors] of [[3, [INK, INK_2, INK_2]], [15, [INK, INK_2, INK_2]], [16, [INK_2, INK_2, INK_2]],
      [24, [INK_2, INK, INK_2]], [60, [INK_2, INK_2, INK]], [72, [INK_2, INK_2, INK_2]]] as const) {
      await jumpTo(at(sequence));
      await expectColors([...colors]);
    }
  });
});

test.describe("sentence", () => {
  const sentence = (page: Page) => line(page).getByRole("paragraph");

  test("one per situation, the only thing that is read, and never announced", async ({ page }) => {
    const { jumpTo, jumpToBreak } = await openSynced(page, at(1));
    await expect(sentence(page)).toHaveText("Scores level in Q1, 10:00 left.");
    for (const [sequence, text] of [
      [6, "Australia lead by 1 in Q1, 07:13 left."],
      [16, "Australia lead by 5 at the end of Q1."],
      [17, "Australia lead by 5 in Q2, 10:00 left."],
      [55, "Scores level in Q4, 09:01 left."],
      [57, "France lead by 4 in Q4, 08:03 left."],
      [72, "France lead by 8 at the end of Q4."],
      [73, "France lead by 8 at the end of Q4."],
    ] as const) {
      await jumpTo(at(sequence));
      await expect(sentence(page)).toHaveText(text);
    }
    await jumpToBreak(1);
    await expect(sentence(page)).toHaveText("Full time. France beat Australia, 67 to 59.");
    await expect(line(page)).toMatchAriaSnapshot(`
      - region "Lead over time":
        - /children: equal
        - paragraph: Full time. France beat Australia, 67 to 59.
    `);
    await expect(line(page).locator("[role=status], [aria-live]")).toHaveCount(0);
  });

  test("at the start of the local replay", async ({ page }) => {
    await openLocal(page);
    await expect(sentence(page)).toHaveText("Scores level in Q1, 10:00 left.");
  });
});

/** What is wrong with the texts on screen: they touch, they are cut, or a quarter is hidden for nothing. */
const textProblemsIn = (page: Page) => line(page).evaluate((zone) => {
  const isShown = (e: Element) => getComputedStyle(e).visibility === "visible" && e.getBoundingClientRect().width > 0;
  const boxOf = (e: Element) => {
    const { left, right, top, bottom } = e.getBoundingClientRect();
    return { name: e.textContent!, left, right, top, bottom };
  };
  const textOf = (e: Element) => {
    const range = document.createRange();
    range.selectNodeContents(e);
    const { left, right, top, bottom } = range.getBoundingClientRect();
    return { name: e.textContent!, left, right, top, bottom };
  };
  type Box = ReturnType<typeof boxOf>;
  const touch = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  const [drawing, track] = [...zone.querySelectorAll(":scope > div")];
  const now = boxOf(drawing.querySelector("[data-now] > span")!);
  const quarters = [...drawing.querySelectorAll("[data-quarter] > span")];
  const others = [...quarters.filter(isShown), ...drawing.querySelectorAll(":scope > span, [data-lock] > span")];
  const texts = [now, ...others.map(textOf)];
  const problems = texts.flatMap((a, i) => texts.slice(i + 1).filter((b) => touch(a, b)).map((b) => `${a.name} / ${b.name}`));
  problems.push(...texts.filter((t) => t.left < 0 || t.right > innerWidth).map((t) => `off screen: ${t.name}`));
  problems.push(...quarters.filter((e) => !isShown(e)).map(textOf)
    .filter((q) => !touch({ ...now, left: now.left - 7, right: now.right + 7 }, q)).map((q) => `hidden for nothing: ${q.name}`));

  for (const e of track.querySelectorAll("[data-window]")) {
    const name = textOf(e.querySelector("span")!), box = boxOf(e), mark = e.querySelector("[data-mark]");
    if (name.right > (mark ? boxOf(mark).left : box.right)) problems.push(`track: ${name.name}`);
    if (mark && boxOf(mark).right > box.right) problems.push(`track, mark out: ${name.name}`);
    if (name.top < box.top || name.bottom > box.bottom) problems.push(`track, cut: ${name.name}`);
  }
  return { count: texts.length, problems };
});

for (const width of [360, 390, 899, 900, 1440]) {
  test.describe(`texts at ${width} px`, () => {
    // Every sequence at rest: without the movements, there is nothing to wait for.
    test.use({ viewport: { width, height: 844 }, contextOptions: { reducedMotion: "reduce" } });
    for (const [label, players] of [["50 playing", Array.from({ length: 50 }, (_, i) => `P${i}`)], ["Now", []]] as const) {
      test(`"${label}": none touches another nor is cut, at every sequence`, async ({ page }) => {
        const { room, jumpTo } = await openSynced(page, at(1));
        await expectFontsLoaded(page);
        room.sendRoster([...players]);
        const found: string[] = [];
        for (const sequence of SEQUENCES) {
          if (sequence > 1) await jumpTo(at(sequence));
          await expect(line(page).locator(`[data-now="${sequence}"]`)).toHaveText(label);
          const { count, problems } = await textProblemsIn(page);
          expect(count).toBeGreaterThanOrEqual(5);
          found.push(...problems.map((problem) => `${sequence}: ${problem}`));
        }
        expect(found).toEqual([]);
      });
    }
  });
}

test.describe("movement", () => {
  /** Records what starts to move in the zone, from the opening of the page. A text that comes back does not move. */
  async function watchMovements(page: Page) {
    await page.addInitScript(() => {
      const moved: string[] = [];
      Object.assign(window, { moved });
      const record = (e: Event, what: string) => {
        const target = e.target as Element;
        if (what === "visibility" || !target.closest('section[aria-label="Lead over time"]')) return;
        moved.push(target.matches("[data-now]") ? `now: ${what}` : `column ${target.getAttribute("data-sequence")}`);
      };
      document.addEventListener("animationstart", (e) => record(e, "animation"), true);
      document.addEventListener("transitionrun", (e) => record(e, e.propertyName), true);
    });
  }
  /** What has moved, once the movements of the last render have had the time to start. */
  const movedOn = (page: Page) => page.evaluate(async () => {
    // Real time: the timers of the page belong to the clock of the test.
    for (let i = 0; i < 2; i++) await document.body.animate([], 20).finished;
    await Promise.all(document.getAnimations().map((animation) => animation.finished.catch(() => {})));
    return (window as unknown as { moved: string[] }).moved.sort();
  });

  test("none when the page opens, one step with a new event", async ({ page }) => {
    await watchMovements(page);
    const { jumpTo, run } = await openSynced(page, at(4)); // the local replay gives way to the shared clock
    await expectAt(page, 4);
    expect(await movedOn(page)).toEqual([]);
    await jumpTo(at(5));
    await expect(line(page).locator('[data-now="5"]')).toHaveCSS("transition-duration", "0.32s");
    const column = line(page).locator('[data-sequence="5"]');
    await expect(column).toHaveCSS("animation-duration", "0.32s");
    await expect(column).toHaveCSS("animation-timing-function", "cubic-bezier(0.2, 0.8, 0.2, 1)");
    expect(await movedOn(page)).toEqual(["column 5", "now: left"]);
    await run(700); // the same event
    expect(await movedOn(page)).toEqual(["column 5", "now: left"]);
  });

  test("none when the shared clock is one event ahead of the local replay", async ({ page }) => {
    await watchMovements(page);
    await openSynced(page, at(1));
    await expectAt(page, 1);
    expect(await movedOn(page)).toEqual([]);
  });

  test("none when a tab catches up with the match", async ({ page }) => {
    await watchMovements(page);
    const { jumpTo } = await openSynced(page, at(4));
    await jumpTo(at(53));
    await expectAt(page, 53);
    expect(await movedOn(page)).toEqual([]);
  });

  test("none with a new loop, whatever its first event on screen", async ({ page }) => {
    await watchMovements(page);
    const { jumpTo, jumpToBreak } = await openSynced(page, at(4));
    await jumpTo(at(5, 2)); // one event further, a loop later
    await expect(sharedLoop(page, 2)).toBeVisible();
    await expectAt(page, 5);
    expect(await movedOn(page)).toEqual([]);
    await jumpToBreak(2);
    await jumpTo(at(1, 3));
    await expect(sharedLoop(page, 3)).toBeVisible();
    await expectAt(page, 1);
    expect(await movedOn(page)).toEqual([]);
  });

  test("none with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await watchMovements(page);
    const { jumpTo } = await openSynced(page, at(4));
    await jumpTo(at(5));
    await expectScore(page, 2, 5);
    await expectAt(page, 5);
    expect(await movedOn(page)).toEqual([]);
  });
});

test("while connecting, the label is the neutral one and nothing is unknown", async ({ page }) => {
  await openPage(page, at(36), { door: "stuck" });
  await expectConnecting(page);
  await expect(nowLabel(page)).toHaveText("Now");
  await expectMarks(page, ["none", "none", null]);
});
