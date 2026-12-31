// What the guard does with a match once it is over: it reads the final score again, abandons a match that never ended,
// puts off the one that never started, then keeps what stays without the players.
import { FOLLOWED_MS, byStart, matchIdOf } from "../matches.mjs";
import { codeOf } from "../source.mjs";
import { checkOf, readAnswer } from "./check.mjs";
import { applyFinalScore } from "./final-score.mjs";
import { isBegun, postponed } from "./schedule.mjs";

/**
 * `ask(id, live, startAt)` gives `{ entry, status, error }`: what the source says of the match. `delays`: when the
 * score is read again after the end. `arePlayersGone()`: whether nothing may be counted any more.
 */
export function createSettler({ store, season, ask, delays, now, newId, arePlayersGone, log }) {
  /** Counts the players and their picks from the match as it is written, and ranks them. */
  async function keepResult(id) {
    if (arePlayersGone()) return;
    const played = await store.getPlayed(id);
    if (!played) return;
    const { counts, isAbandoned, state: { totals: { home, away } } } = await store.rankPlayers(id, played);
    if (arePlayersGone()) return; // they may have gone during the reading: nobody would be counted
    await store.writeResult(id, played.rev, { home, away, isAbandoned, ...counts });
  }

  /** Puts off a match. Each step can be done again: a guard that stops on the way leaves the next one to finish. */
  async function postpone(match, moved, live, runId) {
    await store.reopen(match.id, live, runId);
    await store.moveMatch(moved);
    log("postponed", { matchId: matchIdOf(season, match.id), startAt: moved.startAt });
  }

  /** Reads the score again. `check`: the one that is due. Gives the match as it is now, `{ match, live }`. */
  async function readAgain(match, before, check) {
    const { id } = match;
    const matchId = matchIdOf(season, id);
    const runId = newId();
    // Written first: a guard that stops during the call has asked, and has no answer.
    const { ok } = await store.bookCheck(id, before, { runId, at: now(), check });
    if (!ok) return { match, live: before }; // another guard does it
    const { live, plays } = await store.load(id); // nobody else writes the match from now on

    const { entry, status, error } = await ask(id, live, match.startAt);
    const at = now();
    const answer = readAnswer(entry, { id, now: at, isBegun: isBegun(live) });
    const final = answer.kind === "complete" ? applyFinalScore({ live, plays, startAt: match.startAt, message: answer.message, now: at }) : undefined;
    const kind = answer.kind === "complete" && !final ? "refused" : answer.kind;
    log("check", { matchId, check, answer: kind, status, error });

    if (kind === "postponed") {
      const moved = postponed(match, answer, at);
      await postpone(match, moved, live, runId);
      return { match: moved, live: undefined };
    }
    const isAnswered = kind === "complete" || kind === "partial";
    const isLast = check === "last" && (isAnswered || live.lastTries >= delays.maxLast);
    const isNewlyAbandoned = kind === "partial" && live.phase !== "full" && !live.abandonedAt;
    const fields = {
      ...(check === "abandon" && { endedAt: at }),
      ...((kind === "complete" || (check === "abandon" && isAnswered)) && { checkedAt: at }),
      ...(isNewlyAbandoned && { abandonedAt: at }),
      ...(isLast && { frozenAt: at }),
    };
    if (final?.hasChanged || isNewlyAbandoned || check === "abandon") {
      const { plays: changes, fields: known } = final ?? applyFinalScore({ live, plays, startAt: match.startAt, now: at });
      const removed = kind === "complete" && live.abandonedAt ? ["abandonedAt"] : [];
      await store.save(id, { runId, rev: (live.rev ?? 0) + 1, fields: { ...known, ...fields }, plays: changes, removed });
    } else {
      if (isLast) await keepResult(id); // the last time: someone may have joined since the end
      if (Object.keys(fields).length > 0) await store.mark(id, runId, fields);
    }
    return { match, live: await store.getLive(id) };
  }

  /**
   * Looks after the matches that have started, `[{ id, startAt }]`. `lives`: those already read. `canAsk`: whether the
   * source may be called, for one match at most. Gives `isAsked`, the matches that are `done` and, when the list is
   * late on what is written, `moved`: the right time of some of them.
   */
  return async function settle(entries, lives, canAsk) {
    const result = { isAsked: false, done: new Set(), moved: new Map() };
    async function look({ id, startAt }) {
      const isListened = now() - startAt < FOLLOWED_MS;
      if (isListened && !lives.has(id)) return; // it could not be read, which is already logged
      const known = lives.has(id) ? lives.get(id) : await store.getLive(id);
      const isConfirmed = known?.state !== undefined && JSON.parse(known.state).isConfirmed;
      if (isListened && !known?.endedAt && !isConfirmed) return;
      let match = await store.getMatch(id);
      if (match?.follow !== "followed") return;
      let live = known;
      if (match.startAt !== startAt) result.moved.set(id, match.startAt);
      if (match.startAt > now()) return;

      const check = checkOf(live, match.startAt, now(), delays);
      if (check === "freeze") {
        await keepResult(id);
        await store.mark(id, live.runId, { frozenAt: now() });
        live = await store.getLive(id);
      } else if (check && canAsk && !result.isAsked) {
        result.isAsked = true;
        ({ match, live } = await readAgain(match, live, check));
        if (match.startAt !== startAt) result.moved.set(id, match.startAt);
        if (match.startAt > now()) return;
        match = await store.getMatch(id);
      }

      const state = live?.state && JSON.parse(live.state);
      const isStale = (state?.isConfirmed || live?.abandonedAt || live?.frozenAt) && match.resultRev !== live.rev;
      if (isStale) await keepResult(id);
      if (live?.frozenAt && (!isStale || arePlayersGone())) result.done.add(id);
    }
    // Apart from each other: a match that fails does not hold the others.
    for (const entry of [...entries].sort(byStart)) {
      try {
        await look(entry);
      } catch (error) {
        log("settle-failed", { matchId: matchIdOf(season, entry.id), error: codeOf(error) }); // tried again at the next minute
      }
    }
    return result;
  };
}
