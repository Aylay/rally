// The calendar of the football season and the score of its matches, as they are published.
// No AWS here: `send(operation, input)` performs the requests, and `now()` gives the time in ms.
import { read } from "../../ws/store.mjs";
import { isValid, listConnections, readCount } from "../connections.mjs";
import {
  AGENDA, DAY_MS, FIRST_SEASON, HOUR_MS, MADE_UP_SEASON, byStart, keyOf, matchIdOf, matchKey, readMatches, slugKey, toMatch,
} from "../matches.mjs";
import { isOnHold, readPlayed } from "../played.mjs";
import { readStandings } from "../standings.mjs";

const CACHE_MS = 60_000;          // for the calendar and a confirmed match
const LIVE_CACHE_MS = 15_000;     // for a match being played, and for every room
const MAX_CACHED = 20;            // matches, and rooms
const PLAYED_MS = 5 * HOUR_MS;    // a match is shown first until this long after its start, at most
const SLUG = /^\d{4}-\d{2}-\d{2}(-[a-z0-9]+)+-v(-[a-z0-9]+)+$/;
const SLUG_LENGTH = 200;

const respond = (statusCode, body, headers) => ({
  statusCode,
  headers: { "content-type": "application/json", "cache-control": "no-store", ...headers }, // `serverNow` must be exact
  body: JSON.stringify(body),
});

/** A match as it is published. `other` is the followed match that it overlaps with. */
const publish = ({ season, id, slug, home, away, venue, roundName, startAt, localTime, follow }, other) => ({
  id: matchIdOf(season, id), slug, home, away, venue, roundName, startAt, localTime, follow,
  ...(follow === "skipped" && other && { overlaps: { home: other.home, away: other.away } }),
});

/** Whether a match was put off, and its room is closed until one hour before its new time. */
const isPostponed = ({ postponedAt, startAt }, now) => postponedAt !== undefined && startAt - now > HOUR_MS;

/** Where a match is. `state`: the one that its listener wrote, undefined at first. */
function statusOf(match, { state, sourceAt, heardAt, isAbandoned } = {}, now) {
  const { follow, startAt } = match;
  if (follow !== "followed") return "scheduled";
  if (isPostponed(match, now)) return "postponed";
  if (isAbandoned) return "abandoned";
  if (state?.isConfirmed) return "final";
  const phase = state?.phase ?? "before";
  if (phase === "full") return "checking";
  if (isOnHold({ phase, startAt, sourceAt, heardAt }, now)) return "hold";
  if (phase === "before") return startAt - now > HOUR_MS ? "scheduled" : "open";
  return "live";
}

const hasBegun = (played) => played?.state !== undefined && played.state.phase !== "before";
const isOver = (played) => played !== undefined && (played.state.isConfirmed || played.isAbandoned);
const scoreOf = ({ state: { phase, quarter, clock, totals } }) => ({ phase, quarter, clock, totals });

/** What stays of a match for good, or undefined: its score, and how many players and picks it had. */
const resultOf = ({ follow, result }) => (follow === "followed" && result ? JSON.parse(result) : undefined);

/** The matches with a result, the most recent one first. */
const listPast = (matches) => matches.filter(resultOf).sort((a, b) => byStart(b, a)).map((match) => {
  const { home, away, isAbandoned, players } = resultOf(match);
  return { ...publish(match), score: { home, away }, isAbandoned, players };
});

const addUp = (matches) => matches.map(resultOf).filter(Boolean).reduce((sum, { players, picks, correct }) => ({
  matches: sum.matches + 1, joined: sum.joined + players, picks: sum.picks + picks, correct: sum.correct + correct,
}), { matches: 0, joined: 0, picks: 0, correct: 0 });

