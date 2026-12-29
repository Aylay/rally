// When the guard starts a listener. A Lambda lives 15 minutes at most: a new listener is started every
// 12 minutes, and as soon as the lease of the previous one has run out.
import { HOUR_MS, MAX_OPENS, byStart, matchIdOf } from "../matches.mjs";
import { codeOf } from "../source.mjs";

const MINUTE_MS = 60_000;
const MAX_WATCHED = 10;
const EARLY_MS = 10 * MINUTE_MS;   // a match is listened to from this long before its start
const FOLLOWED_MS = 5 * HOUR_MS;   // and until this long after it, at most
const RELAY_MS = 12 * MINUTE_MS;
const LAUNCH_GAP_MS = 90_000;      // the time given to a listener to take the lease

/** The followed matches that may have to be listened to before the next reading of the calendar. */
export const listWatched = (matches, now) => matches
  .filter(({ follow, startAt }) => follow === "followed" && startAt > now - FOLLOWED_MS)
  .sort(byStart).slice(0, MAX_WATCHED).map(({ id, startAt }) => ({ id, startAt }));

/** Why a listener must be started now, or undefined. `live`: the live item of the match, undefined at first. */
export function causeOf(live, now) {
  const { runId, runUntil = 0, runSince, launchedAt, blockedUntil = 0, opens = 0, endedAt } = live ?? {};
  if (endedAt || blockedUntil > now || opens >= MAX_OPENS) return undefined;
  if (launchedAt && now - launchedAt < LAUNCH_GAP_MS) return undefined;
  if (!runId) return "start";
  if (runUntil <= now) return "lost";
  return now - runSince >= RELAY_MS ? "relay" : undefined;
}

export function createLauncher({ store, season, now, newId, startListener, log }) {
  async function launch({ id, startAt }) {
    const matchId = matchIdOf(season, id);
    try {
      const live = await store.getLive(id);
      const launchedAt = now();
      const cause = causeOf(live, launchedAt);
      if (!cause) return;
      const launchId = newId();
      if (!(await store.bookLaunch(id, live, { launchId, launchedAt })).ok) return; // another guard did it
      await startListener({ matchId, launchId, startAt });
      log("launch", { matchId, cause });
    } catch (error) {
      log("launch-failed", { matchId, error: codeOf(error) }); // tried again after LAUNCH_GAP_MS
    }
  }

  /** A failure is logged, never thrown. `watch`: the list written in the agenda, missing until the calendar is read. */
  return async function launchDue(watch = "[]") {
    const at = now();
    const isDue = ({ startAt }) => startAt <= at + EARLY_MS && startAt > at - FOLLOWED_MS;
    await Promise.all(JSON.parse(watch).filter(isDue).map(launch)); // one failure does not stop the others
  };
}
