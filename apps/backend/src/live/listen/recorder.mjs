// Records what a listener receives, on the preview only, apart from the match: a failure here never reaches it.
import { attempt, number, text } from "../../ws/store.mjs";
import { codeOf } from "../source.mjs";

const WRITE_EVERY_MS = 15_000;
const RETRY_MS = 1_000;
const LAST_TRIES = 3;
const MAX_KEPT = 2_000;         // messages in memory
const MAX_BYTES = 40_000 - 500; // of the messages of an item: the other fields take less than 500 bytes

/** `draw()` gives a whole number from 0 to 999. `log(fields)` is called once at most. */
export function createRecorder({ send, table, matchId, listener, expiresAt, now, wait, draw, log }) {
  let pending = []; // { receivedAt, json, bytes }
  // The item being written. After a failure the same one is sent again, since it may have been written.
  let trying;       // { n, messages }
  let isSending = false;
  let takenAt;
  let lastN = 0;
  let lost = 0;
  let error;

  function forgetOldest() {
    while ((trying?.messages.length ?? 0) + pending.length > MAX_KEPT) {
      if (trying && !isSending) {
        lost += trying.messages.length;
        trying = undefined;
      } else {
        pending.shift();
        lost += 1;
      }
    }
  }

  function nextItem() {
    let bytes = 2; // the brackets
    let count = 0;
    while (count < pending.length && bytes + pending[count].bytes + 1 <= MAX_BYTES) {
      bytes += pending[count].bytes + 1;
      count += 1;
    }
    const messages = pending.splice(0, count);
    lastN = Math.max(messages[0].receivedAt * 1000 + draw(), lastN + 1);
    return { n: lastN, messages };
  }

  const put = ({ n, messages }) => attempt(send("PutItem", {
    TableName: table,
    Item: {
      runId: text(matchId), n: number(n), listener: text(listener), takenAt: number(takenAt),
      messages: text(`[${messages.map(({ json }) => json).join(",")}]`), expiresAt: number(expiresAt),
    },
    // Another listener may have received something in the same millisecond, with the same number.
    ConditionExpression: "attribute_not_exists(#n) OR #listener = :listener",
    ExpressionAttributeNames: { "#n": "n", "#listener": "listener" },
    ExpressionAttributeValues: { ":listener": text(listener) },
  }));

  /** Writes what is kept, until a failure or `isOver()`. True once everything is written. */
  async function flush(isOver) {
    while (trying || pending.length > 0) {
      if (isOver()) return false;
      trying ??= nextItem();
      isSending = true;
      try {
        if ((await put(trying)).ok) trying = undefined;
        else trying.n = lastN += 1;
      } catch (e) {
        error = codeOf(e);
        return false;
      } finally {
        isSending = false;
        forgetOldest();
      }
    }
    return true;
  }

  return {
    /** `messages`: `[{ event, data }]`, as received on the connection number `connection`. */
    add(connection, receivedAt, messages) {
      for (const { event, data } of messages) {
        const json = JSON.stringify({ connection, receivedAt, event, data });
        const bytes = Buffer.byteLength(json);
        if (bytes + 3 > MAX_BYTES) lost += 1; // it would not fit in an item
        else pending.push({ receivedAt, json, bytes });
      }
      forgetOldest();
    },

    /** The listener has taken the lease: until then, nothing is written. */
    start(at) { takenAt = at; },

    async run(signal) {
      while (!signal.aborted) {
        await wait(WRITE_EVERY_MS, signal);
        if (takenAt !== undefined) await flush(() => signal.aborted);
      }
    },

    /** The last write, once `run` is over. Nothing is sent after `limitAt`. */
    async finish(limitAt) {
      if (takenAt === undefined) return;
      const isOver = () => now() >= limitAt;
      for (let i = 1; !(await flush(isOver)) && !isOver() && i < LAST_TRIES; i++) await wait(RETRY_MS);
      lost += (trying?.messages.length ?? 0) + pending.length;
      if (error || lost > 0) log({ error, lost });
    },
  };
}