export function createRead({
  send, now, table, playsTable, playersTable, connectionsTable, maxConnections, season, isLiveEnabled, isPreview = false,
}) {
  let cached; // { calendar, until }, for this instance
  const kept = new Map(); // public identifier → { match, played, until }, from the oldest to the newest
  const rooms = new Map(); // public identifier → { count, isFull, until }, in the same order
  const leaderboards = new Map(); // public identifier → { standings, until }, in the same order
  let earlier; // { matches, until }: those of the previous seasons

  /** Keeps a value for a match, instead of the oldest one if there are too many. */
  function keep(map, id, value) {
    map.delete(id);
    map.set(id, value);
    if (map.size > MAX_CACHED) map.delete(map.keys().next().value);
  }

  async function getCalendar() {
    const at = now();
    if (!cached || at >= cached.until) {
      // A failure is thrown: it is never kept.
      const [agenda, matches] = await Promise.all([getItem(season, AGENDA), readMatches(send, table, season)]);
      const calendar = { agenda, matches };
      if (isPreview) calendar.madeUp = await getMadeUp();
      cached = { calendar, until: at + CACHE_MS };
    }
    return cached.calendar;
  }

  /** The matches of the seasons before this one. */
  async function getEarlier() {
    const at = now();
    if (!earlier || at >= earlier.until) {
      const seasons = Array.from({ length: Math.max(0, season - FIRST_SEASON) }, (_, i) => FIRST_SEASON + i);
      earlier = { matches: (await Promise.all(seasons.map((itsSeason) => readMatches(send, table, itsSeason)))).flat(), until: at + CACHE_MS };
    }
    return earlier.matches;
  }

  async function getItem(itemSeason, sk, options) {
    const { Item } = await send("GetItem", { TableName: table, Key: keyOf(itemSeason, sk), ...options });
    return read(Item);
  }
  /** A match by its public identifier, `2027-40308`, or undefined. */
  async function getMatch(matchId) {
    const [itemSeason, id] = matchId.split("-");
    const item = await getItem(itemSeason, matchKey(id));
    return item && toMatch(item);
  }

  /** The last made-up match that was started, or undefined. */
  async function getMadeUp() {
    const [last] = JSON.parse((await getItem(MADE_UP_SEASON, AGENDA))?.watch ?? "[]");
    return last && await getMatch(matchIdOf(MADE_UP_SEASON, last.id));
  }

  /** What is known of a match, or undefined. Kept in memory once the match has started. */
  async function getPlayed(match) {
    if (match.follow !== "followed") return undefined;
    const matchId = matchIdOf(match.season, match.id);
    const known = kept.get(matchId);
    if (known && now() < known.until) return known.played;
    const at = now();
    const played = await readPlayed({ send, matchesTable: table, playsTable, matchId, needsPlays: hasBegun });
    kept.delete(matchId);
    if (match.startAt <= at || hasBegun(played)) {
      // An address leads to one match: a made-up match takes the one of the previous match.
      for (const [key, other] of kept) if (other.match.slug === match.slug) kept.delete(key);
      keep(kept, matchId, { match, played, until: at + (played?.state.isConfirmed ? CACHE_MS : LIVE_CACHE_MS) });
    }
    return played;
  }

  /** Nobody can have been in a room that has never opened. */
  const hasOpened = ({ follow, startAt, postponedAt }) => follow === "followed" && (postponedAt !== undefined || startAt - now() <= HOUR_MS);

  /** `{ players, isFull }` as last read, if it can still be used. */
  function knownRoom(match) {
    if (!hasOpened(match)) return { players: 0, isFull: maxConnections <= 0 };
    const known = rooms.get(matchIdOf(match.season, match.id));
    if (!known || now() >= known.until) return undefined;
    return { players: isValid(known.count, now()) ? known.count.players : 0, isFull: known.isFull };
  }

  async function readRoom(match) {
    const id = matchIdOf(match.season, match.id);
    const at = now();
    const [count, connections] = await Promise.all([
      readCount(send, playersTable, id, at), listConnections(send, connectionsTable, id, at),
    ]);
    keep(rooms, id, { count, isFull: connections.length >= maxConnections, until: at + LIVE_CACHE_MS });
  }

  /** The leaderboard of a match, or undefined. The one in memory is checked too: its players may be gone since. */
  async function getStandings(match) {
    if (!hasOpened(match)) return undefined;
    const id = matchIdOf(match.season, match.id);
    if (!(now() < leaderboards.get(id)?.until)) {
      const at = now();
      keep(leaderboards, id, { standings: await readStandings(send, playersTable, id, now, {}), until: at + LIVE_CACHE_MS });
    }
    return leaderboards.get(id).standings;
  }

  /**
   * What `describeNow()` gives, `{ shown, …state }`, with the room of the match `shown`. The time passes during a
   * reading: it is then described again.
   */
  async function withRoom(describeNow) {
    for (;;) {
      const { shown, ...state } = describeNow();
      const room = shown && knownRoom(shown);
      if (room || !shown) return { state, room };
      await readRoom(shown);
    }
  }

  /** The followed match being played, with what is known of it, or undefined. One that is over leaves its place. */
  async function getCurrent({ matches, madeUp }) {
    const at = now();
    const started = [...matches, ...(madeUp ? [madeUp] : [])]
      .filter(({ follow, startAt }) => follow === "followed" && startAt <= at && startAt > at - PLAYED_MS).sort(byStart);
    for (const match of started) {
      const played = await getPlayed(match);
      if (!isOver(played)) return { match, played };
    }
    return undefined;
  }

  /** The state of the season at `serverNow`, and the matches to come. `current`: the match being played. */
  function describe({ agenda, matches, madeUp }, current, serverNow) {
    const ongoing = current && {
      shown: current.match,
      status: statusOf(current.match, current.played, serverNow),
      match: { ...publish(current.match), score: hasBegun(current.played) ? scoreOf(current.played) : null },
    };
    const isDown = !agenda?.readAt || serverNow - agenda.readAt > DAY_MS;
    if (isDown) return { status: "down", match: null, ...ongoing, upcoming: [] };
    const isToCome = ({ startAt, follow }) => startAt > serverNow && follow !== "withdrawn";
    const others = new Map(matches.map((match) => [matchIdOf(season, match.id), match]));
    const toCome = matches.filter(isToCome).sort(byStart);
    // A made-up match can be the next one, but it is not in the calendar.
    const next = current ? undefined : [...toCome, ...(madeUp && isToCome(madeUp) ? [madeUp] : [])].sort(byStart).find(({ follow }) => follow !== "skipped");
    const rest = toCome.filter((match) => match !== next);
    const isOpen = next?.follow === "followed" && next.startAt - serverNow <= HOUR_MS;
    return {
      shown: next,
      status: isOpen ? "open" : !next ? "none" : isPostponed(next, serverNow) ? "postponed" : "next",
      match: next ? { ...publish(next), score: null } : null,
      ...ongoing,
      upcoming: rest.filter(({ round }) => round === rest[0].round).map((match) => publish(match, others.get(match.overlaps))),
    };
  }

  /** The matches that are over, whatever becomes of the source. */
  async function getHistory() {
    const [{ matches, madeUp }, before] = await Promise.all([getCalendar(), getEarlier()]);
    const all = [...matches, ...(madeUp ? [madeUp] : [])];
    return { past: listPast(all), totals: addUp([...before, ...all]) };
  }

  async function answerSeason(isWhole) {
    const calendar = isLiveEnabled ? await getCalendar() : { matches: [] };
    const history = isWhole ? await getHistory() : {};
    const current = await getCurrent(calendar);
    const { state: { upcoming, match, ...state }, room } = await withRoom(() => {
      const serverNow = now();
      return { serverNow, isLiveEnabled, ...describe(calendar, current, serverNow) };
    });
    return respond(200, { ...state, match: match && { ...match, players: room.players }, ...(isWhole && { upcoming }), ...history });
  }

  /** The match at an address, or undefined. */
  async function findMatch(slug) {
    if (slug.length > SLUG_LENGTH || !SLUG.test(slug)) return undefined;
    const itemSeason = Number(slug.slice(0, 4)); // the season is the year
    if (itemSeason === MADE_UP_SEASON && !isPreview) return undefined;
    const known = [...kept.values()].find(({ match, until }) => match.slug === slug && now() < until);
    if (known) return known.match;
    const address = await getItem(itemSeason, slugKey(slug));
    return address && getMatch(address.matchId);
  }

  async function answerMatch(slug = "") {
    const match = await findMatch(slug);
    if (!match) return respond(404, { error: "unknown-match" });
    const other = match.overlaps && await getMatch(match.overlaps);
    const played = await getPlayed(match);
    const standings = await getStandings(match);
    const { state, room: { players, isFull } } = await withRoom(() => {
      const serverNow = now();
      return { shown: match, serverNow, isLiveEnabled, status: statusOf(match, played, serverNow), match: publish(match, other) };
    });
    const { isAbandoned: _, ...live } = played ?? {};
    const result = resultOf(match);
    return respond(200, {
      ...state, players: result?.players ?? players, isFull, live: hasBegun(played) ? live : null,
      standings: isValid(standings, now()) ? standings.rows : null,
      result: result ? { players: result.players, picks: result.picks, correct: result.correct } : null,
    });
  }

  return async function handle({ method, query }) {
    if (method !== "GET") return respond(405, { error: "method-not-allowed" }, { allow: "GET" });
    if (query?.view === "home") return answerSeason(false);
    if (query?.view === "season") return answerSeason(true);
    if (query?.view === "match") return answerMatch(query.slug);
    return respond(400, { error: "unknown-view" });
  };
}
