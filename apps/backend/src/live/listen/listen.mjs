// Listens to a match for 14 minutes at most, without AWS. Only the listener that holds the lease writes the match.
// The next one, started by the guard, opens its own connection first, then takes the lease: nothing is missed.
import { readSourceMessage } from "../../../../../packages/engine/src/index.ts";
import { checkContact, codeOf } from "../source.mjs";
import { createConnection } from "./connection.mjs";
import { createListenStore } from "./store.mjs";
import { createTracker } from "./tracker.mjs";

const MINUTE_MS = 60_000;
const MAX_RUN_MS = 14 * MINUTE_MS;
const LAST_WRITE_MS = MAX_RUN_MS + 20_000; // the Lambda is stopped 10 seconds after that, and a write lasts 5 at most
const START_LIMIT_MS = MINUTE_MS;   // to take the lease: the guard may start another listener after 90 seconds
const OVERLAP_MS = 3_000;           // the first message may be older than what the listener in place is writing
const LEASE_MS = 45_000;            // three times the time between two writes
const WRITE_EVERY_MS = 15_000;
const RETRY_MS = 1_000;
const TICK_MS = 1_000;
const BLOCK_MS = 10 * MINUTE_MS;
const LABEL_LENGTH = 40;
const MAX_LABELS = 50;

const isText = (value, format) => typeof value === "string" && format.test(value);
/** Whether an event is a launch by the guard. */
export const isLaunch = (event) => isText(event?.matchId, /^\d{4}-\d+$/) && isText(event.launchId, /^[\w-]{1,64}$/)
  && Number.isFinite(event.startAt);

