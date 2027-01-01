// Shared helpers: the simulated backend, the controlled clock and the reading of the screen.
import AxeBuilder from "@axe-core/playwright";
import {
  PREDICTIONS, SEED_EVENTS, completeFeed, computeStandings, deriveClock, feedIdOf, feedOf, lifecycle, loopMsOf, sequenceStartOf,
  type ClockTiming, type FeedMessage, type FeedSend, type MatchSource,
} from "@rally/engine";
import { expect, test, type Locator, type Page, type WebSocketRoute } from "@playwright/test";
import { CAMPAIGN_PATH, FOOTBALL_PATH, GAME_PATH, HOME_PATH, matchPathOf } from "../app/paths";

/** The durations of the simulated anchor, which are also those of the local replay. */
export const TIMING = { lastSequence: 73, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 15_000 } satisfies ClockTiming;
const { lastSequence: LAST_SEQUENCE, tickMs: TICK_MS } = TIMING;
export const SERVER_NOW = 1_800_000_000_000; // the server clock, unrelated to the clock of the page

const BOT_NAMES = ["Chalk", "Flip", "Rebel"];

type Message = { action: string; [key: string]: unknown };
type Position = { loop: number; sequence: number };
type Options = {
  clockError?: number; // how far the clock of the page is from the server clock, in ms
  /** Answers to the requests for the anchor, in order. The last one is repeated. */
  anchor?: AnchorReply[];
  /** The half-time of the anchor: 15 seconds by default. 0, or "missing" for an anchor without the field: none. */
  halfTimeMs?: number | "missing";
  /** Entry of sessionStorage when the page opens, or "refused" if the browser denies the access. */
  storage?: string;
  /** How the room receives the first connection. */
  door?: Room["door"];
  /** The switch of the feed in the anchor, sent as it is. Missing by default. `true`: the room plays the feed. */
  isFeedOn?: unknown;
  /** When the server gets each message of the feed: see `Room.feedDelay`. */
  feedDelay?: Room["feedDelay"];
  /** When the page opens, in ms since the start of the loop. By default, half an event after the start of the sequence. */
  openedAt?: number;
  /** What Math.random gives, always. 0 by default. */
  random?: number;
};

/** The time from the start of a sequence to the start of a later one. */
export const msBetween = (from: number, to: number) => sequenceStartOf(TIMING, to) - sequenceStartOf(TIMING, from);
export const durationOf = (sequence: number) => msBetween(sequence, sequence + 1);

// ---------- Console and network, checked after every test ----------

const problems: string[] = [];
const consoleTexts: string[] = []; // every message, whatever its level
const requestedUrls: string[] = [];
let answeredStatus: string | null = null; // of football, in the last answer about the match of the moment
const tokens = new Set<string>();  // those received by the simulated rooms
/** From now on, this token may only be in the messages to a room. */
export const watchToken = (token: string) => tokens.add(token);

/** To call once at the top of each test file. */
export function checkConsoleAfterEachTest() {
  test.beforeEach(() => {
    problems.length = consoleTexts.length = requestedUrls.length = 0;
    tokens.clear();
    answeredStatus = null;
  });
  test.afterEach(async ({ page }) => {
    expect(problems).toEqual([]);
    await expectNoLive(page);
    await expectNoBrace(page);
    await expectNoTokenLeak(page);
  });
}

/** The one sentence of the page of the campaign that says the word, to tell what its numbers leave out. */
const CAMPAIGN_SCOPE = "These numbers cover every simulated basketball game on Rally. Live matches have no sponsor and are never counted.";

/**
 * Nothing on the page claims to be live. Two exact exceptions: the sentence above, on its page, and the label of
 * the football card, or of the header of the football page and of the page of a match, while the last answer says that
 * a match is being played.
 */
export async function expectNoLive(page: Page) {
  let shownText = await page.locator("body").innerText();
  const { pathname } = new URL(page.url());
  if (pathname === CAMPAIGN_PATH) shownText = shownText.replace(CAMPAIGN_SCOPE, "");
  const label = pathname.startsWith(`${FOOTBALL_PATH}/`) ? "header [data-chip]"
    : { [HOME_PATH]: "[data-sport=football] [data-chip]", [FOOTBALL_PATH]: "header [data-chip]" }[pathname];
  if (label && answeredStatus === "live" && await page.locator(label).innerText() === "Live") {
    shownText = shownText.replace(/^Live$/m, "");
  }
  expect(shownText).not.toMatch(/\blive\b/i);
}

/** Every variable of a text has been filled. */
async function expectNoBrace(page: Page) {
  expect(await page.locator("body").innerText()).not.toMatch(/[{}]/);
}

/** What an address must not hold is also looked for in the one of a room. */
export const watchUrl = (url: string) => requestedUrls.push(url);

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

/** The hosts of every request made since the start of the test. */
export const requestedHosts = () => new Set(requestedUrls.map((url) => new URL(url).hostname));

