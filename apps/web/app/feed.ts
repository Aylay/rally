// feed.ts — the messages of the match that the page knows, and when to ask the server for them.
//
// Known: those received, plus those of the script that `completeFeed` adds. While the feed comes, a message is
// completed 3 seconds after its time. When nothing comes, the script plays without delay. The server follows the same
// rule for the points. A message that is known in a loop is never forgotten.
//
// The page asks (`watch`) when the connection opens, when a message is still missing, and when someone comes back to
// it. The requests for a missing message are spread at random: every page misses it together.
import {
  completeFeed, feedIdOf, feedOf, missingIn, type ClockTiming, type FeedMessage,
} from "@rally/engine";
import type { Connection } from "./connection";
import { seedMessages } from "./match";
import type { FeedStatus, ReceivedMessage } from "./messages";
import { createStore } from "./store";

const GRACE_MS = 3_000;
const CORRECTION_MS = 4_500; // how long a corrected score says so
const SPREAD_MS = 1_500, RETRY_MS = [10_000, 30_000, 60_000];
const ACTIVE_MS = 5 * 60_000;

type Timer = ReturnType<typeof setTimeout>;

/** Where the match is, to the millisecond. */
export type FeedPosition = {
  round: string;
  cycle: number;
  timing: ClockTiming;
  elapsedMs: number;     // since the start of the loop, at `readAt`
  readAt: number | null; // on the clock of the page. null: now, when the position is handed over
  isFeedOn: boolean;     // the switch of the anchor. The local replay plays the script
};

export type Feed = {
  round: string;
  /** This loop follows the messages of the feed. Otherwise, it is the real match. */
  isOn: boolean;
  /** The server has said that the feed is off: the next loop is the real match. */
  isOff: boolean;
  messages: FeedMessage[];
  /** What the server has told of this loop, by id, with the time and the count of each message. Another map at every change. */
  received: ReadonlyMap<string, ReceivedMessage>;
  /** Among them, the corrections whose time was less than 4.5 seconds ago, whenever they came. */
  recent: FeedMessage[];
};

const recentOf = (messages: FeedMessage[], elapsedMs: number) =>
  messages.filter((message) => message.kind === "event" && message.rev > 1 && elapsedMs - message.at < CORRECTION_MS);

/** What a loop starts with: all that is due, before anything is received. `isOff`: see `Feed`. */
export function firstFeedOf({ round, cycle, timing, elapsedMs, isFeedOn }: FeedPosition, isOff: boolean): Feed {
  const isOn = isFeedOn && !isOff;
  const messages = isOn ? completeFeed([], { cycleIndex: cycle, timing, elapsedMs, graceMs: 0 }) : seedMessages(timing);
  return { round, isOn, isOff, messages, received: new Map(), recent: recentOf(messages, elapsedMs) };
}

