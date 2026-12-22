// Shared helpers: the simulated backend, the controlled clock and the reading of the screen.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";

const LAST_SEQUENCE = 73, TICK_MS = 1500, SYNCED_PAUSE_MS = 15000, LOCAL_PAUSE_MS = 5000;
const LOOP_MS = LAST_SEQUENCE * TICK_MS + SYNCED_PAUSE_MS;
const SERVER_NOW = 1_800_000_000_000; // the server clock, unrelated to the clock of the page
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

type Message = { action: string; [key: string]: unknown };
type Position = { loop: number; sequence: number };
type Options = {
  clockError?: number; // how far the clock of the page is from the server clock, in ms
  allowFonts?: boolean;
};

// ---------- Console and network, checked after every test ----------

const problems: string[] = [];

/** To call once at the top of each test file. */
export function checkConsoleAfterEachTest() {
  test.beforeEach(() => { problems.length = 0; });
  test.afterEach(() => { expect(problems).toEqual([]); });
}

const isLocal = (url: string) => new URL(url).hostname === "localhost";

function watchConsole(page: Page) {
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() !== "error" && message.type() !== "warning") return;
    const { url } = message.location();
    const isBlockedRequest = message.text().startsWith("Failed to load resource: net::ERR_") && !!url && !isLocal(url);
    if (!isBlockedRequest) problems.push(`${message.type()}: ${message.text()}`);
  });
}

async function blockOutsideHosts(page: Page, allowFonts: boolean) {
  await page.route((url) => url.hostname !== "localhost", (route) => {
    const { hostname } = new URL(route.request().url());
    if (allowFonts && FONT_HOSTS.includes(hostname)) return route.continue();
    if (!FONT_HOSTS.includes(hostname)) problems.push(`unexpected request to ${hostname}`);
    return route.abort();
  });
  await page.routeWebSocket((url) => url.hostname !== "localhost", (ws) => {
    problems.push(`unexpected WebSocket to ${ws.url()}`);
    return ws.close();
  });
}

// ---------- Simulated room ----------

export class Room {
  /** Every message sent by the page, in order. */
  readonly received: Message[] = [];
  /** Number of connections opened since the page was loaded. */
  connections = 0;
  private socket: WebSocketRoute | null = null;
  private player: string | null = null;

  constructor(private readonly page: Page) {}

  async start() {
    await this.page.routeWebSocket("wss://room.test", (ws) => {
      this.connections += 1;
      this.socket = ws;
      ws.onMessage((data) => this.answer(JSON.parse(String(data))));
      this.sendRoster();
    });
  }

  private get players() { return this.player ? ["Zed", this.player] : ["Zed"]; }

  private send(message: object) {
    if (!this.socket) throw new Error("The page is not connected");
    this.socket.send(JSON.stringify(message));
  }

  private sendRoster(players = this.players) { this.send({ type: "roster", players }); }

  private answer(message: Message) {
    this.received.push(message);
    if (message.action === "join") {
      if (message.name === "Zed") return this.send({ type: "name_taken" });
      this.player = String(message.name);
      this.sendRoster();
    } else if (message.action === "pick" && this.player) {
      const { predictionId, choice, cycleIndex } = message;
      this.send({ type: "pick", name: this.player, predictionId, choice, cycleIndex });
    }
  }

  /** Sends picks from Zed, and returns once the page has handled them. */
  async zedPicks(...picks: { predictionId: string; choice: string; cycleIndex: number }[]) {
    for (const pick of picks) this.send({ type: "pick", name: "Zed", ...pick });
    // An ignored pick leaves no trace on screen. Messages are handled in order, so a visitor
    // who comes and goes proves that the picks sent before have been handled.
    this.sendRoster([...this.players, "Kim"]);
    await expect(this.page.getByText(`${this.players.length + 1} WATCHING`)).toBeVisible();
    this.sendRoster();
    await expect(this.page.getByText(`${this.players.length} WATCHING`)).toBeVisible();
  }

  async cutConnection() {
    this.player = null;
    await this.socket?.close();
  }

  get joins() { return this.received.filter((m) => m.action === "join"); }
  get picks() { return this.received.filter((m) => m.action === "pick"); }
}

// ---------- Opening the page ----------

async function stopClock(page: Page, now: number) {
  await page.clock.install({ time: now - 1000 });
  await page.clock.pauseAt(now);
}

