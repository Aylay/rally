// Whole made-up matches with a room: the guard, the listeners, the recording, and pages that connect, leave and pick
// without a stop. Each group has its own test file, so that they run at the same time.
import { isDeepStrictEqual } from "node:util";
import { expect, test } from "vitest";
import { BOTS, FOOTBALL_QUESTIONS, answersOf, compareTimes, footballBotPick, scriptMatch } from "../../../packages/engine/src/index.ts";
import { read } from "../src/ws/store.mjs";
import { truthOf as answerOf } from "./live-matches.mjs";
import { createRoomWorld, uuid, watchRoomLogs } from "./live-room-world.mjs";
import { SLUG } from "./made-up-world.mjs";

const MATCHES = 15; // in each group
const SPEEDS = [10, 1, 10, 2, 10, 20, 10, 5, 10, 7, 10, 13, 10, 17, 3];
const PAGES = 5;
const HOLD_MS = 120_000;
const DEAF_MS = 60_000;
const PING_MS = 10_000;  // the source sends a line this often, even without a message
const OPENING_MS = 40;   // the request that comes before each opening
const CONNECTION_MS = 2 * 3_600_000;

const GROUPS = {
  calm: {},
  killed: { isKilled: true },
  sends: { isUnreliable: true },
  corrected: { corrections: 0.2, hasOutage: true },
};

// ----- The truth: when a question opens and closes. From the script and from who was listening, nothing of the code under test. -----

const timeOf = (text) => {
  const [, quarter, minutes, secs] = /^Q(\d) +(\d+):(\d+)$/.exec(text ?? "") ?? [];
  return quarter ? { quarter: Number(quarter), clock: Number(minutes) * 60 + Number(secs) } : undefined;
};

function truthOf({ script, speed, corrections = 0 }, startAt) {
  const messages = scriptMatch(String(script), { corrections }).messages
    .map(({ at, data }) => ({ at: startAt + at / speed, label: data.timestr, time: timeOf(data.timestr) }));
  const first = [1, 2, 3, 4].map((quarter) => messages.find(({ time }) => time?.quarter === quarter));
  /** When the quarter reaches a second, by its own clock. */
  const reaches = (quarter, clock) => first[quarter - 1].at + ((clock - first[quarter - 1].time.clock) * 1000) / speed;
  const said = (quarter) => (quarter < 1 ? -Infinity : first[quarter - 1].at);
  const windows = new Map(FOOTBALL_QUESTIONS.map(({ id, kind, quarter, from }) => {
    if (id === "match") return [id, { opensAt: -Infinity, closesAt: said(4), toldAt: said(4) }];
    if (kind !== "window") return [id, { opensAt: said(quarter - 1), opening: { quarter: quarter - 1, clock: 0 }, closesAt: said(quarter), toldAt: said(quarter) }];
    const [opensAt, closesAt] = from === 600 ? [said(quarter), reaches(quarter, 480)] : [reaches(quarter, 480), reaches(quarter, 1_080)];
    return [id, { opensAt, opening: { quarter, clock: from === 600 ? 0 : 480 }, closesAt, toldAt: said(quarter), isByTime: true }];
  }));
  return { messages, windows, startAt, endsAt: messages.at(-1).at };
}

/** When the listener that has the lease hears the source: `[{ from, until }]`. */
function hearingOf(world, outage) {
  const intervals = [];
  world.listeners.forEach((listener) => {
    if (listener.leaseAt === undefined) return;
    const next = world.listeners.map(({ leaseAt }) => leaseAt).filter((leaseAt) => leaseAt > listener.leaseAt);
    const until = Math.min(listener.stoppedAt ?? Infinity, ...next);
    for (const openedAt of listener.openedAt) {
      if (outage && openedAt >= outage[0] && openedAt < outage[1]) continue;
      intervals.push({ openedAt, from: Math.max(openedAt, listener.leaseAt), until: Math.min(until, outage && openedAt < outage[0] ? outage[0] : Infinity) });
    }
  });
  return intervals.filter(({ from, until }) => from < until);
}

