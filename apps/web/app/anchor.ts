// anchor.ts — fetches the shared anchor, and tries again until it gets it.
import type { ClockAnchor } from "@rally/engine";

// serverNow: the time of the server when it answered. isFeedOn: the match follows the simulated feed.
type Anchor = ClockAnchor & { serverNow: number; isFeedOn: boolean };

const FIELDS = ["baseStartedAt", "lastSequence", "tickMs", "pauseMs", "serverNow"] as const;
const TIMEOUT_MS = 5_000;
const RETRY_MS = [2_000, 5_000, 10_000], SLOW_RETRY_MS = 60_000;

async function fetchAnchor(url: string): Promise<Anchor> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS); // covers the body as well as the headers
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`Anchor: status ${response.status}`);
    const body = await response.json();
    if (!FIELDS.every((field) => Number.isFinite(body?.[field]))) throw new Error("Anchor: missing field");
    // Optional: an anchor without it has no half-time.
    if (body.halfTimeMs !== undefined && !Number.isFinite(body.halfTimeMs)) throw new Error("Anchor: invalid half-time");
    return { ...body, isFeedOn: body.isFeedOn === true }; // optional too: anything else is off
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Calls `onAnchor` once, on the first success, and `onFailure` after each failure.
 * The slow retries need a visible tab: one that comes due in a hidden tab waits for the return.
 * Returns the function that stops everything.
 */
export function watchAnchor(url: string, { onAnchor, onFailure }: {
  onAnchor: (anchor: Anchor) => void;
  onFailure: () => void;
}): () => void {
  let failures = 0, stopped = false, waitingForReturn = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function attempt() {
    const anchor = await fetchAnchor(url).catch(() => null);
    if (stopped) return;
    if (anchor) return onAnchor(anchor);
    const delay = RETRY_MS[failures];
    failures += 1;
    timer = delay === undefined ? setTimeout(slowRetry, SLOW_RETRY_MS) : setTimeout(attempt, delay);
    onFailure();
  }

  function slowRetry() {
    if (document.hidden) waitingForReturn = true;
    else void attempt();
  }

  function onVisibilityChange() {
    if (document.hidden || !waitingForReturn) return;
    waitingForReturn = false;
    void attempt();
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  void attempt();
  return () => {
    stopped = true;
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
  };
}