/** Opens the page on the shared clock, in the middle of a sequence. */
export async function openSynced(page: Page, start: Position, options: Options = {}) {
  watchConsole(page);
  await blockOutsideHosts(page, options.allowFonts ?? false);
  await stopClock(page, SERVER_NOW + (options.clockError ?? 0));

  const elapsed = ({ loop, sequence }: Position) => (loop - 1) * LOOP_MS + (sequence - 0.5) * TICK_MS;
  await page.route("https://anchor.test/state", (route) => route.fulfill({
    headers: { "access-control-allow-origin": "*" },
    json: {
      matchId: "fra_aus_2019",
      baseStartedAt: SERVER_NOW - elapsed(start),
      lastSequence: LAST_SEQUENCE,
      tickMs: TICK_MS,
      pauseMs: SYNCED_PAUSE_MS,
      status: "playing",
      serverNow: SERVER_NOW,
    },
  }));
  const room = new Room(page);
  await room.start();

  await page.goto("/");
  await expect(page.getByText(`LOOP #${start.loop} · SERVER-SYNCED`)).toBeVisible();
  await expect(page.getByText("JOIN THE LIVE GAME")).toBeVisible();

  let now = elapsed(start);
  return {
    room,
    /** Jumps straight to the middle of a sequence, like a tab that was suspended. */
    async jumpTo(position: Position) {
      const target = elapsed(position);
      await page.clock.fastForward(target - now);
      now = target;
    },
    /** Jumps to the break that follows the last sequence of a loop. */
    async jumpToBreak(loop: number) {
      const target = elapsed({ loop, sequence: LAST_SEQUENCE + 1 });
      await page.clock.fastForward(target - now);
      now = target;
      await expect(page.getByText("BREAK", { exact: true })).toBeVisible();
    },
  };
}

/** Opens the page with a backend that does not answer: the anchor fails and the socket closes. */
export async function openLocal(page: Page, options: Options = {}) {
  watchConsole(page);
  await blockOutsideHosts(page, options.allowFonts ?? false);
  await stopClock(page, SERVER_NOW);
  await page.route("https://anchor.test/state", (route) => route.abort());
  await page.routeWebSocket("wss://room.test", (ws) => ws.close());

  // Each beat of the local replay is armed by the previous render, and two sequences can look
  // the same on screen. Counting the armed beats tells when the next one is ready to run.
  await page.addInitScript((delays) => {
    const counter = window as unknown as { armedBeats: number };
    counter.armedBeats = 0;
    window.setTimeout = new Proxy(window.setTimeout, {
      apply(target, _self, args) {
        if (delays.includes(args[1])) counter.armedBeats += 1;
        return Reflect.apply(target, window, args);
      },
    });
  }, [TICK_MS, LOCAL_PAUSE_MS]);

  let beats = 0;
  const nextBeatArmed = () =>
    page.waitForFunction((n) => (window as unknown as { armedBeats: number }).armedBeats > n, beats);
  const beat = async (delay: number) => {
    beats += 1;
    await page.clock.runFor(delay);
    await nextBeatArmed();
  };

  await page.goto("/");
  await nextBeatArmed();

  let sequence = 0;
  return {
    async playTo(target: number) {
      for (; sequence < target; sequence++) await beat(TICK_MS);
    },
    /** From the last sequence to the break. */
    async playToBreak() { await beat(TICK_MS); },
    /** From the break to the start of the next loop. */
    async playToNextLoop() { await beat(LOCAL_PAUSE_MS); sequence = 0; },
  };
}

// ---------- Player actions ----------

export async function submitName(page: Page, name: string) {
  await page.getByPlaceholder("your name").fill(name);
  await page.getByRole("button", { name: "Join" }).click();
}

export async function joinAsLee(page: Page) {
  await submitName(page, "Lee");
  await expect(page.getByText("2 WATCHING")).toBeVisible();
}

export const option = (page: Page, name: string) => page.getByRole("button", { name });

export async function pick(page: Page, name: string) {
  await option(page, name).click();
  await expect(option(page, name)).toContainText("✓");
}

// ---------- Reading the screen ----------

/** Pattern on the displayed text, where a space matches any white space or line break. */
const shown = (pattern: string) => new RegExp(pattern.replaceAll(" ", "\\s+"));

export async function expectScore(page: Page, france: number, australia: number) {
  await expect(page.locator("section").first())
    .toHaveText(shown(`^France ${france} Q\\d \\d\\d:\\d\\d Australia ${australia} `), { useInnerText: true });
}

export const expectPoints = (page: Page, points: number) =>
  expect(page.getByText(`${points} PTS`, { exact: true })).toBeVisible();

const standingRows = (page: Page) =>
  page.locator("section").filter({ hasText: "STANDINGS · THIS LOOP" }).locator("> div:last-child > div");

const BOT_NAMES = ["Chalk", "Flip", "Rebel"];

/** Checks the whole leaderboard: "rank name points" for each row, in order. */
export async function expectStandings(page: Page, rows: string[]) {
  await expect(standingRows(page)).toHaveText(rows.map((row) => {
    const [rank, name, points] = row.split(" ");
    const label = BOT_NAMES.includes(name) ? `🤖 CPU · ${name}` : `🧑 ${name}`;
    return shown(`^${rank} ${label}( \\(you\\))? \\S+ ${points}$`);
  }), { useInnerText: true });
}

export const HIDDEN = "…";

/** Checks the pick displayed on the row of each player. */
export async function expectPicks(page: Page, picks: Record<string, string>) {
  await expect(standingRows(page)).toHaveCount(Object.keys(picks).length);
  for (const [name, choice] of Object.entries(picks)) {
    await expect(standingRows(page).filter({ hasText: name }))
      .toHaveText(shown(` ${name}( \\(you\\))? ${choice} \\d+$`), { useInnerText: true });
  }
}