/** The last sign of the source at a time: an opening, a line or a message, from what the source has sent. */
const lastSignAt = (time, { messages }, hearing) => Math.max(...hearing.filter(({ from }) => from <= time).map(({ openedAt, until }) => {
  const end = Math.min(time, until);
  const message = messages.findLast(({ at }) => at <= end)?.at ?? -Infinity;
  return Math.max(openedAt + PING_MS * Math.floor((end - openedAt) / PING_MS), message);
}));

const WRITTEN_MS = 600; // from a message to the table, with the reading that follows a lease

/**
 * Why a pick should not have been accepted, or undefined. `early`: it came just before its question opened, but the
 * match that the room has read for it, `seen`, already had the opening. Nothing else excuses an early pick. `late`: it was over in the script, but nobody had heard so.
 * `unwritten`: a listener had heard so, and was writing it. The first word of a connection is the last one of the source, which may be 15 seconds old in the match.
 */
function judge({ at, questionId, seen }, truth, hearing, speed) {
  const { messages, windows, startAt } = truth;
  const { opensAt, opening, closesAt, toldAt, isByTime } = windows.get(questionId);
  const silentMs = at - lastSignAt(at, truth, hearing);
  if (at > startAt && silentMs > DEAF_MS + 1) return { fault: `${questionId} was accepted ${silentMs} ms after the last sign of the source` };
  if (at - closesAt > DEAF_MS + 1) return { fault: `${questionId} was accepted ${Math.round(at - closesAt)} ms after its end` };
  const isEarly = at < opensAt - 1;
  if (isEarly && !(seen && compareTimes(seen, opening) >= 0)) return { fault: `${questionId} was not open yet` };
  const heardAt = (time) => Math.min(...hearing.filter(({ until }) => until > time).map(({ from }) => Math.max(from, time)));
  const last = messages.findLast((message) => message.at <= at && hearing.some(({ openedAt, from, until }) => (message.at >= openedAt || at >= from) && message.at < until && from <= at));
  if (last?.time) {
    const lastHeardAt = Math.max(...hearing.filter(({ from }) => from <= at).map(({ openedAt, until }) => {
      const heard = messages.findLast((message) => message.at <= Math.min(at, until));
      return heard ? Math.max(openedAt, heard.at) : -Infinity; // the first word comes with the opening
    }));
    if (at - lastHeardAt > HOLD_MS) return { fault: `${questionId} was accepted ${at - lastHeardAt} ms after the last word` };
  }
  if (at < closesAt + (isByTime ? 2 : 0)) return isEarly ? { early: opensAt - at } : {};
  const isSteady = hearing.some(({ from, until }) => from <= toldAt - 1_000 && until > closesAt + 1_000);
  if (isSteady && at <= closesAt + (isByTime ? 2 : WRITTEN_MS)) return { unwritten: at - closesAt };
  const limit = Math.max(closesAt + (hearing.some(({ openedAt }) => openedAt > toldAt && openedAt <= at) ? 15_000 / speed : 0), heardAt(toldAt)) + WRITTEN_MS;
  return at <= limit ? { late: at - closesAt } : { fault: `${questionId} was accepted ${Math.round(at - closesAt)} ms after its end, ${Math.round(at - limit)} too late` };
}

// ----- What happens -----

/** Notes when each listener opens a connection to the source, takes the lease, and stops. */
function watchListeners(world) {
  const { onRequest } = world;
  world.onRequest = (operation, input, process) => {
    if (process.by === "listen") {
      process.openedAt ??= [];
      if (input.UpdateExpression === "ADD #opens :one") {
        process.openedAt.push(world.now + OPENING_MS);
        return OPENING_MS;
      }
      if (input.UpdateExpression?.startsWith("SET #runId = ")) process.leaseAt = world.now;
    }
    return onRequest?.(operation, input, process);
  };
}