function parse(data) {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/**
 * `now()` gives the time in ms. `wait(ms, signal)` resolves after `ms`, or as soon as `signal` is aborted.
 * `eventsUrl(id)` gives the address of the stream of a match.
 */
export function createListen({
  isLiveEnabled, send, matchesTable, playsTable, readContact, fetch, now, wait, newId, eventsUrl, quarterCloseLeadMs,
}) {
  return async function listen({ matchId, launchId, startAt }) {
    const log = (reason, fields) => console.log(JSON.stringify({ route: "live-listen", reason, matchId, ...fields }));
    const count = { messages: 0, writes: 0, opens: 0 };
    if (!isLiveEnabled) return log("stopped", { why: "off", ...count });

    const store = createListenStore({ send, matchesTable, playsTable, matchId });
    const id = matchId.split("-")[1];
    const runId = newId();
    const startedAt = now();
    let rev;
    let contact;
    let tracker;     // once the lease is taken and the match is read
    let waiting = []; // the messages received before that
    const labels = new Set();

    // ----- Stopping -----
    let why; // the first reason found
    const stopping = new AbortController();
    const { signal } = stopping;
    let alarm = new AbortController(); // wakes the writer up
    function stop(reason) {
      why ??= reason;
      stopping.abort();
      alarm.abort();
    }
    /** A defect must not leave the other tasks running. */
    const guarded = async (task) => {
      try {
        await task();
      } catch (error) {
        log("failed", { error: codeOf(error) });
        stop("failed");
      }
    };

    /** Performs a request until it succeeds. Undefined if the listener stops first. */
    async function insist(request) {
      while (!signal.aborted) {
        try {
          return await request();
        } catch (error) {
          log("table-failed", { error: codeOf(error) });
          await wait(RETRY_MS, signal);
        }
      }
      return undefined;
    }

    // ----- Messages -----
    /** The label is written down to learn the words of the source. It comes from outside: the contact must not be in it. */
    function noteLabel(value, message) {
      const label = typeof value === "string" ? value.trim() : "";
      if (label === "" || message?.label?.kind === "clock" || labels.has(label) || labels.size >= MAX_LABELS) return;
      labels.add(label);
      if (!label.includes(contact)) log("label", { label: label.slice(0, LABEL_LENGTH) });
    }

    function readMessage({ event, data: raw }, receivedAt) {
      count.messages += 1;
      const data = parse(raw);
      if (typeof data !== "object" || data === null) return [];
      const gameId = event === "game" ? data.id : data.gameid;
      if (gameId !== undefined && String(gameId) !== id) return [];
      const message = readSourceMessage(event, data);
      noteLabel(data.timestr, message);
      return [{ message, receivedAt }];
    }

    function applyMessages({ connection, messages }) {
      for (const { receivedAt } of messages) tracker.hear(receivedAt);
      for (const note of tracker.receive(connection, messages.filter(({ message }) => message))) log("note", { note });
    }

    function onMessages(received) {
      const receivedAt = now();
      const batch = { connection: count.opens, messages: received.flatMap((message) => readMessage(message, receivedAt)) };
      if (tracker) {
        applyMessages(batch);
        if (tracker.isUrgent) alarm.abort();
      } else if (waiting.at(-1)?.connection === batch.connection) waiting.at(-1).messages.push(...batch.messages);
      else waiting.push(batch);
    }

    // ----- Writing -----
    let retryAt = 0;
    let renewAt = 0;
    /** One try. True once written, false when the lease is lost, undefined when it is not known. */
    async function write(fields) {
      const draft = tracker.draft();
      const at = now();
      rev += 1;
      try {
        const isWritten = await store.save({
          runId, rev, plays: draft.plays, fields: { ...draft.fields, runUntil: at + LEASE_MS, ...fields },
        });
        if (!isWritten) {
          why = "replaced"; // whatever the reason was: nothing else may be written
          stop(why);
          return false;
        }
        tracker.saved(draft);
        count.writes += 1;
        renewAt = at + WRITE_EVERY_MS;
        return true;
      } catch (error) {
        log("table-failed", { error: codeOf(error) });
        retryAt = now() + RETRY_MS;
        return undefined;
      }
    }

    /** One write at a time, while the messages keep coming. */
    async function keepWriting() {
      renewAt = now() + WRITE_EVERY_MS;
      while (!signal.aborted) {
        const dueAt = Math.max(retryAt, tracker.isUrgent ? 0 : renewAt);
        const leftMs = dueAt - now();
        if (leftMs > 0) {
          alarm = new AbortController();
          await wait(leftMs, alarm.signal);
        } else await write();
      }
    }

    /** The last write gives the lease back. Without it, the lease runs out by itself. */
    async function writeLast() {
      const fields = { runUntil: 0, ...(why === "ended" && { endedAt: now() }) };
      while (now() < startedAt + LAST_WRITE_MS) {
        if (await write(fields) !== undefined) return;
        await wait(RETRY_MS);
      }
    }

    // ----- The run -----
    async function watchTime() {
      while (!signal.aborted) {
        await wait(TICK_MS, signal);
        if (signal.aborted) return;
        const at = now();
        if (at >= startedAt + MAX_RUN_MS) stop("time");
        else if (!tracker) {
          if (at >= startedAt + START_LIMIT_MS) stop("start-failed");
        } else {
          tracker.closeByTime(at);
          if (at >= tracker.endsAt()) stop("ended");
          else if (tracker.isUrgent) alarm.abort();
        }
      }
    }

    async function run() {
      const claimed = await insist(() => store.claim(launchId, runId));
      if (!claimed) return;
      if (!claimed.ok) return stop("duplicate");
      const isRelay = claimed.live.runUntil > now();
      log("listening", { isRelay });

      let reason;
      try {
        ({ contact, reason } = await checkContact(readContact));
      } catch (error) {
        log("contact-failed", { error: codeOf(error) });
        reason = "contact-failed";
      }
      if (reason) return stop(reason);
      if (signal.aborted) return;

      const opening = Promise.withResolvers();
      let isOpened = false;
      const keepOpen = createConnection({
        fetch, url: eventsUrl(id), contact, now, wait, signal, onMessages,
        onOpen() {
          isOpened = true;
          opening.resolve();
        },
      });
      const connecting = guarded(async () => {
        const { reason: refusal, refused } = await keepOpen({
          book: async () => {
            const notAllowed = await insist(() => store.bookOpening(now()));
            if (!notAllowed && !signal.aborted) count.opens += 1;
            return notAllowed;
          },
          onLost(failure) {
            log("connection-lost", failure);
            // The listener in place goes on: a relay that cannot listen must not take its lease.
            if (isRelay && !isOpened) stop("open-failed");
          },
        });
        if (refused) {
          log("refused", { status: refused });
          const until = now() + BLOCK_MS;
          await insist(() => store.block(until));
        }
        if (refused || refusal) stop(refusal ?? "refused");
      });

      await guarded(async () => {
        if (isRelay) {
          await Promise.race([opening.promise, connecting]);
          await wait(OVERLAP_MS, signal);
        }
        const takenAt = now();
        const taken = await insist(() => store.take(runId, now(), now() + LEASE_MS));
        if (!taken) return;
        if (!taken.ok) return stop("replaced");
        const { live, plays } = await insist(store.load) ?? {};
        if (!live || signal.aborted) return;

        rev = live.rev ?? 0;
        tracker = createTracker({ live, plays, startAt, takenAt, quarterCloseLeadMs });
        waiting.forEach(applyMessages);
        waiting = [];
        await keepWriting();
      });
      await connecting;
    }

    await Promise.all([guarded(run), guarded(watchTime)]);
    if (tracker && why !== "replaced" && why !== "failed") await writeLast();
    log("stopped", { why, ...count });
  };
}
