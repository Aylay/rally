// The guard of the calendar, without AWS. Started every minute, it first looks after the listeners of the
// matches being played, then after the matches that are over, and only calls the source when a check or a reading is
// due: once at most. On the preview, it also starts and looks after the made-up matches.
import { gameOf, parseScript } from "../made-up.mjs";
import { FOLLOWED_MS, MADE_UP_SEASON, matchIdOf } from "../matches.mjs";
import { checkContact, codeOf, fetchGames } from "../source.mjs";
import { isExpired } from "../standings.mjs";
import { FULL_CHECK, MADE_UP_CHECK } from "./check.mjs";
import { createLauncher, listSettling, listWatched } from "./launch.mjs";
import { isBegun, listMoved, nextReadAt, planSeason, readGame } from "./schedule.mjs";
import { createSettler } from "./settle.mjs";
import { createStart } from "./start.mjs";
import { createGuardStore, hasChanged } from "./store.mjs";

const MINUTE_MS = 60_000;
const BLOCK_MS = 10 * MINUTE_MS; // after a refusal of the source
const LATE_READ_MS = 15 * MINUTE_MS; // between two readings, while a followed match is late
const RETRY_MS = [10, 20, 40, 60].map((minutes) => minutes * MINUTE_MS); // after 1, 2, 3, then 4 failures or more

const log = (reason, fields) => console.log(JSON.stringify({ route: "live-guard", reason, ...fields }));

const isRefusal = (status) => status >= 400 && status < 500;

/** The matches of both lists that have started, each once. */
function listStarted({ watch = [], settling = [] } = {}, now) {
  return [...new Map([...settling, ...watch].map((entry) => [entry.id, entry])).values()].filter(({ startAt }) => startAt <= now);
}

/** Whether a match that should have started has not, although somebody listens to it. */
const isLate = ({ watch }, lives, now) => watch.some(({ id, startAt }) => startAt <= now && now - startAt < FOLLOWED_MS
  && lives.has(id) && !isBegun(lives.get(id)) && !lives.get(id)?.endedAt);

/**
 * `gameUrl(id)` gives the address of a single match, on the same server as the calendar. `playersExpireAt`: in seconds.
 */