/** A visitor who comes and goes, with or without a nickname, and picks at any time. */
function visit(world, matchId, i, { startAt, endsAt, windows }) {
  const { between, rng } = world;
  // Two pages have the same player, and one never joins.
  const player = i === PAGES - 1 ? undefined : { name: `Player ${Math.min(i, PAGES - 3)}`, token: uuid(Math.min(i, PAGES - 3)) };
  const page = world.page(matchId, player);
  page.isPatient = true;
  const { length } = FOOTBALL_QUESTIONS;
  const tell = (promise) => { Promise.resolve(promise).catch((error) => { world.failure = error; }); };
  const pick = () => {
    const question = FOOTBALL_QUESTIONS[between(0, length - 1)];
    if (page.isOpen) tell(page.pick(question.id, question.options[between(0, question.options.length - 1)]));
  };
  async function enter() {
    if (world.isOver || page.isOpen || await page.connect() !== 200) return;
    const { id } = page;
    world.at(world.now + CONNECTION_MS, () => { // AWS closes it
      if (page.id !== id || !page.isOpen) return;
      tell(page.leave());
      comeBack(1_000);
    });
    tell(page.sync());
    if (player) await page.join();
  }
  const comeBack = (after) => world.at(world.now + after, () => tell(enter()));
  const wholeMs = endsAt - startAt;
  comeBack(i === 0 ? 0 : between(0, wholeMs * 0.6));
  // The first page stays. The others leave up to four times, sometimes without a word.
  if (i > 0) {
    for (let k = between(0, 4); k > 0; k--) {
      world.at(between(world.now, endsAt), () => {
        if (!page.isOpen) return;
        tell(page.leave({ isSilent: rng() < 0.4 }));
        comeBack(between(500, wholeMs / 6));
      });
    }
  }
  for (let k = 0; k < 120; k++) world.at(between(startAt - 20_000, endsAt), pick);
  // Around the end of each question, which is where a mistake would show.
  for (const [id, { closesAt }] of windows) {
    for (const after of [-between(1, 400), between(3, 400), between(0, 3_000)]) {
      world.at(closesAt + after, () => { if (rng() < 0.5 && page.isOpen) tell(page.pick(id, FOOTBALL_QUESTIONS.find((question) => question.id === id).options[0])); });
    }
  }
  return page;
}

export async function play(group, i) {
  const { corrections = 0, hasOutage, isKilled, isUnreliable } = GROUPS[group];
  const speed = SPEEDS[i];
  const world = createRoomWorld({ seed: `room:${group}:${i}` });
  const { between, rng } = world;
  const command = { script: 1 + i + 1_000 * (7 + Object.keys(GROUPS).indexOf(group)), speed, ...(corrections > 0 && { corrections }), ...(i % 3 === 0 && { late: true }) };
  const realSeconds = Math.floor(9_000 / speed);
  if (hasOutage) command.outage = [between(0, Math.min(3_600, realSeconds)), between(60, 400)];

  let armed = 0;
  let isArmed = false; // the next reading of the room by a listener is its last action: it has written, and sends nothing
  if (isKilled) {
    const kill = (listener) => { listener.isDead = true; listener.stoppedAt = world.now; world.killed = (world.killed ?? 0) + 1; };
    for (let k = 0; k < 4; k++) {
      world.at(world.now + 1000 * between(60, realSeconds), () => {
        if (k % 2 === 0) isArmed = true;
        else for (const listener of world.listeners) if (!listener.isDone && !listener.isDead) kill(listener);
      });
    }
    world.onRequest = (operation, input, process) => {
      if (!isArmed || process.by !== "listen" || operation !== "Query" || input.TableName !== "C") return undefined;
      isArmed = false;
      armed += 1;
      kill(process);
      return undefined;
    };
  }
  if (isUnreliable) {
    world.onPost = () => {
      const draw = rng();
      if (draw < 0.05) return "error";
      if (draw < 0.15) return "lost";
      if (draw < 0.18) return "never";
      return draw < 0.3 ? between(500, 5_000) : undefined;
    };
  }
  watchListeners(world);

  world.freezeCalendar();
  const { matchId, startAt, expected, expectedLate } = await world.finish(world.guard(command));
  const truth = truthOf(command, Date.parse(startAt));
  const pages = Array.from({ length: PAGES }, (_, k) => visit(world, matchId, k, { startAt: Date.parse(startAt), ...truth }));
  world.at(world.now + between(1_000, 20_000), world.startGuards);
  const [season, id] = matchId.split("-");
  const isDone = () => world.item(season, `live#${id}`).endedAt !== undefined && world.listeners.every((listener) => listener.isDone || listener.isDead);
  await world.run(world.now + 7 * 3_600_000, isDone);
  world.isOver = true;
  await world.run(world.item(season, `live#${id}`).endedAt + 100_000); // what was lost is asked again
  const atTheEnd = { live: world.item(season, `live#${id}`), state: world.stateOf(matchId), rows: pages.map(({ isOpen, standings }) => isOpen && standings?.rows) };
  // The guard reads the score again, twice.
  await world.run(world.now + 3_600_000, () => world.item(season, `live#${id}`).frozenAt !== undefined);
  await world.run(world.now + 90_000);
  world.isStopped = true;
  const outage = command.outage && [0, 1].map((k) => Date.parse(startAt) + 1000 * (command.outage[0] + k * command.outage[1]));
  return { world, matchId, command, expected, expectedLate, atTheEnd, truth, pages, armed, speed, hearing: hearingOf(world, outage) };
}