async function blockOutsideHosts(page: Page) {
  await page.route((url) => url.hostname !== "localhost", (route) => {
    const { hostname } = new URL(route.request().url());
    problems.push(`unexpected request to ${hostname}`);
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

/** The highest value that Math.random can give. */
export const MAX_RANDOM = 1 - 2 ** -53;

const timingOf = ({ halfTimeMs = TIMING.halfTimeMs }: Options): ClockTiming =>
  ({ ...TIMING, halfTimeMs: halfTimeMs === "missing" ? undefined : halfTimeMs });

/** Half an event after the start of the sequence. Past the last one, it is in the break. */
const elapsed = (timing: ClockTiming, { loop, sequence }: Position) =>
  (loop - 1) * loopMsOf(timing) + sequenceStartOf(timing, sequence) + TICK_MS / 2;

/** The time since the start of the first loop when the page opens. */
const openingOf = (timing: ClockTiming, start: Position, { openedAt }: Options) =>
  (openedAt === undefined ? elapsed(timing, start) : (start.loop - 1) * loopMsOf(timing) + openedAt);

function positionAt(timing: ClockTiming, ms: number): Position {
  const { cycleIndex, seq } = deriveClock({ ...timing, baseStartedAt: 0 }, ms);
  return { loop: cycleIndex, sequence: seq };
}

/** The first loop has started `startMs` before the moment when the anchor is received, whatever the time spent before. */
async function simulateAnchor(page: Page, startMs: number, timing: ClockTiming, replies: AnchorReply[], isFeedOn: unknown) {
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
      baseStartedAt: SERVER_NOW - startMs,
      ...timing, // an undefined half-time is not sent
      status: "playing",
      isFeedOn, // an undefined switch neither
      serverNow: SERVER_NOW,
    };
    if (reply.startsWith("without ")) delete json[reply.slice("without ".length)];
    return route.fulfill({ headers, json, status: reply === "status-500" ? 500 : 200 });
  });
}

// ---------- Simulated numbers of the campaign ----------

export type Day = { day: string; views: number; players: number; entries: number; correct: number };
/** `days`: a valid answer. `body`: any other one, as text. */
export type StatsReply = { days: unknown[] } | { body: string } | "network" | "status-500" | "silent";

/** Gives the number of requests received. */
export async function simulateStats(page: Page, reply: StatsReply) {
  const headers = { "access-control-allow-origin": "*" };
  let requests = 0;
  await page.route("https://stats.test/", (route) => {
    requests += 1;
    if (reply === "silent") return;
    if (reply === "network") return route.abort();
    if (reply === "status-500") return route.fulfill({ headers, status: 500, json: { campaignId: "cuppledown-halftime", days: [] } });
    if ("body" in reply) return route.fulfill({ headers, body: reply.body });
    return route.fulfill({ headers, json: { campaignId: "cuppledown-halftime", days: reply.days } });
  });
  return () => requests;
}

// ---------- Simulated football ----------

/** An object: the JSON of an answer. `body`: any other one, as text. */
export type LiveReply = Record<string, unknown> | { body: string } | "network" | "status-500" | "silent";

/** Our server, as the browser reads it from the home page, the page of football or the one of a match. What it answers can change at any moment. */
export class LiveServer {
  /** The number of reads of the match of the moment, by the page that is open. */
  homeReads = 0;
  /** The address of each match whose points were read. */
  playsReads: (string | null)[] = [];
  /** The most reads of the match of the moment that were ever on their way together. */
  mostAtOnce = 0;
  private atOnce = 0;
  private waiting: (() => void)[] = [];
  /** The answers wait for `release`. */
  isHeld = false;

  constructor(public home: LiveReply, public plays: LiveReply = "status-500", private view: "home" | "season" | "match" = "home") {}

  /** Lets the answers on their way leave. */
  release() {
    this.isHeld = false;
    for (const go of this.waiting.splice(0)) go();
  }

  async start(page: Page) {
    const headers = { "access-control-allow-origin": "*" };
    const isHome = (url: string) => new URL(url).searchParams.get("view") === this.view && url.startsWith("https://live.test/");
    page.on("request", (request) => { if (isHome(request.url())) this.mostAtOnce = Math.max(this.mostAtOnce, ++this.atOnce); });
    for (const event of ["requestfinished", "requestfailed"] as const) {
      page.on(event as "requestfinished", (request) => { if (isHome(request.url())) this.atOnce--; });
    }
    await page.route((url) => url.origin === "https://live.test" && url.pathname === "/", async (route) => {
      const { searchParams } = new URL(route.request().url()), view = searchParams.get("view");
      if (view === this.view) this.homeReads++;
      else if (view === "match") this.playsReads.push(searchParams.get("slug"));
      else problems.push(`unexpected read of ${route.request().url()}`);
      if (this.isHeld) await new Promise<void>((go) => this.waiting.push(go));
      const reply = view === this.view ? this.home : this.plays;
      if (reply === "silent") return;
      if (reply === "network") return route.abort();
      if (reply === "status-500") return route.fulfill({ headers, status: 500, json: {} });
      if (typeof reply.body === "string") return route.fulfill({ headers, body: reply.body });
      if (view === this.view) answeredStatus = String((reply as Record<string, unknown>).status);
      return route.fulfill({ headers, json: reply });
    });
  }
}

type LiveOptions = { plays?: LiveReply; isHeld?: boolean; isHidden?: boolean };

