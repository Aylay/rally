// The simulated room of a football match, and the states of the page that depend on it.
import { closeQuestions, computeFootballStandings, createFootballMatch, reachedTime, type ClosedQuestions, type FootballPhase } from "@rally/engine";
import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { SERVER_NOW, leaderboard, nameField, notice, openMatchPage, panel, setTabHidden, settle, watchToken, watchUrl, type LiveReply } from "./app";
import { chip } from "./footballStates";

export const ROOM = "wss://live-room.test";
export const MATCH_ID = "2027-40308";
const TOKEN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Message = Record<string, unknown>;
type Row = { rank: number; name: string; isBot: boolean; points: number; correct: number; total: number };
type Seat = { name: string; picks: Record<string, string> };

/** The state of a match at a moment, without its plays, and the questions that it has closed. */
export function playedAt(phase: FootballPhase, quarter: number, clock: number) {
  const { plays, ...state } = { ...createFootballMatch(), phase, quarter, clock, lengths: [1, 2, 3, 4].map((n) => (n < quarter ? 1_800 : null)) };
  return { state, closed: closeQuestions({}, reachedTime({ ...state, plays }), state.totals) };
}

/** One room for every page that is given to it, as the server keeps one for every tab. */
export class MatchRoom {
  door: "open" | "refused" | "silent" = "open";
  joinAnswer: "joined" | "silent" | object = "joined";
  pickAnswer: "ok" | "silent" | object = "ok";
  syncAnswer: "ok" | "silent" = "ok";
  played: { state: object; closed: ClosedQuestions } = playedAt("before", 0, 0);
  rev = 0;
  /** The players, by token. Those of `names` are on another computer. */
  seats = new Map<string, Seat>();
  names = ["Marguerite"];
  /** The leaderboard to send, if it is not the one of the engine. */
  rows: Row[] | null = null;
  received: Message[] = [];
  connections = 0;
  private sockets = new Set<WebSocketRoute>();

  async start(page: Page) {
    await page.routeWebSocket((url) => url.origin === ROOM, (ws) => {
      this.connections++;
      watchUrl(ws.url());
      expect(ws.url()).toBe(`${ROOM}/?match=${MATCH_ID}`);
      if (this.door === "refused") return ws.close();
      this.sockets.add(ws);
      ws.onClose(() => { this.sockets.delete(ws); ws.close(); });
      ws.onMessage((data) => this.answer(ws, JSON.parse(String(data))));
    });
  }

  of(action: string) { return this.received.filter((message) => message.action === action); }
  get joins() { return this.of("join"); }
  get picks() { return this.of("pick").map(({ questionId, choice }) => `${questionId} ${choice}`); }
  get syncs() { return this.of("sync").length; }
  get openSockets() { return this.sockets.size; }

  /** To every page. */
  send(message: object | string) {
    for (const ws of this.sockets) ws.send(typeof message === "string" ? message : JSON.stringify(message));
  }
  /** Cuts every connection, as the network does. */
  cut() {
    const sockets = [...this.sockets];
    this.sockets.clear();
    return Promise.all(sockets.map((ws) => ws.close()));
  }
  play(phase: FootballPhase, quarter: number, clock: number) {
    this.played = playedAt(phase, quarter, clock);
    this.send({ type: "live", from: this.rev, rev: ++this.rev, ...this.played, changed: [] });
  }

  standings(): Row[] {
    if (this.rows) return this.rows;
    const players = [...this.names.map((name) => [name, {}] as const), ...[...this.seats.values()].map(({ name, picks }) => [name, picks] as const)];
    return computeFootballStandings({ matchId: MATCH_ID, state: createFootballMatch(), closed: {}, picks: Object.fromEntries(players) })
      .map(({ rank, name, isBot, points, correct, total }) => ({ rank, name, isBot, points, correct, total }));
  }
  sendStandings(rows = this.standings(), rev = this.rev) { this.send({ type: "standings", rev, rows }); }

