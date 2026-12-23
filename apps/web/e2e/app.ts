// Shared helpers: the simulated backend, the controlled clock and the reading of the screen.
import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";

const LAST_SEQUENCE = 73, TICK_MS = 1500, SYNCED_PAUSE_MS = 15000, LOCAL_PAUSE_MS = 15000;
const LOOP_MS = LAST_SEQUENCE * TICK_MS + SYNCED_PAUSE_MS;
const SERVER_NOW = 1_800_000_000_000; // the server clock, unrelated to the clock of the page
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com"];

type Message = { action: string; [key: string]: unknown };
type Position = { loop: number; sequence: number };
type Options = {
  clockError?: number; // how far the clock of the page is from the server clock, in ms
  allowFonts?: boolean;
  /** Answers to the requests for the anchor, in order. The last one is repeated. */
  anchor?: AnchorReply[];
  /** Entry of sessionStorage when the page opens, or "refused" if the browser denies the access. */
  storage?: string;
  /** How the room receives the first connection. */
  door?: Room["door"];
};

// ---------- Console and network, checked after every test ----------

const problems: string[] = [];
const consoleTexts: string[] = []; // every message, whatever its level
const requestedUrls: string[] = [];
const tokens = new Set<string>();  // those received by the simulated room

/** To call once at the top of each test file. */
export function checkConsoleAfterEachTest() {
  test.beforeEach(() => {
    problems.length = consoleTexts.length = requestedUrls.length = 0;
    tokens.clear();
  });
  test.afterEach(async ({ page }) => {
    expect(problems).toEqual([]);
    await expectNoLive(page);
    await expectNoTokenLeak(page);
  });
}

export async function expectNoLive(page: Page) {
  expect(await page.locator("body").innerText()).not.toMatch(/\blive\b/i);
}

/** The token is only allowed in the messages to the room. */
export async function expectNoTokenLeak(page: Page) {
  const html = await page.content();
  for (const token of tokens) {
    for (const text of [html, ...consoleTexts, ...requestedUrls]) expect(text).not.toContain(token);
  }
}

const isLocal = (url: string) => new URL(url).hostname === "localhost";