async function openLive(page: Page, view: "home" | "season", address: string, home: LiveReply, { plays, isHeld = false, isHidden = false }: LiveOptions) {
  watchConsole(page);
  await blockOutsideHosts(page);
  await stopClock(page, SERVER_NOW);
  const server = new LiveServer(home, plays, view);
  server.isHeld = isHeld;
  await server.start(page);
  if (isHidden) await page.addInitScript(() => Object.defineProperty(document, "hidden", { configurable: true, get: () => true }));
  await page.goto(address);
  return server;
}
/** Opens the home page, and waits for nothing. */
export const openHome = (page: Page, home: LiveReply, options: LiveOptions = {}) => openLive(page, "home", HOME_PATH, home, options);

// What the server of the site reads is given to a real local server: see liveHost.mts.
const HOST_URL = "http://localhost:3212";
/** What that server answers about a match, from now on. Without an answer, it does not know the address. */
export async function answerHost(slug: string, reply: LiveReply) {
  await fetch(`${HOST_URL}/replies/${slug}`, { method: "PUT", body: JSON.stringify(reply) });
}
/** What that server has received about an address. */
export const receivedByHost = async (slug: string): Promise<string[]> => (await fetch(`${HOST_URL}/received/${slug}`)).json();

type MatchOptions = { slug: string; host: LiveReply; browser?: LiveReply; isHidden?: boolean; beforeOpening?: () => Promise<unknown> };
/**
 * Opens the page of a match, and waits for nothing. `host`: what the server of the site reads, once. `browser`: what the
 * browser reads afterwards, the same by default.
 */
export async function openMatchPage(page: Page, { slug, host, browser = host, isHidden = false, beforeOpening }: MatchOptions) {
  watchConsole(page);
  await blockOutsideHosts(page);
  await stopClock(page, SERVER_NOW);
  const server = new LiveServer(browser, undefined, "match");
  await server.start(page);
  await answerHost(slug, host);
  if (typeof host === "object" && !("body" in host)) answeredStatus = String(host.status);
  if (isHidden) await page.addInitScript(() => Object.defineProperty(document, "hidden", { configurable: true, get: () => true }));
  await beforeOpening?.();
  await page.goto(matchPathOf(slug));
  return server;
}
/** Opens the page of football, and waits for nothing. */
export const openSeason = (page: Page, season: LiveReply, options: LiveOptions = {}) => openLive(page, "season", FOOTBALL_PATH, season, options);

// ---------- Simulated room ----------

export type Choices = Record<string, string>;
type Standings = { type: "standings"; cycleIndex: number; seq: number; rows: object[]; picks: object; picked: object | null };

/**
 * The message `standings`. `rows`: "rank name points", as on screen. `picks`: the choices already
 * revealed. `picked`: who has answered the open prediction.
 */
export function standings(at: Position, rows: string[], known: { picks?: Record<string, Choices>; picked?: [string, ...string[]] } = {}): Standings {
  const [predictionId, ...names] = known.picked ?? [];
  return {
    type: "standings", cycleIndex: at.loop, seq: at.sequence,
    rows: rows.map((row) => {
      const [rank, name, points] = row.split(" ");
      const isBot = BOT_NAMES.includes(name);
      return { rank: Number(rank), id: isBot ? `cpu_${name.toLowerCase()}` : name, name, isBot, points: Number(points) };
    }),
    picks: known.picks ?? {},
    picked: known.picked ? { predictionId, names } : null,
  };
}

/**
 * The same message, as the server computes it: `answers` are the picks of a whole loop, `connected` the players in the room.
 * `match`: the messages of the feed when it is on.
 */
export function computedStandings(
  at: Position, answers: Record<string, Choices>, connected: string[], match: MatchSource = { events: SEED_EVENTS },
): Standings {
  const isPhase = (id: string, ...phases: string[]) => phases.includes(lifecycle(PREDICTIONS.find((p) => p.id === id)!, at.sequence));
  const only = (...phases: string[]) => Object.entries(answers).map(([name, choices]) =>
    [name, Object.fromEntries(Object.entries(choices).filter(([id]) => isPhase(id, ...phases)))] as const)
    .filter(([, choices]) => Object.keys(choices).length > 0);
  const open = PREDICTIONS.find((p) => isPhase(p.id, "open"));
  return {
    type: "standings", cycleIndex: at.loop, seq: at.sequence,
    rows: computeStandings({
      cycleIndex: at.loop, seq: at.sequence, ...match, predictions: PREDICTIONS,
      humanPicks: { ...Object.fromEntries(connected.map((name) => [name, {}])), ...Object.fromEntries(only("open", "locked", "resolved")) },
    }),
    picks: Object.fromEntries(only("locked", "resolved")),
    picked: open ? { predictionId: open.id, names: only("open").map(([name]) => name).sort() } : null,
  };
}

const FEED_GRACE_MS = 3_000;