  private answer(ws: WebSocketRoute, message: Message) {
    this.received.push(message);
    if (message.token) watchToken(String(message.token));
    if (this.door === "silent") return;
    const reply = (answer: object) => ws.send(JSON.stringify(answer));
    if (message.action === "sync" && this.syncAnswer === "ok") {
      reply({ type: "match", rev: this.rev, ...this.played, plays: [], sourceAt: null, heardAt: null, players: this.names.length + this.seats.size, serverNow: SERVER_NOW });
      reply({ type: "standings", rev: this.rev, rows: this.standings() });
    } else if (message.action === "join" && this.joinAnswer !== "silent") {
      expect(Object.keys(message)).toEqual(["action", "v", "name", "token"]);
      expect(message.v).toBe(1);
      expect(message.token).toMatch(TOKEN);
      if (typeof this.joinAnswer === "object") return reply(this.joinAnswer);
      if (message.name === "Zed") return reply({ type: "name_taken" });
      const token = String(message.token), isNew = !this.seats.has(token), seat = this.seats.get(token) ?? { name: String(message.name), picks: {} };
      this.seats.set(token, seat);
      reply({ type: "joined", name: seat.name, picks: seat.picks });
      if (isNew) this.send({ type: "player_joined", name: seat.name, players: this.names.length + this.seats.size });
    } else if (message.action === "pick" && this.pickAnswer !== "silent") {
      expect(Object.keys(message)).toEqual(["action", "questionId", "choice"]);
      if (typeof this.pickAnswer === "object") return reply({ type: "pick_rejected", questionId: message.questionId, ...this.pickAnswer });
      this.accept(String(message.questionId), String(message.choice));
    }
  }
  /** Keeps a pick for the only player of the browser, and says so. */
  accept(questionId: string, choice: string) {
    for (const seat of this.seats.values()) seat.picks[questionId] = choice;
    this.send({ type: "pick_ok", questionId, choice });
  }
}

// ---------- The screen ----------

export const join = (page: Page) => leaderboard(page).getByRole("button", { name: "Join the match" });
export const answers = (page: Page) => panel(page).locator("[data-option]");
export const choice = (page: Page, name: string) => answers(page).filter({ hasText: name });
export const tabs = (page: Page) => panel(page).getByRole("group", { name: "Open predictions" }).getByRole("button");
export const tab = (page: Page, name: string) => tabs(page).filter({ hasText: name });
export const title = (page: Page) => panel(page).getByRole("heading", { level: 2 });
export const rows = async (page: Page) =>
  (await leaderboard(page).getByRole("listitem").allInnerTexts()).map((words) => words.replaceAll(/\s+/g, " ").trim());

/** Joins by the form, and waits for the answer. */
export async function enter(page: Page, name = "Lee") {
  await nameField(page).fill(name);
  await join(page).click();
  await expectIn(page, name);
}
export async function expectIn(page: Page, name = "Lee") {
  await expect(page.locator("header [data-me]")).toContainText("pts");
  await expect(leaderboard(page).locator("[data-mine]")).toContainText(name);
  await expect(join(page)).toHaveCount(0);
  await expect(notice(page)).toBeEmpty();
}
/** Picks, and waits until the page says it is saved. */
export async function save(page: Page, name: string) {
  await choice(page, name).click();
  await expect(panel(page).getByRole("status")).toHaveText("Pick saved. You can change it until picks close.");
}

// ---------- Opening the page ----------

type Options = { room?: MatchRoom; browser?: LiveReply; slug: string; isHidden?: boolean; beforeOpening?: () => Promise<unknown> };
/** Opens the page of a match in front of a room, and waits for nothing. */
export async function openWithRoom(page: Page, host: LiveReply, { room = new MatchRoom(), browser = host, beforeOpening, ...options }: Options) {
  const server = await openMatchPage(page, { ...options, host, browser, beforeOpening: async () => { await room.start(page); await beforeOpening?.(); } });
  return { server, room };
}

/** The tab is left, then visible again. */
export async function comeBack(page: Page) {
  await setTabHidden(page, true);
  await setTabHidden(page, false);
  await settle(page);
}
export const expectChip = (page: Page, label: string) => expect(chip(page)).toHaveText(label);
