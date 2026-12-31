// Sends the match to its room, apart from the writes: whatever happens here, the listener goes on.
import { listConnections, removeConnection } from "../connections.mjs";
import { createSender } from "../sender.mjs";
import { codeOf } from "../source.mjs";

const RETRY_MS = 1_000;
const LAST_TRIES = 3;

/**
 * One message at a time. What is written in the meantime goes together in the next one, whose `from` is the revision
 * that the previous one gave: a page that has at least this one can apply `changed`, any other asks for the match.
 * `onGiven()` is called each time the room was given a revision.
 */
export function createRoom({ send, table, matchId, post, now, wait, log, onGiven }) {
  const sendToAll = createSender({ post, wait });
  const count = { sent: 0, failed: 0 };
  let from;
  let sentRev; // like `from`, once every message has left
  let latest;  // { rev, fields }: what was written last
  let given;   // the one that the room was given last
  let changes = new Map(); // number → play, or null once removed: since `from`
  let isClosed = false;
  let limitAt = Infinity;
  let running;

  async function push({ rev, fields }) {
    const changed = changes;
    changes = new Map();
    let connectionIds;
    try {
      // After the write: someone who arrives later finds this revision in the table.
      connectionIds = await listConnections(send, table, matchId, now());
    } catch (error) {
      changes = new Map([...changed, ...changes]);
      throw error;
    }
    if (isClosed) return;
    const message = {
      type: "live", from, rev, state: JSON.parse(fields.state), closed: JSON.parse(fields.closed),
      changed: [...changed].map(([n, play]) => ({ n, play })), sourceAt: fields.sourceAt ?? null,
      heardAt: fields.heardAt ?? null, serverNow: now(),
    };
    from = rev;
    const { sent, failed, gone, error } = await sendToAll(connectionIds, message);
    count.sent += sent;
    count.failed += failed;
    sentRev = rev;
    onGiven?.();
    if (failed > 0) log("send-failed", { failed, error });
    if (now() >= limitAt) return;
    await Promise.all(gone.map((connectionId) => removeConnection(send, table, matchId, connectionId)));
  }

  /** Until the room has the last revision, or cannot be read: the next write then tries again. */
  async function run() {
    while (!isClosed && given !== latest && now() < limitAt) {
      const target = latest;
      const before = from;
      try {
        await push(target);
      } catch (error) {
        log("room-failed", { error: codeOf(error) });
      }
      if (from !== before) given = target; // it was sent, even if a dead connection could not be removed
      else if (latest === target) return;
    }
  }
  const start = () => {
    running ??= run().finally(() => { running = undefined; });
    return running;
  };

  return {
    count,
    /** The lease is taken: `rev` is the revision that this listener starts from. */
    open(rev) { from = sentRev = rev; },

    /** Whether the room was given this revision, or a later one. */
    isGiven: (rev) => sentRev >= rev,

    /** The match was written. `plays`: `[n, play | null]`, all those that changed since the previous success. */
    written(rev, { fields, plays }) {
      latest = { rev, fields };
      for (const [n, play] of plays) changes.set(n, play);
      start();
    },

    /** Another listener has the lease. */
    close() { isClosed = true; },

    /** Sends what is left. Nothing starts after `until`. */
    async finish(until) {
      limitAt = until;
      for (let i = 0; i < LAST_TRIES; i++) {
        await start();
        if (isClosed || given === latest || now() >= limitAt) return;
        if (i < LAST_TRIES - 1) await wait(RETRY_MS);
      }
    },
  };
}
