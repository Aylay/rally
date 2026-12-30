// Ranks the players and sends the leaderboard to the room, apart from the writes of the match: whatever happens here,
// the listener goes on. One leaderboard at a time, and the next one takes the last state.
import { listConnections, removeConnection, countPlayers } from "../connections.mjs";
import { answersIn } from "../made-up.mjs";
import { createSender } from "../sender.mjs";
import { codeOf } from "../source.mjs";
import { messageOf, rankPlayers, readPlayers, readStandings, recordStandings } from "../standings.mjs";

const RETRY_MS = 1_000;
const LAST_TRIES = 3;
const MAX_READINGS = 3; // of the players who keep joining while the same leaderboard is made

/** `isGiven(rev)`: whether the room was given this revision of the match, which comes before its leaderboard. */
export function createStandings({ send, playersTable, connectionsTable, matchId, expiresAt, post, now, wait, log, isGiven }) {
  const sendToAll = createSender({ post, wait });
  const recording = { send, table: playersTable, matchId, now, expiresAt };
  let answers;  // those of the last state seen
  let target;   // { rev, state, closed }: what to rank
  let ranked;   // the target that was ranked last
  let pending;  // the leaderboard to send
  let readings = 0;
  let sentRev;
  let isClosed = false;
  let limitAt = Infinity;
  let running;
  const isOver = () => isClosed || now() >= limitAt;

  async function rank(played) {
    const players = await readPlayers(send, playersTable, matchId, now);
    if (isOver()) return;
    if (played.isFirst) {
      // What the previous listener has recorded, but may not have sent before it stopped.
      const recorded = await readStandings(send, playersTable, matchId, now);
      if (isOver()) return;
      if (recorded && JSON.stringify(recorded.rows) === JSON.stringify(rankPlayers(matchId, played, players).rows)) {
        pending = recorded.rev === sentRev ? undefined : recorded;
        ranked = played;
        return;
      }
    }
    pending = await recordStandings(recording, played, players);
    ranked = played;
  }

  /** Someone who joined since the leaderboard was made would leave the pages with it: it is made again. */
  async function isWhole({ players }) {
    if (readings >= MAX_READINGS || await countPlayers(send, playersTable, matchId, now()) === players) return true;
    readings += 1;
    ranked = undefined;
    target = { ...target, isFirst: false };
    return false;
  }

  async function push(standings) {
    if (!await isWhole(standings) || isOver()) return;
    const connectionIds = await listConnections(send, connectionsTable, matchId, now());
    if (isOver()) return;
    const message = messageOf(standings, now());
    pending = undefined;
    if (!message) return;
    const { failed, gone, error } = await sendToAll(connectionIds, message);
    sentRev = standings.rev;
    if (failed > 0) log("send-failed", { failed, error });
    if (isOver()) return;
    await Promise.all(gone.map((connectionId) => removeConnection(send, connectionsTable, matchId, connectionId)));
    if (!isOver()) await isWhole(standings);
  }

  async function run() {
    try {
      while (!isOver()) {
        if (target !== ranked) await rank(target);
        else if (pending && isGiven(pending.rev)) await push(pending);
        else return;
      }
    } catch (error) {
      log("standings-failed", { error: codeOf(error) }); // tried again at the next write
    }
  }
  const start = () => {
    running ??= run().finally(() => { running = undefined; });
    return running;
  };
  const isDone = () => target === ranked && !pending;

  return {
    /** The revision of the last leaderboard sent. It is written with the match, for the next listener. */
    get sentRev() { return sentRev; },

    /** The lease is taken. `match`: as it is written. `lastSentRev`: of the previous listener. */
    open(match, lastSentRev) {
      sentRev = lastSentRev;
      answers = JSON.stringify(answersIn(match.state));
      target = { ...match, isFirst: true };
      start();
    },

    /** The match was written. */
    written(rev, { state, closed }) {
      const next = JSON.stringify(answersIn(state));
      if (next !== answers) {
        answers = next;
        readings = 0;
        target = { rev, state, closed };
      }
      if (!isDone()) start();
    },

    /** The room was given a revision of the match. */
    given() { if (!isDone()) start(); },

    /** Another listener has the lease. */
    close() { isClosed = true; },

    /** Sends the last one. Nothing starts after `until`. */
    async finish(until) {
      limitAt = until;
      for (let i = 0; i < LAST_TRIES; i++) {
        await running;
        if (isOver() || isDone()) return;
        await start();
        if (isOver() || isDone()) return;
        if (i < LAST_TRIES - 1) await wait(RETRY_MS);
      }
    },
  };
}
