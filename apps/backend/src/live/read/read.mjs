// The calendar of the football season, as it is published.
// No AWS here: `send(operation, input)` performs the requests, and `now()` gives the time in ms.
import { read } from "../../ws/store.mjs";
import { DAY_MS, HOUR_MS, byStart, keyOf, matchIdOf, matchKey, readSeason, slugKey, toMatch } from "../matches.mjs";

const CACHE_MS = 60_000;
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

export function createRead({ send, now, table, season, isLiveEnabled }) {
  let cached; // { calendar, until }, for this instance

  async function getCalendar() {
    const at = now();
    if (!cached || at >= cached.until) {
      const calendar = await readSeason(send, table, season); // a failure is thrown: it is never kept
      cached = { calendar, until: at + CACHE_MS };
    }
    return cached.calendar;
  }

  async function getItem(itemSeason, sk) {
    const { Item } = await send("GetItem", { TableName: table, Key: keyOf(itemSeason, sk) });
    return read(Item);
  }
  /** A match by its public identifier, `2027-40308`, or undefined. */
  async function getMatch(matchId) {
    const [itemSeason, id] = matchId.split("-");
    const item = await getItem(itemSeason, matchKey(id));
    return item && toMatch(item);
  }

  /** The state of the season at `serverNow`, and the matches to come. */
  function describe({ agenda, matches }, serverNow) {
    if (!agenda?.readAt || serverNow - agenda.readAt > DAY_MS) return { status: "down", match: null, upcoming: [] };
    const others = new Map(matches.map((match) => [matchIdOf(season, match.id), match]));
    const toCome = matches.filter(({ startAt, follow }) => startAt > serverNow && follow !== "withdrawn").sort(byStart);
    const next = toCome.find(({ follow }) => follow !== "skipped");
    const rest = toCome.filter((match) => match !== next);
    const isOpen = next?.follow === "followed" && next.startAt - serverNow <= HOUR_MS;
    return {
      status: isOpen ? "open" : next ? "next" : "none",
      match: next ? publish(next) : null,
      upcoming: rest.filter(({ round }) => round === rest[0].round).map((match) => publish(match, others.get(match.overlaps))),
    };
  }

  async function answerSeason(isWhole) {
    const calendar = isLiveEnabled ? await getCalendar() : { matches: [] };
    const serverNow = now();
    const { upcoming, ...state } = describe(calendar, serverNow);
    return respond(200, { serverNow, isLiveEnabled, ...state, ...(isWhole && { upcoming }) });
  }

  async function answerMatch(slug = "") {
    const isKnown = slug.length <= SLUG_LENGTH && SLUG.test(slug);
    const address = isKnown ? await getItem(slug.slice(0, 4), slugKey(slug)) : undefined; // the season is the year
    const match = address && await getMatch(address.matchId);
    if (!match) return respond(404, { error: "unknown-match" });
    const other = match.overlaps && await getMatch(match.overlaps);
    return respond(200, { serverNow: now(), isLiveEnabled, match: publish(match, other) });
  }

  return async function handle({ method, query }) {
    if (method !== "GET") return respond(405, { error: "method-not-allowed" }, { allow: "GET" });
    if (query?.view === "home") return answerSeason(false);
    if (query?.view === "season") return answerSeason(true);
    if (query?.view === "match") return answerMatch(query.slug);
    return respond(400, { error: "unknown-view" });
  };
}