// ----- The leaderboard, from the script and the picks accepted -----

/** Every moment where the point that the source adds at the end may have been scored, seen from the questions. */
const MOMENTS = [1, 2, 3, 4].flatMap((quarter) => [0, 599, 600, 899, 900, 1_199, 1_200, 1_499, 1_500, 2_100].map((clock) => ({ quarter, clock })));

/** The right answers by question. With a late point, only those that are the same whenever it was scored. */
function answersFrom({ script, corrections = 0 }, isLate) {
  const { plays } = scriptMatch(String(script), { corrections });
  return new Map(FOOTBALL_QUESTIONS.map((question) => {
    if (!isLate) return [question.id, answerOf(question, plays)];
    const possible = new Set(MOMENTS.map((time) => JSON.stringify(answerOf(question, [...plays, { side: "home", kind: "goal", time }]))));
    return [question.id, possible.size === 1 ? JSON.parse([...possible][0]) : []];
  }));
}

/** The rows, when only `known` questions have a result. `chosen`: `[[playerId questionId, choice]]`. */
function rowsFrom({ matchId, players, chosen, answers, known, closed }) {
  const counted = FOOTBALL_QUESTIONS.filter(({ id }) => known.has(id) && answers.get(id).length > 0);
  const rowOf = (name, isBot, choiceOf) => {
    const correct = counted.filter((question) => answers.get(question.id).includes(choiceOf(question))).length;
    return { name, isBot, points: 10 * correct, correct, total: counted.length };
  };
  const rows = [
    ...players.map(({ sk, name }) => rowOf(name, false, ({ id }) => chosen.get(`${sk.slice("player#".length)} ${id}`))),
    ...BOTS.map((bot) => rowOf(bot.name, true, (question) => closed[question.id] && footballBotPick(matchId, question, bot, closed[question.id]))),
  ].sort((a, b) => b.points - a.points || (a.name < b.name ? -1 : 1));
  return rows.map((row) => ({ rank: 1 + rows.filter(({ points }) => points > row.points).length, ...row }));
}

/** The questions with a result in the match as it is written. */
const knownIn = (state) => new Map(FOOTBALL_QUESTIONS.map((question) => [question.id, answersOf(question, state)]).filter(([, answers]) => answers?.length > 0));

