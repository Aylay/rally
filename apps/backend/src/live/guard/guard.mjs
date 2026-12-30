// The guard of the calendar, without AWS. Started every minute, it first looks after the listeners of the
// matches being played, then only calls the source when a reading is due. On the preview, it also starts and
// looks after the made-up matches.
import { MADE_UP_SEASON } from "../matches.mjs";
import { checkContact, codeOf, fetchGames } from "../source.mjs";
import { createLauncher, listWatched } from "./launch.mjs";
import { nextReadAt, planSeason, readGame } from "./schedule.mjs";
import { createStart } from "./start.mjs";
import { createGuardStore, hasChanged } from "./store.mjs";

const RETRY_MS = [10, 20, 40, 60].map((minutes) => minutes * 60_000); // after 1, 2, 3, then 4 failures or more

const log = (reason, fields) => console.log(JSON.stringify({ route: "live-guard", reason, ...fields }));

export function createGuard({ isPreview = false, isLiveEnabled, send, table, season, readContact, fetch, now, wait, newId, startListener, calendarUrl, calendarLimitMs }) {
  const store = createGuardStore({ send, table, season, now, wait });
  const launchDue = createLauncher({ store, season, now, newId, startListener, log });

  const madeUp = { season: MADE_UP_SEASON, store: createGuardStore({ send, table, season: MADE_UP_SEASON, now, wait }) };
  const launchMadeUp = createLauncher({ ...madeUp, now, newId, startListener, log });
  const start = createStart({ isPreview, isLiveEnabled, ...madeUp, launchDue: launchMadeUp, now, log });

  /** A failure is logged, never thrown: the calendar does not depend on the made-up matches. */
  async function watchMadeUp() {
    try {
      await launchMadeUp((await madeUp.store.getAgenda())?.watch);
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
    await launchDue(agenda?.watch);
    if (isPreview) await watchMadeUp();
    if (agenda && at < agenda.dueAt) return;

    // The failure is written first: a guard that loses the race, or stops on the way, has nothing else to write.
    const failures = (agenda?.failures ?? 0) + 1;
    const { ok } = await store.reserve(agenda, { failures, dueAt: at + RETRY_MS[Math.min(failures, RETRY_MS.length) - 1] });
    if (!ok) return;

    const { contact, reason } = await checkContact(readContact);
    if (reason) return log(reason);
    const { status, games: entries, error } = await fetchGames({ fetch, url: calendarUrl, contact, limitMs: calendarLimitMs });
    if (!entries) return log("calendar-failed", { status, error });

    const readAt = now();
    const games = entries.map(readGame).filter(Boolean);
    const recorded = await store.listMatches();
    const isUpcoming = ({ startAt }) => startAt > readAt;
    if (games.length === 0 && recorded.some((match) => isUpcoming(match) && match.follow !== "withdrawn")) {
      return log("calendar-failed", { status, error: "NoMatch" });
    }

    const matches = planSeason({ season, games, recorded, now: readAt });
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
      await store.writeMatch(match);
      written += 1;
    }
    // Last: until then, the reading has failed.
    await store.writeAgenda({ readAt, dueAt: nextReadAt(matches, readAt), watch: listWatched(matches, readAt) });

    const count = (follow) => matches.filter((match) => isUpcoming(match) && match.follow === follow).length;
    log("calendar", {
      status, games: entries.length, ignored: entries.length - games.length,
      followed: count("followed"), skipped: count("skipped"), unconfirmed: count("unconfirmed"), withdrawn: count("withdrawn"),
      written,
    });
  };
}