function watchConsole(page: Page) {
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  page.on("request", (request) => requestedUrls.push(request.url()));
  page.on("console", (message) => {
    consoleTexts.push(message.text());
    if (message.type() !== "error" && message.type() !== "warning") return;
    const { url } = message.location();
    const isBlockedRequest = message.text().startsWith("Failed to load resource: ") && !!url && !isLocal(url);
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

// ---------- Simulated anchor ----------

const ANCHOR_FIELDS = ["baseStartedAt", "lastSequence", "tickMs", "pauseMs", "serverNow"] as const;
export type AnchorReply = "ok" | "network" | "status-500" | "unreadable" | "silent" | `without ${(typeof ANCHOR_FIELDS)[number]}`;
export const ANCHOR_FAILURES: AnchorReply[] =
  ["network", "status-500", "unreadable", ...ANCHOR_FIELDS.map((field) => `without ${field}` as const)];

const elapsed = ({ loop, sequence }: Position) => (loop - 1) * LOOP_MS + (sequence - 0.5) * TICK_MS;

/** The match is at `start` when the anchor is received, whatever the time spent before. */
async function simulateAnchor(page: Page, start: Position, replies: AnchorReply[]) {
  const headers = { "access-control-allow-origin": "*" };
  let requests = 0;
  await page.route("https://anchor.test/state", (route) => {
    const reply = replies[Math.min(requests, replies.length - 1)];
    requests += 1;
    if (reply === "silent") return;
    if (reply === "network") return route.abort();
    if (reply === "unreadable") return route.fulfill({ headers, body: "{" });
    const json: Record<string, unknown> = {
      matchId: "fra_aus_2019",
      baseStartedAt: SERVER_NOW - elapsed(start),
      lastSequence: LAST_SEQUENCE,
      tickMs: TICK_MS,
      pauseMs: SYNCED_PAUSE_MS,
      status: "playing",
      serverNow: SERVER_NOW,
    };
    if (reply.startsWith("without ")) delete json[reply.slice("without ".length)];
    return route.fulfill({ headers, json, status: reply === "status-500" ? 500 : 200 });
  });
}

// ---------- Simulated room ----------

type JoinAnswer = "joined" | "silent" | { type: string; [key: string]: unknown };

export class Room {
  /** Every message sent by the page, in order. */
  readonly received: Message[] = [];
  /** Number of connections asked by the page. */
  connections = 0;
  /** Number of connections closed by the page itself. */
  closedByPage = 0;
  /** "refused": closed at once. "stuck": neither opened nor refused, until `unblock`. */
  door: "open" | "refused" | "stuck" = "open";
  joinAnswer: JoinAnswer = "joined";
  private readonly sockets: WebSocketRoute[] = [];
  private player: string | null = null;
  private unblockDoor = () => {};

  constructor(private readonly page: Page) {}

  async start() {
    await this.page.routeWebSocket("wss://room.test", async (ws) => {
      this.connections += 1;
      this.sockets.push(ws);
      this.player = null;
      // With this handler, the page does not hear of the end of the connection it closes: see `endLate`.
      ws.onClose(() => { this.closedByPage += 1; });
      ws.onMessage((data) => this.answer(JSON.parse(String(data))));
      if (this.door === "stuck") await new Promise<void>((resolve) => { this.unblockDoor = resolve; });
      if (this.door === "refused") return ws.close();
      this.sendRoster();
    });
  }

  /** Decides what happens to the connection that is stuck, and to the next ones. */
  unblock(door: "open" | "refused") {
    this.door = door;
    this.unblockDoor();
  }

  private get players() { return this.player ? ["Zed", this.player] : ["Zed"]; }

  send(message: object | string) {
    const socket = this.sockets.at(-1);
    if (!socket) throw new Error("The page is not connected");
    socket.send(typeof message === "string" ? message : JSON.stringify(message));
  }

  sendRoster(players = this.players) { this.send({ type: "roster", players, count: players.length }); }

  sendJoined(name: string) {
    this.player = name;
    this.send({ type: "joined", name, cycleIndex: 1, seq: 1, picks: {} });
    this.sendRoster();
  }

  private answer(message: Message) {
    this.received.push(message);
    if (message.action === "join") {
      tokens.add(String(message.token));
      if (this.joinAnswer === "silent") return;
      if (this.joinAnswer !== "joined") return this.send(this.joinAnswer);
      if (message.name === "Zed") return this.send({ type: "name_taken", name: "Zed" });
      this.sendJoined(String(message.name));
    } else if (message.action === "pick" && this.player) {
      const { predictionId, choice, cycleIndex } = message;
      this.send({ type: "pick", name: this.player, predictionId, choice, cycleIndex });
    }
  }

  /** The same player joined in another tab: this one becomes a spectator. */
  replace() {
    this.player = null;
    this.send({ type: "replaced" });
  }

  /** Waits until the page has handled every message sent before, some of which leave no trace on screen. */
  async handled() {
    const mark = `Mark${this.sockets.length}x${this.marks++}`;
    this.sendRoster([...this.players, mark]);
    await expect(standingRows(this.page).filter({ hasText: mark })).toBeVisible();
    this.sendRoster();
    await expect(standingRows(this.page).filter({ hasText: mark })).toHaveCount(0);
  }
  private marks = 0;

  /** Sends picks from Zed, and returns once the page has handled them. */
  async zedPicks(...picks: { predictionId: string; choice: string; cycleIndex: number }[]) {
    for (const pick of picks) this.send({ type: "pick", name: "Zed", ...pick });
    await this.handled();
  }

  async cutConnection() { await this.sockets.at(-1)?.close(); }

  /** Tells the page, late, that a connection it has given up is closed. The first one is number 1. */
  async endLate(connection: number) { await this.sockets[connection - 1].close(); }

  get joins() { return this.received.filter((m) => m.action === "join"); }
  get picks() { return this.received.filter((m) => m.action === "pick"); }
  /** Token of the last `join`. */
  get token() { return String(this.joins.at(-1)?.token); }
}

// ---------- Probe: what the page starts, recorded inside the page ----------

type Attempt = "fetch" | "socket";
type Probe = { log: (Attempt | number)[]; banners: string[] };
declare const window: Window & typeof globalThis & { probe: Probe };

// Delays of the retries and of the time limits. The beats of the match are left out.
const PROBED_DELAYS = [2000, 4000, 5000, 8000, 10000, 15000, 60000];

/** To install after the clock and the simulated room: it wraps their functions. */
async function installProbe(page: Page) {
  await page.addInitScript((delays) => {
    const probe: Probe = { log: [], banners: [] };
    window.probe = probe;
    window.setTimeout = new Proxy(window.setTimeout, {
      apply(target, _self, args) {
        if (delays.includes(args[1])) probe.log.push(args[1]);
        return Reflect.apply(target, window, args);
      },
    });
    window.fetch = new Proxy(window.fetch, {
      apply(target, _self, args) {
        if (String(args[0]).includes("anchor.test")) probe.log.push("fetch");
        return Reflect.apply(target, window, args);
      },
    });
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(target, args) {
        probe.log.push("socket");
        return Reflect.construct(target, args);
      },
    });
    new MutationObserver(() => {
      const text = document.querySelector("[role=status]")?.parentElement?.textContent;
      if (text != null && text !== probe.banners.at(-1)) probe.banners.push(text);
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, PROBED_DELAYS);
}

/** Every text shown by the presence banner since the page was loaded, in order. */
export const bannersSeen = (page: Page) => page.evaluate(() => window.probe.banners);

export const countAttempts = (page: Page, kind: Attempt) =>
  page.evaluate((k) => window.probe.log.filter((entry) => entry === k).length, kind);

/** Checks that the next attempt starts after exactly `delay`, and that it is alone. */
export async function expectRetryAfter(page: Page, kind: Attempt, delay: number) {
  // The previous failure must have been handled. Only the anchor has a time limit equal to a
  // delay: the retry is the timer that follows the request.
  await page.waitForFunction(([k, d]) => {
    const { log } = window.probe;
    return log.at(-1) === d && (k === "socket" || log.at(-2) === "fetch");
  }, [kind, delay] as const);
  const before = await countAttempts(page, kind);
  await page.clock.runFor(delay - 1);
  expect(await countAttempts(page, kind)).toBe(before);
  await page.clock.runFor(1);
  expect(await countAttempts(page, kind)).toBe(before + 1);
}

/** Waits until the last timer started is a retry after `delay`. */
export const waitForRetryArmed = (page: Page, delay: number) =>
  page.waitForFunction((d) => window.probe.log.at(-1) === d, delay);

/** Lets the match run until the text is shown. Each beat of the local replay is armed by the previous render. */
export async function runUntilShown(page: Page, text: string) {
  await expect.poll(async () => {
    await page.clock.runFor(500);
    return page.getByText(text).first().isVisible();
  }, { intervals: [20], timeout: 15_000 }).toBe(true);
}

// ---------- Tab ----------

export async function setTabHidden(page: Page, hidden: boolean) {
  await page.evaluate((isHidden) => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => isHidden });
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (isHidden ? "hidden" : "visible") });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

export const savedPlayer = (page: Page) =>
  page.evaluate(() => JSON.parse(sessionStorage.getItem("rally.player") ?? "null"));

async function prepareStorage(page: Page, storage: string) {
  await page.addInitScript((entry) => {
    if (entry !== "refused") return sessionStorage.setItem("rally.player", entry);
    Object.defineProperty(window, "sessionStorage", { get() { throw new DOMException("Access denied", "SecurityError"); } });
  }, storage);
}

// ---------- Opening the page ----------

async function stopClock(page: Page, now: number) {
  await page.clock.install({ time: now - 1000 });
  await page.clock.pauseAt(now);
}

/** Opens the page in front of a simulated backend, and waits for nothing. */
export async function openPage(page: Page, start: Position, options: Options = {}) {
  watchConsole(page);
  await blockOutsideHosts(page, options.allowFonts ?? false);
  await stopClock(page, SERVER_NOW + (options.clockError ?? 0));
  await simulateAnchor(page, start, options.anchor ?? ["ok"]);
  const room = new Room(page);
  room.door = options.door ?? "open";
  await room.start();
  await installProbe(page);
  if (options.storage !== undefined) await prepareStorage(page, options.storage);
  await page.goto("/");
  return room;
}

/** Opens the page on the shared clock, in the middle of a sequence. */
export async function openSynced(page: Page, start: Position, options: Options = {}) {
  const room = await openPage(page, start, options);
  await expect(page.getByText(`LOOP #${start.loop} · SERVER-SYNCED`)).toBeVisible();
  await expect(page.getByText("JOIN THE GAME")).toBeVisible();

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

/** Opens the page with a backend that does not answer: the anchor fails. A WebSocket would be a problem. */
export async function openLocal(page: Page, options: Options = {}) {
  watchConsole(page);
  await blockOutsideHosts(page, options.allowFonts ?? false);
  await stopClock(page, SERVER_NOW);
  await page.route("https://anchor.test/state", (route) => route.abort());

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

/** Text of the banner, or under the form. */
export const status = (page: Page) => page.getByRole("status");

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