export function testGroup(group) {
  const { logged } = watchRoomLogs();
  test(`${group}, ${MATCHES} made-up matches with a room: every page has the match, and no pick comes out of its time`, async () => {
    const wrong = [];
    const seen = { accepted: 0, early: 0, earliestMs: 0, unwritten: 0, latePicks: 0, latestMs: 0, verdicts: 0, refused: 0, onHold: 0, lives: 0, gaps: 0, connected: 0, relays: 0, dead: 0, killed: 0, betweenWriteAndSend: 0, failed: 0, standings: 0, noResult: 0, whole: 0, late: 0, noResultLate: 0 };
    for (let i = 0; i < MATCHES; i++) {
      const before = logged().length;
      const { world, matchId, command, expected, expectedLate, atTheEnd, truth, pages, armed, speed, hearing } = await play(group, i);
      const tell = (what) => wrong.push(`${group} ${i}, speed ${speed}: ${what}`);
      const lines = logged().slice(before);
      if (world.failure) tell(world.failure.stack);

      // The match, as without a room.
      const [season, id] = matchId.split("-");
      const { live } = atTheEnd;
      const { plays, ...state } = atTheEnd.state;
      if (!live.endedAt) tell("not over");
      if (JSON.stringify(state.totals) !== JSON.stringify(expected)) tell("wrong total");
      const [check, ...others] = lines.filter(({ reason }) => reason === "script-checked");
      if (!isDeadAtTheEnd(world) && (!check?.isRight || check.wrong > 0 || others.length > 0)) tell(`verdict ${JSON.stringify(check)}`);
      seen.verdicts += check?.isRight ? 1 : 0;
      if (group === "calm" && (check?.same !== 21 || plays.some(({ from, to }) => compareTimes(from, to) !== 0))) tell("a moment is not exact");
      if (lines.some(({ route, reason }) => route !== "live-ws" && ["failed", "room-failed", "recording-failed", "table-failed", "launch-failed", "standings-failed", "settle-failed", "made-up-failed"].includes(reason))) tell("a failure was logged");
      if (lines.some(({ route, reason }) => route === "live-ws" && ["failed", "standings-failed"].includes(reason))) tell("a route has failed");
      if (world.recordingOf(matchId).length === 0) tell("nothing was recorded");

      // What the pages have.
      const connected = pages.filter(({ isOpen }) => isOpen);
      if (connected.length === 0) tell("no page is left");
      for (const page of connected) {
        const known = [page.state, page.closed, [...page.plays.values()].sort((a, b) => a.n - b.n)];
        if (!isDeepStrictEqual(known, [state, JSON.parse(live.closed), plays.map(({ matchId: _, ...play }) => play)])) tell(`a page is at ${page.rev} instead of ${live.rev}, with another match`);
      }

      // The picks.
      for (const pick of world.picks) {
        const { fault, early, late, unwritten } = judge(pick, truth, hearing, speed);
        if (fault) tell(fault);
        if (early !== undefined) seen.early += 1;
        seen.earliestMs = Math.max(seen.earliestMs, Math.round(early ?? 0));
        if (unwritten !== undefined) seen.unwritten += 1;
        if (late !== undefined) seen.latePicks += 1;
        seen.latestMs = Math.max(seen.latestMs, Math.round(late ?? unwritten ?? 0));
      }
      const chosen = new Map(world.picks.map(({ playerId, questionId, choice }) => [`${playerId} ${questionId}`, choice]));
      const kept = world.playersOf(matchId).flatMap(({ sk, ...player }) => FOOTBALL_QUESTIONS.filter((question) => player[question.id] !== undefined)
        .map((question) => [`${sk.slice("player#".length)} ${question.id}`, player[question.id]]));
      if (kept.length !== chosen.size || kept.some(([key, choice]) => chosen.get(key) !== choice)) tell("the picks kept are not those accepted");
      if (world.countOf(matchId) !== world.playersOf(matchId).length || world.namesOf(matchId).length !== world.countOf(matchId)) tell("players and places differ");
      for (const { message } of world.posts) if (/playerId|connectionId|token/.test(JSON.stringify(message))) tell("a message tells too much");

      // The leaderboard: what each page has at the end, then what is kept once the score was read again.
      const players = world.playersOf(matchId);
      const checkRows = (label, answers, whole, rows, closed) => {
        const known = knownIn(whole);
        for (const [questionId, found] of known) if (!isDeepStrictEqual(found, answers.get(questionId))) tell(`${label}, ${questionId}: ${found} instead of ${answers.get(questionId)}`);
        const right = rowsFrom({ matchId, players, chosen, answers, known, closed });
        rows.forEach((given, k) => { if (!isDeepStrictEqual(given, right)) tell(`${label}: the leaderboard ${k} is wrong`); });
        const missing = [...answers].filter(([questionId, found]) => found.length > 0 && !known.has(questionId)).length;
        return { right, missing };
      };
      const first = checkRows("at the end", answersFrom(command, false), atTheEnd.state, atTheEnd.rows.filter((rows) => rows !== false), JSON.parse(live.closed));
      const whole = world.stateOf(matchId);
      const recorded = JSON.parse(read(world.room.players.get(`${matchId} standings`)).rows);
      const answer = await world.read({ view: "match", slug: SLUG });
      const last = checkRows("once settled", answersFrom(command, command.late), whole, [recorded, answer.standings], JSON.parse(world.item(season, `live#${id}`).closed));
      const counts = { players: players.length, picks: chosen.size, correct: last.right.reduce((sum, { isBot, correct }) => sum + (isBot ? 0 : correct), 0) };
      const result = JSON.parse(world.item(season, `match#${id}`).result);
      if (!isDeepStrictEqual(result, { ...(command.late ? expectedLate : expected), isAbandoned: false, ...counts })) tell(`the result is ${JSON.stringify(result)}`);
      if (!isDeepStrictEqual([answer.status, answer.result, answer.players], ["final", counts, players.length])) tell("the public result is wrong");
      if (JSON.stringify(whole.totals) !== JSON.stringify(command.late ? expectedLate : expected)) tell("wrong total once settled");
      if (group === "calm" && first.missing + last.missing > 0) tell("an answer that is certain has no result");
      if (group === "calm" && !command.late && first.right[0].total < 15) tell("too few results");
      seen.standings += world.posts.filter(({ message }) => message.type === "standings").length;
      seen.noResult += first.missing;
      seen.whole += first.missing === 0 ? 1 : 0;
      seen.late += command.late ? 1 : 0;
      seen.noResultLate += FOOTBALL_QUESTIONS.length - knownIn(whole).size;

      const ofPages = (count) => pages.reduce((sum, page) => sum + count(page), 0);
      seen.accepted += world.picks.length;
      seen.refused += lines.filter(({ event, reason }) => event === "pick" && reason !== "send-failed").length;
      seen.onHold += lines.filter(({ reason }) => reason === "on_hold").length;
      seen.lives += ofPages(({ lives }) => lives);
      seen.gaps += ofPages(({ gaps }) => gaps);
      seen.connected += connected.length;
      seen.relays += lines.filter(({ reason, cause }) => reason === "launch" && cause === "relay").length;
      seen.dead += world.events.filter(({ route }) => route === "$connect").length - [...world.room.connections.values()].map(read).filter(({ sk }) => sk === "match").length;
      seen.killed += world.killed ?? 0;
      seen.betweenWriteAndSend += armed;
      seen.failed += lines.filter(({ reason }) => reason === "stopped").reduce((sum, { failed }) => sum + failed, 0);
    }
    if (process.env.SHOW_SHARES) process.stdout.write(`${group}: ${MATCHES} matches, ${JSON.stringify(seen)}\n`);
    expect(wrong).toEqual([]);
    expect(seen.accepted).toBeGreaterThan(1_000);
    expect(seen.refused).toBeGreaterThan(1_000);
    expect([seen.late, seen.standings > 500]).toEqual([MATCHES / 3, true]);
    if (group === "calm") expect(seen).toMatchObject({ onHold: 0, failed: 0 });
    if (group === "calm" || group === "sends") expect([seen.latePicks, seen.latestMs <= WRITTEN_MS]).toEqual([0, true]);
    if (group === "killed") expect(Math.min(seen.betweenWriteAndSend, seen.onHold)).toBeGreaterThan(0);
    if (group === "sends") expect(seen.failed).toBeGreaterThan(100);
    if (group === "corrected") expect(seen.onHold).toBeGreaterThan(0);
  }, 60_000);
}

/** The listener that ended the match was killed before it could compare its result with the script. */
const isDeadAtTheEnd = (world) => world.listeners.at(-1).isDead;