export function createGuard({
  isPreview = false, isLiveEnabled, send, table, playsTable, playersTable, playersExpireAt, season, readContact, fetch, now, wait, newId,
  startListener, calendarUrl, gameUrl, calendarLimitMs,
}) {
  const storeOf = (itsSeason) => createGuardStore({ send, table, playsTable, playersTable, playersExpireAt, season: itsSeason, now, wait });
  const arePlayersGone = () => isExpired(playersExpireAt, now());
  const store = storeOf(season);
  const launchDue = createLauncher({ store, season, now, newId, startListener, log });

  /** Calls the source once. A refusal stops every call for a while. */
  async function callOnce(contact, url) {
    const answer = await fetchGames({ fetch, url, contact, limitMs: calendarLimitMs });
    if (isRefusal(answer.status)) await store.blockSource(now() + BLOCK_MS);
    return answer;
  }
  async function askSource(id) {
    const { contact, reason } = await checkContact(readContact);
    if (reason) return { status: null, error: reason };
    const { status, games, error } = await callOnce(contact, gameUrl(id));
    return { entry: games?.length === 1 ? games[0] : undefined, status, error };
  }
  const settle = createSettler({ store, season, ask: askSource, delays: FULL_CHECK, now, newId, arePlayersGone, log });

  const madeUp = { season: MADE_UP_SEASON, store: storeOf(MADE_UP_SEASON) };
  /** Nobody is called: the answer comes from the script. */
  async function askScript(id, live, startAt) {
    const script = parseScript(live.script);
    return script ? { entry: { id, ...gameOf(script, startAt, now()) } } : { error: "script-invalid" };
  }
  const settleMadeUp = createSettler({ ...madeUp, ask: askScript, delays: MADE_UP_CHECK, now, newId, arePlayersGone, log });
  const launchMadeUp = createLauncher({ ...madeUp, now, newId, startListener, log });
  const start = createStart({ isPreview, isLiveEnabled, ...madeUp, launchDue: launchMadeUp, now, log });

  /** A failure is logged, never thrown: the calendar does not depend on the made-up matches. */
  async function watchMadeUp() {
    try {
      const agenda = await madeUp.store.getAgenda();
      const lives = await launchMadeUp(agenda?.watch ?? []);
      await settleMadeUp(listStarted(agenda, now()), lives, true);
    } catch (error) {
      log("made-up-failed", { error: codeOf(error) });
    }
  }

  /** `event`: the command `{ script, … }` starts a made-up match. Anything else is the call of every minute. */
  return async function guard(event) {
    if (typeof event === "object" && event !== null && Object.hasOwn(event, "script")) return start(event);
    if (!isLiveEnabled) return;
    const at = now();
    const agenda = await store.getAgenda();
    const lives = await launchDue(agenda?.watch ?? []);
    if (isPreview) await watchMadeUp();

    const isBlocked = agenda?.blockedUntil > at;
    const { isAsked, done, moved } = await settle(listStarted(agenda, at), lives, !isBlocked);
    // The time of a match was changed, and the lists do not know it yet.
    if (moved.size > 0) {
      const all = [...agenda.watch, ...agenda.settling].map((entry) => ({ ...entry, follow: "followed", startAt: moved.get(entry.id) ?? entry.startAt }));
      const matches = [...new Map(all.map((match) => [match.id, match])).values()];
      agenda.watch = listWatched(matches, at);
      agenda.settling = listSettling(matches, matches, agenda.watch, done, at);
      await store.writeAgenda({ watch: agenda.watch, settling: agenda.settling });
    }

    if (isAsked || isBlocked) return;
    const isReadLate = agenda && !agenda.failures && at - agenda.readAt >= LATE_READ_MS && isLate(agenda, lives, at);
    if (agenda && at < agenda.dueAt && !isReadLate) return;

    // The failure is written first: a guard that loses the race, or stops on the way, has nothing else to write.
    const failures = (agenda?.failures ?? 0) + 1;
    const { ok } = await store.reserve(agenda, { failures, dueAt: at + RETRY_MS[Math.min(failures, RETRY_MS.length) - 1] });
    if (!ok) return;

    const { contact, reason } = await checkContact(readContact);
    if (reason) return log(reason);
    const { status, games: entries, error } = await callOnce(contact, calendarUrl);
    if (!entries) return log("calendar-failed", { status, error });

    const readAt = now();
    const games = entries.map(readGame).filter(Boolean);
    const recorded = await store.listMatches();
    const isUpcoming = ({ startAt }) => startAt > readAt;
    if (games.length === 0 && recorded.some((match) => isUpcoming(match) && match.follow !== "withdrawn")) {
      return log("calendar-failed", { status, error: "NoMatch" });
    }

    // Those that the source has moved since their room opened. One that has started stays as it is.
    const movable = new Map();
    for (const { id } of listMoved({ games, recorded, now: readAt })) {
      const live = await store.getLive(id);
      if (!isBegun(live) && !live?.frozenAt) movable.set(id, live);
    }
    const matches = planSeason({ season, games, recorded, now: readAt, movable });
    const watch = listWatched(matches, readAt);
    const lists = { watch, settling: listSettling(matches, listStarted(agenda, readAt), watch, done, readAt) };
    // The lists first: at its old time, a match that was moved must not be listened to.
    if (movable.size > 0) await store.writeAgenda(lists);
    const before = new Map(recorded.map((match) => [match.id, match]));
    // The followed matches come last: if the guard stops on the way, a match that is no longer
    // followed is not left as such beside the one that replaces it.
    const changed = matches.filter((match) => hasChanged(match, before.get(match.id)))
      .sort((a, b) => (a.follow === "followed") - (b.follow === "followed"));
    let written = 0; // addresses and matches
    for (const match of changed) {
      if (match.slug !== before.get(match.id)?.slug) {
        await store.writeSlug(match); // before the match, whose address must always exist
        written += 1;
      }
      if (movable.has(match.id)) {
        const live = movable.get(match.id);
        if (live?.endedAt) await store.reopen(match.id, live);
        await store.moveMatch(match);
        log("postponed", { matchId: matchIdOf(season, match.id), startAt: match.startAt });
      } else await store.writeMatch(match);
      written += 1;
    }
    // Last: until then, the reading has failed.
    await store.writeAgenda({ readAt, dueAt: nextReadAt(matches, readAt), failures: 0, ...lists });

    const count = (follow) => matches.filter((match) => isUpcoming(match) && match.follow === follow).length;
    log("calendar", {
      status, games: entries.length, ignored: entries.length - games.length,
      followed: count("followed"), skipped: count("skipped"), unconfirmed: count("unconfirmed"), withdrawn: count("withdrawn"),
      written,
    });
  };
}
