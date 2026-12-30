// The calendar of the football season and the score of its matches, as they are published.
// No AWS here: `send(operation, input)` performs the requests, and `now()` gives the time in ms.
import { read } from "../../ws/store.mjs";
import { countPlayers, listConnections } from "../connections.mjs";
import {
  AGENDA, DAY_MS, HOUR_MS, MADE_UP_SEASON, byStart, keyOf, matchIdOf, matchKey, readSeason, slugKey, toMatch,
} from "../matches.mjs";
import { isOnHold, readPlayed } from "../played.mjs";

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

/** Where a match is. `state`: the one that its listener wrote, undefined at first. */
function statusOf({ follow, startAt }, { state, sourceAt, heardAt } = {}, now) {
  if (follow !== "followed") return "scheduled";
  if (state?.isConfirmed) return "final";
  const phase = state?.phase ?? "before";
  if (phase === "full") return "checking";
  if (isOnHold({ phase, startAt, sourceAt, heardAt }, now)) return "hold";
  if (phase === "before") return startAt - now > HOUR_MS ? "scheduled" : "open";
  return "live";
}

const hasBegun = (played) => played?.state !== undefined && played.state.phase !== "before";
const scoreOf = ({ state: { phase, quarter, clock, totals } }) => ({ phase, quarter, clock, totals });

export function createRead({
  send, now, table, playsTable, playersTable, connectionsTable, maxConnections, season, isLiveEnabled, isPreview = false,
}) {
  let cached; // { calendar, until }, for this instance
  const kept = new Map(); // public identifier → { match, played, until }, from the oldest to the newest
  const rooms = new Map(); // public identifier → { players, isFull, until }, in the same order

  async function getCalendar() {
    const at = now();
    if (!cached || at >= cached.until) {
      const calendar = await readSeason(send, table, season); // a failure is thrown: it is never kept
      if (isPreview) calendar.madeUp = await getMadeUp();
      cached = { calendar, until: at + CACHE_MS };
    }
    return cached.calendar;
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
      kept.set(matchId, { match, played, until: at + (played?.state.isConfirmed ? CACHE_MS : LIVE_CACHE_MS) });
      if (kept.size > MAX_CACHED) kept.delete(kept.keys().next().value);
    }
    return played;
  }

  /** `{ players, isFull }` as last read, if it can still be used. Nobody can be in a room that has never opened. */
  function knownRoom({ id, follow, startAt }) {
    if (follow !== "followed" || startAt - now() > HOUR_MS) return { players: 0, isFull: maxConnections <= 0 };
    const known = rooms.get(id);
    return known && now() < known.until ? known : undefined;
  }

  async function readRoom({ id }) {
    const at = now();
    const [players, connections] = await Promise.all([
      countPlayers(send, playersTable, id), listConnections(send, connectionsTable, id, at),
    ]);
    rooms.delete(id);
    rooms.set(id, { players, isFull: connections.length >= maxConnections, until: at + LIVE_CACHE_MS });
    if (rooms.size > MAX_CACHED) rooms.delete(rooms.keys().next().value);
  }

  /** What `describe()` gives, with the room of its match. The time passes during a reading: it is then described again. */
  async function withRoom(describeNow) {
    for (;;) {
      const state = describeNow();
      const room = state.match && knownRoom(state.match);
      if (room || !state.match) return { state, room };
      await readRoom(state.match);
    }
  }

  /** The followed match being played, with what is known of it, or undefined. A confirmed one leaves its place. */
  async function getCurrent({ matches, madeUp }) {
    const at = now();
    const started = [...matches, ...(madeUp ? [madeUp] : [])]
      .filter(({ follow, startAt }) => follow === "followed" && startAt <= at && startAt > at - PLAYED_MS).sort(byStart);
    for (const match of started) {
      const played = await getPlayed(match);
      if (!played?.state.isConfirmed) return { match, played };
    }
    return undefined;
  }

  /** The state of the season at `serverNow`, and the matches to come. `current`: the match being played. */
  function describe({ agenda, matches, madeUp }, current, serverNow) {
    const shown = current && {
      status: statusOf(current.match, current.played, serverNow),
      match: { ...publish(current.match), score: hasBegun(current.played) ? scoreOf(current.played) : null },
    };
    const isDown = !agenda?.readAt || serverNow - agenda.readAt > DAY_MS;
    if (isDown) return { status: "down", match: null, ...shown, upcoming: [] };
    const isToCome = ({ startAt, follow }) => startAt > serverNow && follow !== "withdrawn";
    const others = new Map(matches.map((match) => [matchIdOf(season, match.id), match]));
    const toCome = matches.filter(isToCome).sort(byStart);
    // A made-up match can be the next one, but it is not in the calendar.
    const next = current ? undefined : [...toCome, ...(madeUp && isToCome(madeUp) ? [madeUp] : [])].sort(byStart).find(({ follow }) => follow !== "skipped");
    const rest = toCome.filter((match) => match !== next);
    const isOpen = next?.follow === "followed" && next.startAt - serverNow <= HOUR_MS;
    return {
      status: isOpen ? "open" : next ? "next" : "none",
      match: next ? { ...publish(next), score: null } : null,
      ...shown,
      upcoming: rest.filter(({ round }) => round === rest[0].round).map((match) => publish(match, others.get(match.overlaps))),
    };
  }

  async function answerSeason(isWhole) {
    const calendar = isLiveEnabled ? await getCalendar() : { matches: [] };
    const current = await getCurrent(calendar);
    const { state: { upcoming, match, ...state }, room } = await withRoom(() => {
      const serverNow = now();
      return { serverNow, isLiveEnabled, ...describe(calendar, current, serverNow) };
    });
    return respond(200, { ...state, match: match && { ...match, players: room.players }, ...(isWhole && { upcoming }) });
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
    const { state, room: { players, isFull } } = await withRoom(() => {
      const serverNow = now();
      return { serverNow, isLiveEnabled, status: statusOf(match, played, serverNow), match: publish(match, other) };
    });
    return respond(200, { ...state, players, isFull, live: hasBegun(played) ? played : null });
  }

  return async function handle({ method, query }) {
    if (method !== "GET") return respond(405, { error: "method-not-allowed" }, { allow: "GET" });
    if (query?.view === "home") return answerSeason(false);
    if (query?.view === "season") return answerSeason(true);
    if (query?.view === "match") return answerMatch(query.slug);
    return respond(400, { error: "unknown-view" });
  };
}
