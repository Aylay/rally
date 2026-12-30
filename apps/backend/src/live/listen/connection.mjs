// The connection to the source: opened again after a growing delay when it is lost, and never insisting.
// A listener has one connection at a time.
import { callSource, codeOf } from "../source.mjs";
import { createSplitter } from "../sse.mjs";

const ANSWER_LIMIT_MS = 15_000;
const SILENCE_MS = 30_000; // the source sends something every 10 seconds, even without a message
const STEADY_MS = 60_000;  // a connection that has lasted this long was a good one
const DELAYS_MS = [2, 4, 8, 15, 30, 60].map((seconds) => seconds * 1000);

export function createConnection({ fetch, url, contact, now, wait, signal, onOpen, onHeard, onMessages }) {
  /** Opens one connection and reads it until it is lost. Never throws, except what `onOpen` and `onMessages` throw. */
  async function read() {
    const closing = new AbortController();
    const close = () => closing.abort();
    signal.addEventListener("abort", close, { once: true });
    const result = { status: null, heldMs: 0 };
    let heardAt = now();
    /** Any byte counts, even a line that is not a message. */
    function hear() {
      heardAt = now();
      onHeard(heardAt);
    }
    let limitMs = ANSWER_LIMIT_MS;

    async function watchSilence() {
      while (!closing.signal.aborted) {
        const leftMs = heardAt + limitMs - now();
        if (leftMs > 0) {
          await wait(leftMs, closing.signal);
          continue;
        }
        result.error = "TimeoutError";
        close();
      }
    }

    async function readBody() {
      let failure; // of our own code: it is not a failure of the source
      const own = (task) => {
        try {
          task();
        } catch (error) {
          failure = { error };
          close();
        }
      };
      try {
        const { status, body } = await callSource(fetch, url, contact, closing.signal);
        result.status = status;
        if (status !== 200 || !body || closing.signal.aborted) return;
        const openedAt = now();
        limitMs = SILENCE_MS;
        hear();
        own(onOpen);
        let messages = [];
        const split = createSplitter((message) => messages.push(message));
        try {
          for await (const chunk of body) {
            if (closing.signal.aborted) break;
            hear();
            split(chunk);
            if (messages.length > 0) own(() => onMessages(messages));
            messages = [];
          }
        } finally {
          result.heldMs = now() - openedAt;
        }
      } catch (error) {
        result.error ??= codeOf(error);
      } finally {
        close();
      }
      if (failure) throw failure.error;
    }

    try {
      await Promise.all([readBody(), watchSilence()]);
    } finally {
      signal.removeEventListener("abort", close);
    }
    return result;
  }

  /**
   * Keeps a connection open until `signal` is aborted. `book()` counts each opening beforehand, and gives
   * the reason why it is not allowed, if any. `onLost({ status, error })` is called after each failure.
   * Gives the status when the source refuses, or the reason of `book`.
   */
  return async function keepOpen({ book, onLost }) {
    let failures = 0;
    while (!signal.aborted) {
      const reason = await book();
      if (signal.aborted) return {};
      if (reason) return { reason };
      const { status, heldMs, error } = await read();
      if (signal.aborted) return {};
      if (status >= 400 && status < 500) return { refused: status };
      onLost({ status, error });
      if (heldMs >= STEADY_MS) failures = 0;
      await wait(DELAYS_MS[Math.min(failures, DELAYS_MS.length - 1)], signal);
      failures += 1;
    }
    return {};
  };
}
