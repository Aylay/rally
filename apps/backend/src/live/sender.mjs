// Sends a message to connections of the room. A connection that does not answer does not hold the others.
import { createChannel } from "../ws/channel.mjs";

const SEND_LIMIT_MS = 3_000;

/** `post(input, signal)` performs the request. `wait(ms, signal)` resolves after `ms`, or once `signal` is aborted. */
export function createSender({ post, wait }) {
  /** Resolves to false when the connection is dead. Any other failure is thrown, the time limit included. */
  async function sendTo(connectionId, message) {
    const closing = new AbortController();
    const { signal } = closing;
    const limit = async () => {
      await wait(SEND_LIMIT_MS, signal);
      throw new DOMException("time limit", "TimeoutError");
    };
    try {
      return await Promise.race([createChannel((input) => post(input, signal)).send(connectionId, message), limit()]);
    } finally {
      closing.abort();
    }
  }

  /** Never throws. `gone`: the dead connections. `error`: the name of the first other failure. */
  return async function sendToAll(connectionIds, message) {
    const result = { sent: 0, failed: 0, gone: [], error: undefined };
    await Promise.all(connectionIds.map(async (connectionId) => {
      try {
        if (await sendTo(connectionId, message)) result.sent += 1;
        else result.gone.push(connectionId);
      } catch (error) {
        result.failed += 1;
        result.error ??= error.name;
      }
    }));
    return result;
  };
}