type Received = FeedMessage & { receivedAt: number; count: number };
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
  /** The picks given back by `joined`, and the loop they belong to: the current one by default. */
  savedPicks: Choices = {};
  savedLoop: number | null = null;
  pickAnswer: "ok" | "silent" = "ok";
  /** "empty": nobody has answered yet. */
  syncAnswer: "empty" | "silent" | Standings | (() => Standings) = "empty";
  /** The other players in the room. */
  others = ["Zed"];
  sendsRosterOnOpen = true;
  /** Where the match is, for the server. */
  position: Position = { loop: 1, sequence: 1 };
  /** The answer to `watch`. "on": the messages of the loop follow, then each new one is broadcast. "silent": nothing at all. */
  feedStatus: "on" | "paused" | "off" | "silent" = "on";
  /** How late the server gets a message, in ms after its sending. null: never. It is broadcast at once. */
  feedDelay: (send: FeedSend) => number | null = () => 0;
  /** Changes the messages of every `feed` before it leaves: their order, or some of them twice. */
  arrangeFeed = (messages: Received[]) => messages;
  /** The switch of the feed, and the durations of the loop. */
  feedTiming: ClockTiming | null = null;
  /** The time since the start of the first loop. */
  time = 0;
  /** The start of the first loop, on the clock of the server. */
  startedAt = 0;
  private kept: { loop: number; messages: Map<string, Received> } = { loop: 0, messages: new Map() };
  private isConnected = false;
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
      ws.onClose(() => { this.closedByPage += 1; this.isConnected = false; });
      ws.onMessage((data) => this.answer(JSON.parse(String(data))));
      if (this.door === "stuck") await new Promise<void>((resolve) => { this.unblockDoor = resolve; });
      if (this.door === "refused") return ws.close();
      this.isConnected = true;
      if (this.sendsRosterOnOpen) this.sendRoster();
    });
  }

  /** Decides what happens to the connection that is stuck, and to the next ones. */
  unblock(door: "open" | "refused") {
    this.door = door;
    this.unblockDoor();
  }

  private get players() { return this.player ? [...this.others, this.player] : this.others; }

  /** From now on, the server knows these picks. */
  knows(answers: Record<string, Choices>) { this.syncAnswer = () => computedStandings(this.position, answers, this.players, this.match); }

  // ----- The feed -----

  /** What the server gets in a loop, in order, with the time since the start of the first loop. */
  private arrivalsIn(loop: number) {
    if (!this.feedTiming) return [];
    const startedAt = (loop - 1) * loopMsOf(this.feedTiming);
    return feedOf(loop, this.feedTiming).flatMap((send) => {
      const delay = this.feedDelay(send);
      return delay === null ? [] : [{ message: send.message, time: startedAt + send.sentAt + delay }];
    }).sort((a, b) => a.time - b.time);
  }

  /** The next time when the server gets something. */
  get nextArrival() {
    const { loop } = this.position;
    return [...this.arrivalsIn(loop), ...this.arrivalsIn(loop + 1)].find(({ time }) => time > this.time)?.time ?? Infinity;
  }

  /** The messages of the loop that the server gets up to now. Those that are new are broadcast, each one alone. */
  receiveFeed({ isSilent = false } = {}) {
    const { loop } = this.position;
    if (this.kept.loop !== loop) this.kept = { loop, messages: new Map() };
    if (this.feedStatus !== "on") return;
    const { messages } = this.kept, counts = new Map<string, number>();
    for (const { message, time } of this.arrivalsIn(loop)) {
      if (time > this.time) break;
      const id = feedIdOf(message), count = (counts.get(id) ?? 0) + 1, before = messages.get(id);
      counts.set(id, count);
      if (before && before.count >= count) continue;
      const received = { ...message, receivedAt: before?.receivedAt ?? this.startedAt + time, count };
      messages.set(id, received);
      if (!isSilent && this.isConnected) this.sendFeed([received]);
    }
  }

  sendFeed(messages: Received[] = [...this.kept.messages.values()], isSnapshot = false) {
    this.send({ type: "feed", cycleIndex: this.position.loop, isSnapshot, messages: this.arrangeFeed(messages) });
  }

  /** What the points are computed on: the messages received, completed as the server does. */
  private get match(): MatchSource {
    const { feedTiming: timing, position: { loop } } = this;
    if (!timing) return { events: SEED_EVENTS };
    const received = [...this.kept.messages.values()];
    const elapsedMs = this.time - (loop - 1) * loopMsOf(timing);
    return { messages: completeFeed(received, { cycleIndex: loop, timing, elapsedMs, graceMs: received.length > 0 ? FEED_GRACE_MS : 0 }), timing };
  }

  private answerWatch() {
    if (this.feedStatus === "silent") return;
    this.send({ type: "feed_status", status: this.feedStatus });
    this.receiveFeed({ isSilent: true });
    if (this.feedStatus === "on") this.sendFeed(undefined, true);
  }

  send(message: object | string) {
    const socket = this.sockets.at(-1);
    if (!socket) throw new Error("The page is not connected");
    socket.send(typeof message === "string" ? message : JSON.stringify(message));
  }

  sendRoster(players = this.players) { this.send({ type: "roster", players, count: players.length }); }

  sendJoined(name: string) {
    this.player = name;
    const { loop, sequence } = this.position;
    this.send({ type: "joined", name, cycleIndex: this.savedLoop ?? loop, seq: sequence, picks: this.savedPicks });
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
    } else if (message.action === "pick" && this.pickAnswer === "ok") {
      this.accept(message);
      if (this.player) this.sendPicked(this.player, String(message.predictionId), Number(message.cycleIndex));
    } else if (message.action === "sync" && this.syncAnswer !== "silent") {
      this.sendStandings();
    } else if (message.action === "watch") {
      this.answerWatch();
    }
  }

  sendStandings() {
    const { syncAnswer } = this;
    if (syncAnswer === "silent") throw new Error("The server has nothing to say");
    this.send(syncAnswer === "empty" ? standings(this.position, []) : typeof syncAnswer === "function" ? syncAnswer() : syncAnswer);
  }

  /** Confirms a pick: the last one received, unless it is given. */
  accept({ predictionId, choice, cycleIndex }: Message = this.picks.at(-1)!) {
    this.send({ type: "pick_ok", predictionId, choice, cycleIndex });
  }

  /** Refuses the last pick received. */
  refuse(reason: string, kept: string | null = null) {
    const { predictionId, cycleIndex } = this.picks.at(-1)!;
    this.send({ type: "pick_rejected", predictionId, cycleIndex, reason, kept });
  }

  /** Someone has answered. Their choice is not told. */
  sendPicked(name: string, predictionId: string, cycleIndex = this.position.loop) {
    this.send({ type: "picked", name, predictionId, cycleIndex });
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

  async cutConnection() { this.isConnected = false; await this.sockets.at(-1)?.close(); }

  /** Tells the page, late, that a connection it has given up is closed. The first one is number 1. */
  async endLate(connection: number) { await this.sockets[connection - 1].close(); }

  get joins() { return this.received.filter((m) => m.action === "join"); }
  get picks() { return this.received.filter((m) => m.action === "pick"); }
  get seens() { return this.received.filter((m) => m.action === "seen"); }
  get watches() { return this.received.filter((m) => m.action === "watch"); }
  get syncs() { return this.received.filter((m) => m.action === "sync").length; }
  /** Token of the last `join`. */
  get token() { return String(this.joins.at(-1)?.token); }
}

