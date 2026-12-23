// connection.ts — keeps one WebSocket open: retries, silent server, hidden tab.
// It knows nothing about players: useRallyRoom gives the messages their meaning.

const RETRY_MS = [2_000, 4_000, 8_000, 15_000], SLOW_RETRY_MS = 60_000;
const HIDDEN_LIMIT_MS = 5 * 60_000;

export type Connection = ReturnType<typeof createConnection>;

/** Reports what happens to the current socket. An abandoned socket never reports anything. */
export function createConnection(url: string, on: {
  open: () => void;
  message: (data: unknown) => void;
  /** Closed or refused. `isExhausted`: the four quick retries have failed too. */
  lost: (isExhausted: boolean) => void;
  /** Closed by us, after 5 minutes in a hidden tab. It reopens when the tab is visible again. */
  asleep: () => void;
}) {
  let socket: WebSocket | null = null;
  let isStarted = false, isAsleep = false;
  let retries = 0; // scheduled since the counter was last reset
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let answerTimer: ReturnType<typeof setTimeout> | undefined;
  let hiddenTimer: ReturnType<typeof setTimeout> | undefined;

  function open() {
    clearTimeout(retryTimer);
    socket = new WebSocket(url);
    socket.onopen = on.open;
    socket.onmessage = (event) => on.message(event.data);
    socket.onclose = lose; // a refused connection ends here too
  }

  /** Closes the socket for good: whatever it still emits is no longer heard. */
  function abandon() {
    clearTimeout(retryTimer);
    clearTimeout(answerTimer);
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
    socket = null;
  }

  function lose() {
    abandon();
    const delay = RETRY_MS[retries];
    retryTimer = setTimeout(open, delay ?? SLOW_RETRY_MS);
    retries += 1;
    on.lost(delay === undefined);
  }

  function sleep() {
    isAsleep = true;
    abandon();
    on.asleep();
  }

  function onVisibilityChange() {
    if (document.hidden) {
      hiddenTimer ??= setTimeout(sleep, HIDDEN_LIMIT_MS);
      return;
    }
    clearTimeout(hiddenTimer);
    hiddenTimer = undefined;
    isAsleep = false;
    if (isStarted && !socket) open(); // back from sleep, or a retry was pending: do not wait for it
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  if (document.hidden) onVisibilityChange();

  return {
    /** Opens the connection. Until then, nothing leaves the page. */
    start() {
      if (isStarted) return;
      isStarted = true;
      if (!isAsleep) open();
    },
    /** Tells whether the message left. Without `settle()` within `answerWithinMs`, the connection is given up. */
    send(message: object, answerWithinMs?: number): boolean {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(message));
      if (answerWithinMs !== undefined) {
        clearTimeout(answerTimer);
        answerTimer = setTimeout(lose, answerWithinMs);
      }
      return true;
    },
    /** The connection does its job: no answer is awaited, and the next loss starts again at the first delay. */
    settle() {
      clearTimeout(answerTimer);
      retries = 0;
    },
    /** The server stays silent: closes the connection, and retries like after any loss. */
    giveUp: lose,
    stop() {
      abandon();
      clearTimeout(hiddenTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    },
  };
}