export function createFeed() {
  const store = createStore<Feed>({ round: "", isOn: false, isOff: false, messages: [], received: new Map(), recent: [] });
  let position: (FeedPosition & { readAt: number }) | null = null;
  let link: Pick<Connection, "send"> | null = null;
  let isOpen = false;
  let status: FeedStatus | null = null; // the last one told by the server
  let isQuiet = false;                  // "paused" or "off": nothing is asked until someone comes back
  let activeAt: number | null = null;   // when someone last touched the page. Its load counts
  let watchedAt = -Infinity;            // when the last `watch` left

  // In this loop, by id.
  let known = new Set<string>();
  let planned: FeedMessage[] = [];

  let updateTimer: Timer | undefined;                   // the next message to complete or that becomes late, or a correction that is recent no more
  let retry: { count: number; timer?: Timer } = { count: 0 }; // the requests already sent for what is late

  const elapsed = () => (position ? position.elapsedMs + Date.now() - position.readAt : 0);
  const graceOf = (received: Feed["received"]) => (isOpen && status !== "paused" && status !== "off" && received.size > 0 ? GRACE_MS : 0);
  const notReceived = () => missingIn([...store.get().received.values()], planned);
  const isWatching = () => isOpen && !isQuiet && store.get().isOn;
  const isLate = () => notReceived().some(({ at }) => elapsed() - at >= GRACE_MS);

  // ----- Requests -----

  function resetRetry() {
    clearTimeout(retry.timer);
    retry = { count: 0 };
  }

  /** `watch`. Whatever its reason, it asks for what is late too: the next request for that waits longer. */
  function watch() {
    if (!position) return;
    const now = Date.now();
    const isActive = activeAt !== null && now - activeAt < ACTIVE_MS;
    if (!link?.send({ action: "watch", cycleIndex: position.cycle, isActive })) return;
    watchedAt = now;
    clearTimeout(retry.timer);
    retry = { count: retry.count + 1 };
  }

  /** Plans the next request for what is late, or none. */
  function planRetry() {
    if (!isWatching() || !isLate()) return resetRetry();
    if (retry.timer !== undefined) return;
    const { count } = retry;
    const delay = count === 0 ? Math.round(Math.random() * SPREAD_MS) : RETRY_MS[Math.min(count, RETRY_MS.length) - 1];
    retry.timer = setTimeout(() => {
      retry.timer = undefined;
      watch();
      update();
    }, delay);
  }

  // ----- What is known -----

  /** To call after every change. `received`: another map when the server has just told something new. */
  function update(received = store.get().received) {
    clearTimeout(updateTimer);
    if (!position || !store.get().isOn) return;
    const { cycle, timing } = position, graceMs = graceOf(received);
    const complete = completeFeed([...received.values()], { cycleIndex: cycle, timing, elapsedMs: elapsed(), graceMs });
    const added = complete.filter((message) => !known.has(feedIdOf(message)));
    for (const message of added) known.add(feedIdOf(message));
    const messages = added.length > 0 ? [...store.get().messages, ...added] : store.get().messages;
    const now = elapsed(), recent = recentOf(messages, now);
    // `recent` only loses messages, unless some are added.
    const isChanged = added.length > 0 || received !== store.get().received || recent.length < store.get().recent.length;
    if (isChanged) store.set({ ...store.get(), messages, received, recent });
    planRetry();

    const next = Math.min(
      ...planned.filter((message) => !known.has(feedIdOf(message))).map(({ at }) => at + graceMs),
      ...(isWatching() ? notReceived().map(({ at }) => at + GRACE_MS).filter((lateAt) => lateAt > now) : []),
      ...recent.map(({ at }) => at + CORRECTION_MS),
    );
    if (next < Infinity) updateTimer = setTimeout(update, Math.max(1, next - now));
  }

  return {
    get: store.get,
    subscribe: store.subscribe,

    attach(connection: Pick<Connection, "send">) { link = connection; },

    setPosition(to: FeedPosition) {
      const isNewRound = to.round !== store.get().round;
      position = { ...to, readAt: to.readAt ?? Date.now() };
      activeAt ??= Date.now();
      if (isNewRound) {
        const first = firstFeedOf(to, store.get().isOff);
        resetRetry();
        known = new Set(first.messages.map(feedIdOf));
        planned = first.isOn ? missingIn([], feedOf(to.cycle, to.timing).map(({ message }) => message)) : [];
        store.set(first);
      }
      update();
    },

    opened() {
      isOpen = true;
      isQuiet = false;
      resetRetry();
      if (position?.isFeedOn) watch();
      update();
    },

    closed() {
      isOpen = false;
      update();
    },

    /** Someone has touched the page. */
    touched() {
      activeAt = Date.now();
      if (!isOpen || !position?.isFeedOn || status === "off") return;
      if (!isQuiet && activeAt - watchedAt <= ACTIVE_MS) return;
      isQuiet = false; // one request is enough, even if its answer takes some time
      watch();
      update();
    },

    told(next: FeedStatus) {
      status = next;
      isQuiet = next !== "on";
      const isOff = next === "off";
      if (store.get().isOff !== isOff) store.set({ ...store.get(), isOff });
      update();
    },

    /** Messages of the server, maybe already known. */
    add(cycleIndex: number, messages: ReceivedMessage[]) {
      if (!position || !store.get().isOn || cycleIndex !== position.cycle) return;
      const now = elapsed(), before = store.get().received, received = new Map(before);
      let isNew = false;
      for (const message of messages) {
        const id = feedIdOf(message), kept = received.get(id);
        if (kept && kept.count >= message.count) continue;
        if (!kept && now - message.at >= GRACE_MS) resetRetry(); // the feed is back
        received.set(id, kept ? { ...kept, count: message.count } : message);
        isNew = true;
      }
      update(isNew ? received : before);
    },

    /** The page is gone. A new position starts again. */
    stop() {
      position = null;
      clearTimeout(updateTimer);
      resetRetry();
    },
  };
}