// ---------- Probe: what the page starts, recorded inside the page ----------

type Attempt = "fetch" | "socket";
type Zone = "notice" | "join" | "line";
type Probe = { log: (Attempt | number)[]; texts: Record<Zone, string[]>; timers: number[] };
declare const window: Window & typeof globalThis & { probe: Probe };

// Delays of the retries and of the time limits. The beats of the match are left out.
const PROBED_DELAYS = [2000, 4000, 5000, 8000, 10000, 15000, 60000];

/** To install after the clock and the simulated room: it wraps their functions. */
async function installProbe(page: Page) {
  await page.addInitScript((delays) => {
    const probe: Probe = { log: [], texts: { notice: [], join: [], line: [] }, timers: [] };
    window.probe = probe;
    window.setTimeout = new Proxy(window.setTimeout, {
      apply(target, _self, args) {
        probe.timers.push(args[1]);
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
      const elements = {
        notice: document.querySelector("header [role=status]"),
        join: document.querySelector("form")?.parentElement,
        line: document.querySelector('section[aria-label="Lead over time"] [data-now]'),
      };
      for (const zone of ["notice", "join", "line"] as const) {
        const text = elements[zone]?.textContent, seen = probe.texts[zone];
        if (text != null && text !== seen.at(-1)) seen.push(text);
      }
    }).observe(document, { subtree: true, childList: true, characterData: true });
  }, PROBED_DELAYS);
}

/** Every text shown by a zone since the page was loaded, in order. */
export const textsSeen = (page: Page, zone: Zone) => page.evaluate((z) => window.probe.texts[z], zone);
export const noticesSeen = (page: Page) => textsSeen(page, "notice");

const countTimers = (page: Page, delay: number) =>
  page.evaluate((d) => window.probe.timers.filter((timer) => timer === d).length, delay);

/** Does `action`, and waits until it has started a timer of `delay`. */
export async function untilArmed(page: Page, delay: number, action: () => Promise<unknown> | void) {
  const before = await countTimers(page, delay);
  await action();
  await page.waitForFunction(([d, n]) => window.probe.timers.filter((timer) => timer === d).length > n, [delay, before] as const);
}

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

/** Lets the match run until the text or the element is shown. Each beat of the local replay is armed by the previous render. */
export async function runUntilShown(page: Page, target: string | Locator) {
  const locator = typeof target === "string" ? page.getByText(target).first() : target;
  await expect.poll(async () => {
    await page.clock.runFor(500);
    return locator.isVisible();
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

/** The nickname kept for the next visits, as it is. */
export const keptNickname = (page: Page) => page.evaluate(() => localStorage.getItem("rally.nickname"));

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
  await blockOutsideHosts(page);
  await stopClock(page, SERVER_NOW + (options.clockError ?? 0));
  await simulateAnchor(page, openingOf(timingOf(options), start, options), timingOf(options), options.anchor ?? ["ok"], options.isFeedOn);
  const room = new Room(page);
  room.door = options.door ?? "open";
  room.position = options.openedAt === undefined ? start : positionAt(timingOf(options), openingOf(timingOf(options), start, options));
  room.time = openingOf(timingOf(options), start, options);
  room.startedAt = SERVER_NOW - room.time;
  if (options.isFeedOn === true) room.feedTiming = timingOf(options);
  if (options.feedDelay) room.feedDelay = options.feedDelay;
  await room.start();
  await installProbe(page);
  await page.addInitScript((value) => { Math.random = () => value; }, options.random ?? 0);
  if (options.storage !== undefined) await prepareStorage(page, options.storage);
  await page.goto(GAME_PATH);
  return room;
}

/** Opens the page of the campaign, and waits for nothing. Gives the number of requests for the numbers. */
export async function openCampaign(page: Page, reply: StatsReply) {
  watchConsole(page);
  await blockOutsideHosts(page);
  await stopClock(page, SERVER_NOW);
  const countRequests = await simulateStats(page, reply);
  await page.goto(CAMPAIGN_PATH);
  return countRequests;
}

/**
 * Lets the messages already sent, and their answers, arrive. The clock of the page is controlled but
 * the messages take real time: without this, a time limit could pass before an answer on its way.
 */
export async function settle(page: Page) {
  for (let i = 0; i < 3; i++) await page.evaluate(() => document.readyState);
}

/** Opens the page on the shared clock, half an event after the start of a sequence. */
export async function openSynced(page: Page, start: Position, options: Options = {}) {
  const room = await openPage(page, start, options);
  await expect(sharedLoop(page, start.loop)).toBeVisible();
  await expectCanJoin(page);

  const timing = timingOf(options);
  let now = openingOf(timing, start, options);
  const goTo = (target: number) => {
    now = target;
    room.position = positionAt(timing, target);
    room.time = target;
  };
  const jump = async (target: number) => {
    const step = target - now;
    await settle(page);
    goTo(target);
    await page.clock.fastForward(step);
    room.receiveFeed();
  };
  const run = async (ms: number) => {
    for (let left = ms, step; left > 0; left -= step) {
      step = Math.min(left, 1000, room.nextArrival - now);
      await settle(page);
      goTo(now + step);
      await page.clock.runFor(step);
      room.receiveFeed();
    }
  };
  return {
    room,
    /** Lets the time pass, without skipping anything. Each message of the feed comes at its time. */
    run,
    /** The same, up to `ms` after the start of a loop. */
    async runToTime(ms: number, loop = 1) { await run((loop - 1) * loopMsOf(timing) + ms - now); },
    /** Jumps straight into a sequence, half an event after its start, like a tab that was suspended. */
    async jumpTo(position: Position) { await jump(elapsed(timing, position)); },
    /** The same, to `ms` after the start of a loop. */
    async jumpToTime(ms: number, loop = 1) { await jump((loop - 1) * loopMsOf(timing) + ms); },
    /** Jumps to the break that follows the last sequence of a loop, `ms` after its start. */
    async jumpToBreak(loop: number, ms = TICK_MS / 2) {
      await jump((loop - 1) * loopMsOf(timing) + sequenceStartOf(timing, LAST_SEQUENCE + 1) + ms);
      await expect(finalLabel(page)).toBeVisible();
    },
  };
}

/** Opens the page with a backend that does not answer: the anchor fails. A WebSocket would be a problem. */
export async function openLocal(page: Page) {
  watchConsole(page);
  await blockOutsideHosts(page);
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
  }, [...new Set([TIMING.pauseMs, ...SEED_EVENTS.map(({ sequence }) => durationOf(sequence))])]);

  let beats = 0;
  const nextBeatArmed = () =>
    page.waitForFunction((n) => (window as unknown as { armedBeats: number }).armedBeats > n, beats);
  const beat = async (delay: number) => {
    beats += 1;
    await page.clock.runFor(delay);
    await nextBeatArmed();
  };

  await page.goto(GAME_PATH);
  await nextBeatArmed();

  let sequence = 1, spent = 0; // in the sequence or in the break of the moment
  const run = async (ms: number) => { spent += ms; await page.clock.runFor(ms); };
  return {
    async playTo(target: number) {
      for (; sequence < target; sequence++) { await beat(durationOf(sequence) - spent); spent = 0; }
    },
    /** From the last sequence to the break. */
    async playToBreak() { await beat(durationOf(LAST_SEQUENCE) - spent); spent = 0; },
    /** From the break to the start of the next loop. */
    async playToNextLoop() { await beat(TIMING.pauseMs - spent); sequence = 1; spent = 0; },
    /** Lets a part of the break pass. */
    runInBreak: run,
    /** Lets a part of the sequence 31 or 32 pass. */
    runInHalfTime: run,
    /** Lets the message of the sequence come: at most 0.6 seconds, unless the script makes it late. */
    async untilMessage() { await run(600); },
  };
}

// ---------- Fonts ----------

/** The two families of the page, as next/font names them: the first of each stack. */
const fontFamilies = (page: Page) => page.evaluate(() => {
  const root = getComputedStyle(document.documentElement);
  return ["--font-display", "--font-text"].map((name) => root.getPropertyValue(name).split(",")[0].replaceAll(/["']/g, "").trim());
});

/** The two families are loaded, and nothing else is on its way. */
export async function expectFontsLoaded(page: Page) {
  const families = await fontFamilies(page);
  expect(new Set(families.filter(Boolean)).size).toBe(2);
  await expect.poll(() => page.evaluate(() => [...document.fonts].filter((f) => f.status === "loaded")
    .map((f) => f.family.replaceAll(/["']/g, "")))).toEqual(expect.arrayContaining(families));
}

// ---------- Accessibility ----------

/** Every rule that axe runs by default. */
export async function violationsOf(page: Page) {
  // By default axe ends in a blank page, where the controlled clock acts too: the legacy mode does without it.
  let isDone = false;
  const analysis = new AxeBuilder({ page }).setLegacyMode().analyze().finally(() => { isDone = true; });
  // axe waits for timers of the page, whose clock is stopped.
  while (!isDone) await page.clock.runFor(1);
  const { violations, passes } = await analysis;
  expect(passes.length).toBeGreaterThan(0);
  return violations.map(({ id, nodes }) => `${id}: ${nodes.map((node) => node.html).join(" ")}`);
}

// ---------- Player actions ----------

export const nameField = (page: Page) => page.getByRole("textbox", { name: "Nickname" });
export const joinButton = (page: Page) => page.getByRole("button", { name: "Join the game" });
export const joiningButton = (page: Page) => page.getByRole("button", { name: "Joining…" });
export const invite = (page: Page) => page.getByText("Add a nickname to play on the shared board.");

export async function submitName(page: Page, name: string) {
  await nameField(page).fill(name);
  await joinButton(page).click();
}

/** The link of the header to every sport, the first one of the page. */
export const homeLink = (page: Page) => page.getByRole("banner").getByRole("link", { name: "Rally, all sports", exact: true });

/** The connection is open: the form is ready. */
export async function expectCanJoin(page: Page) {
  await expect(invite(page)).toBeVisible();
  await expect(nameField(page)).toBeEnabled();
}

/** The first connection is on its way: the same form, disabled. */
export async function expectConnecting(page: Page) {
  await expect(nameField(page)).toBeVisible();
  await expect(nameField(page)).toBeDisabled();
  await expect(joinButton(page)).toBeDisabled();
  await expect(invite(page)).toBeVisible();
}

/** I have my spot: the form is gone, and the players are counted. */
export async function expectJoined(page: Page, players = 2) {
  await expect(nameField(page)).toHaveCount(0);
  await expect(nowLabel(page)).toHaveText(`${players} playing`);
}

/** The page asks for my spot: my points are gone from the header. The message comes later. */
export async function untilRejoining(page: Page) {
  await expect(page.locator("main[data-clock=shared]")).toBeVisible();
  await expect(page.getByRole("banner").getByText(/pts$/)).toHaveCount(0);
  await settle(page);
}

/** The same, once the message has waited for 400 ms. */
export async function expectRejoining(page: Page) {
  await untilRejoining(page);
  await page.clock.runFor(400);
  await expect(notice(page)).toHaveText("Getting your spot back…");
}

export async function joinAsLee(page: Page) {
  await submitName(page, "Lee");
  await expectJoined(page);
}

// ---------- Zones, by role and name ----------

const region = (page: Page, name: string) => page.getByRole("region", { name });
export const score = (page: Page) => region(page, "Score");
export const line = (page: Page) => region(page, "Lead over time");
/** The label of the current moment, on the line: how many are playing, or "Now". */
export const nowLabel = (page: Page) => line(page).locator("[data-now]");
export const panel = (page: Page) => region(page, "Prediction");
export const leaderboard = (page: Page) => region(page, "Leaderboard");
export const plays = (page: Page) => region(page, "Scoring plays");

/** The state of the connection: the only status outside `main`. */
export const notice = (page: Page) => page.locator("header [role=status]");
/** Why the nickname is refused. */
export const nameStatus = (page: Page) => leaderboard(page).locator("[role=alert][data-status=join]");
/** Text next to the title of the leaderboard. */
export const scoresStatus = (page: Page) => leaderboard(page).locator("[role=status][data-status=board]");
/** Text under the options. */
export const pickStatus = (page: Page) => panel(page).getByRole("status");

/** The page is on the shared clock, in this loop. */
export const sharedLoop = (page: Page, loop: number) => page.locator(`main[data-loop="${loop}"][data-clock=shared]`);
/** The first request for the anchor has no answer yet. */
export const loadingMain = (page: Page) => page.locator("main[data-clock=loading]");
/** The page is on its own clock. */
export const localClock = (page: Page) => page.locator("main[data-clock=local]");
/** Above the clock, during the break only. */
export const finalLabel = (page: Page) => score(page).getByText("Final", { exact: true });

/** The first line of the panel: which prediction, or the break, and the time that is left. */
export const panelTop = (page: Page) => panel(page).locator("[data-panel-top]");
/** The result of the previous prediction, recalled above the current one. */
export const lastResult = (page: Page) => panel(page).locator("[data-last-result]");
export const panelTitle = (page: Page) => panel(page).getByRole("heading", { level: 2 });
/** The three lines of the break. */
export const recapLines = (page: Page) => panel(page).getByRole("listitem");

export const option = (page: Page, name: string) => panel(page).getByRole("button", { name });

type Mark = "check" | "cross" | null;

/** The mark on my choice: "check", "cross" once it is known to be wrong, or null while it is not saved yet. */
export async function expectMark(page: Page, name: string, mark: Mark = "check") {
  if (mark) await expect(option(page, name).locator(`[data-mark=${mark}]`)).toBeVisible();
  await expect(option(page, name).locator("[data-mark]")).toHaveCount(mark ? 1 : 0);
  await expect(option(page, name)).toHaveAttribute("aria-pressed", "true");
}
export async function expectNoMark(page: Page, name: string) {
  await expect(option(page, name).locator("[data-mark]")).toHaveCount(0);
  await expect(option(page, name)).toHaveAttribute("aria-pressed", "false");
}

/** `mark`: null when the pick is not saved at once. */
export async function pick(page: Page, name: string, mark: Mark = "check") {
  await option(page, name).click();
  await expectMark(page, name, mark);
}

// ---------- Reading the screen ----------

/** Pattern on the displayed text, where a space matches any white space or line break. */
const shown = (pattern: string) => new RegExp(pattern.replaceAll(" ", "\\s+"));

export async function expectScore(page: Page, france: number, australia: number) {
  await expect(score(page))
    .toHaveText(shown(`^France ${france} (${LAST_PLAY})?Australia ${australia} (${LAST_PLAY})?Q\\d \\d\\d:\\d\\d `), { useInnerText: true });
}
const LAST_PLAY = "\\+[123] [A-Z][A-Za-z' ]+ "; // on a desktop, for the team that has scored last

/** My side of the header, as it is read: the name, the rank and the points that are displayed. */
export const expectMe = (page: Page, shownText: string) =>
  expect(page.getByRole("banner").getByRole("paragraph")).toHaveText(shown(`^${shownText}$`), { useInnerText: true });

export const expectPoints = (page: Page, points: number) =>
  expect(page.getByRole("banner").getByText(`${points} pts`, { exact: true })).toBeVisible();

export const standingRows = (page: Page) => leaderboard(page).getByRole("listitem");

/** The row of a player who is me: their nickname, then the tag. */
export const myRow = (page: Page, name: string) => standingRows(page).filter({ hasText: new RegExp(`${name}\\s*You`) });

/** CPU players are always labelled. My own row may be, once I have a nickname. */
const labelled = (name: string) => (BOT_NAMES.includes(name) ? `${name} CPU` : `${name}( You)?`);

/** Checks the whole leaderboard: "rank name points" for each row, in order. */
export async function expectStandings(page: Page, rows: string[]) {
  await expect(standingRows(page)).toHaveText(rows.map((row) => {
    const [rank, name, points] = row.split(" ");
    return shown(`^${rank} ${labelled(name)}( \\D+)? ${points}$`);
  }), { useInnerText: true });
}

/** Nothing in the cell. */
export const HIDDEN = "";
export const SYNC = { action: "sync" };

/** Checks the pick displayed on the row of each player. */
export async function expectPicks(page: Page, picks: Record<string, string>) {
  await expect(standingRows(page)).toHaveCount(Object.keys(picks).length);
  for (const [name, choice] of Object.entries(picks)) {
    await expect(standingRows(page).filter({ hasText: name }))
      .toHaveText(shown(`^\\d+ ${labelled(name)}${choice && ` ${choice}`} \\d+$`), { useInnerText: true });
  }
}

// ---------- Marks of the leaderboard ----------

/** What a mark says. "?": nothing to say yet, and nothing for a screen reader. "~": provisional, so dashed. */
type MarkShown = "correct" | "missed" | "none" | "toCome" | "?" | "correct~" | "missed~";
const MARK_TEXTS = { correct: "correct", missed: "missed", none: "no pick", toCome: "to come" };
const SHORTS = ["Q1 leader", "Top scorer", "Bronze medal"];

/** Checks the three marks of some rows, drawn and read, in the order of the match: "correct missed toCome". */
export async function expectMarks(page: Page, rows: Record<string, `${MarkShown} ${MarkShown} ${MarkShown}`>) {
  const expected = Object.fromEntries(Object.entries(rows).map(([name, marks]) => [name, marks.split(" ").map((mark, i) => {
    if (mark === "?") return "unknown, hidden";
    const kind = mark.replace("~", ""), [dashed, said] = mark === kind ? ["", ""] : [" dashed", ", provisional"];
    return `${kind === "toCome" ? "unknown" : kind}${dashed}, img "${SHORTS[i]}: ${MARK_TEXTS[kind as keyof typeof MARK_TEXTS]}${said}"`;
  })]));
  await expect.poll(async () => {
    const shownRows = await standingRows(page).evaluateAll((items) => items.map((item) => [
      item.children[1].firstElementChild!.textContent,
      [...item.querySelectorAll("svg")].map((svg) => `${svg.dataset.mark}${svg.hasAttribute("data-provisional") ? " dashed" : ""}, ${svg.getAttribute("aria-hidden") === "true" && !svg.hasAttribute("aria-label")
        ? "hidden" : `${svg.getAttribute("role")} "${svg.getAttribute("aria-label")}"`}`),
    ] as [string, string[]]));
    return Object.fromEntries(shownRows.filter(([name]) => name in rows));
  }).toEqual(expected);
}
