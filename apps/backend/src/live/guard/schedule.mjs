// Which matches are followed, and when the calendar is read again. Pure: the time is always given.
import { DAY_MS, HOUR_MS, byStart, matchIdOf } from "../matches.mjs";

const GAP_MS = 170 * 60_000;  // between the starts of two followed matches: only one is followed at a time
const FREEZE_MS = HOUR_MS;    // the room opens one hour before the start: the choice no longer changes
const READ_EVERY_MS = 6 * HOUR_MS;

const isText = (value) => typeof value === "string" && value.trim() !== "";

/** `2027-03-17 19:30:00` → `2027-03-17T19:30`, or undefined if it is not a real date. */
function readLocalTime(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return undefined;
  const local = value.replace(" ", "T");
  const time = Date.parse(`${local}Z`);
  if (Number.isNaN(time) || !new Date(time).toISOString().startsWith(local)) return undefined; // the 30th of February
  return local.slice(0, 16);
}

/** `2027-03-17-sydney-v-geelong`: the date at the ground, and the names given by the source. */
const slugOf = (localTime, home, away) => `${localTime.slice(0, 10)} ${home} v ${away}`
  .normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/** A match, from an entry of the source. Undefined if it is not one yet: the finals have no teams at first. */
export function readGame(entry) {
  const { id, round, roundname, unixtime, localtime, hteam: home, ateam: away, venue } = entry ?? {};
  const localTime = readLocalTime(localtime);
  if (!Number.isInteger(id) || !Number.isInteger(round) || !Number.isFinite(unixtime) || !localTime) return undefined;
  if (![home, away, venue].every(isText)) return undefined;
  return {
    id, round, roundName: isText(roundname) ? roundname : `Round ${round}`, home, away, venue,
    startAt: Math.round(unixtime * 1000), // the true time: `localtime` is only the time at the ground
    localTime, slug: slugOf(localTime, home, away),
  };
}

/** Whether a match has started, from its live item. */
export const isBegun = (live) => live?.phase !== undefined && live.phase !== "before";

/** A followed match whose room has opened: its address, its players and their picks stay, whatever its new time is. */
const isKept = ({ follow, startAt, postponedAt }, now) => follow === "followed" && (postponedAt !== undefined || startAt - now <= FREEZE_MS);

/** The match at its new time. More than one hour away, its room closes until then. */
export const postponed = (match, { startAt, localTime }, now) => (
  { ...match, startAt, localTime, ...(startAt - now > FREEZE_MS && { postponedAt: now }) }
);

/** The followed matches whose room has opened, and that the source gives at another time to come. */
export function listMoved({ games, recorded, now }) {
  const times = new Map(games.map(({ id, startAt }) => [id, startAt]));
  return recorded.filter((match) => isKept(match, now) && times.get(match.id) > now && times.get(match.id) !== match.startAt);
}

/**
 * Every match of the season with its `follow`, from the matches just read and those already recorded.
 * A followed or skipped match is frozen one hour before its recorded start, and stays so once it is over:
 * the source no longer gives it, but it still counts as a followed match. `movable`: the identifiers of those that
 * listMoved() gives and that have not started. They only change their time.
 */
export function planSeason({ season, games, recorded, now, movable = new Set() }) {
  const isFrozen = (match) => isKept(match, now) || (match.follow === "skipped" && match.startAt - now <= FREEZE_MS);
  const given = new Map(games.map((game) => [game.id, game]));
  const frozen = recorded.filter(isFrozen).map((match) => (movable.has(match.id) ? postponed(match, given.get(match.id), now) : match));
  const settled = new Set(frozen.map(({ id }) => id));
  const open = [...given.values()].filter(({ id }) => !settled.has(id)).sort(byStart);
  for (const { id } of open) settled.add(id);
  const withdrawn = recorded.filter(({ id }) => !settled.has(id))
    .map(({ overlaps, ...match }) => ({ ...match, follow: "withdrawn" }));

  // The source gives the same time to several matches of a round until their times are confirmed.
  // A match that was put off says nothing of the others: it may meet one of them, whose time is right.
  const times = new Set(frozen.filter(({ postponedAt }) => postponedAt === undefined).map(({ round, startAt }) => `${round} ${startAt}`));
  const unconfirmedRounds = new Set();
  for (const { round, startAt } of open) {
    const time = `${round} ${startAt}`;
    if (times.has(time)) unconfirmedRounds.add(round);
    times.add(time);
  }

  const followed = frozen.filter(({ follow }) => follow === "followed");
  const kept = new Set(followed);
  const known = new Map(recorded.map((match) => [match.id, match]));
  const chosen = open.map((game) => {
    if (unconfirmedRounds.has(game.round)) return { ...game, follow: "unconfirmed" };
    // Already followed at this time, it can only meet a kept match that was put off: both are played.
    const { follow, startAt: knownAt } = known.get(game.id) ?? {};
    const isSettled = follow === "followed" && knownAt === game.startAt;
    const [first] = followed.filter((match) => Math.abs(match.startAt - game.startAt) < GAP_MS && !(isSettled && kept.has(match))).sort(byStart);
    if (first) return { ...game, follow: "skipped", overlaps: matchIdOf(season, first.id) };
    followed.push(game);
    return { ...game, follow: "followed" };
  });
  return [...frozen, ...withdrawn, ...chosen];
}

/** When to read the calendar after a success: every 6 hours, then every hour on the day before a followed match. */
export function nextReadAt(matches, now) {
  const days = matches.filter(({ follow, startAt }) => follow === "followed" && startAt > now).map(({ startAt }) => startAt - DAY_MS);
  if (days.some((day) => day <= now)) return now + HOUR_MS;
  return Math.min(now + READ_EVERY_MS, ...days);
}
