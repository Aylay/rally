// The room of world.mjs with rally-feed and the real rally-ingest behind it, on the same tables.
// The clock is simulated: it jumps to the next timer as soon as nothing else can move.
import { createDeliver } from "../src/feed/deliver.mjs";
import { createEmitter } from "../src/feed/emitter.mjs";
import { createLease } from "../src/feed/lease.mjs";
import { createAnchorStore } from "../src/feed/store.mjs";
import { createBroadcast } from "../src/ingest/broadcast.mjs";
import { createIngest } from "../src/ingest/ingest.mjs";
import { createFeedStore } from "../src/ingest/store.mjs";
import { ANCHOR, LEASE_PK, createWorld } from "./world.mjs";

export const HALF_TIME_ANCHOR = { ...ANCHOR, halfTimeMs: { N: "15000" } };

export function createFeedWorld({ now, anchor = HALF_TIME_ANCHOR, latencyMs = 0 } = {}) {
  const world = createWorld({ anchor, isFeedOn: true });
  if (now !== undefined) world.now = now;
  const { tables, send } = world;

  // ----- Clock -----
  const timers = new Set();
  /** Calls `action` when the clock reaches `time`. */
  const at = (time, action) => {
    const timer = { time, action };
    timers.add(timer);
    return timer;
  };
  const wait = (ms, signal) => new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = at(world.now + ms, resolve);
    signal?.addEventListener("abort", () => { timers.delete(timer); resolve(); }, { once: true });
  });
  /** Moves the clock from timer to timer until `promise` is settled. */
  async function until(promise) {
    let isSettled = false;
    const settle = () => { isSettled = true; };
    promise.then(settle, settle);
    for (;;) {
      await new Promise(setImmediate); // everything that does not wait for the clock is done
      if (isSettled) return promise;
      const [timer] = [...timers].sort((a, b) => a.time - b.time); // stable: in order of creation
      if (!timer) throw new Error("nothing left to wait for");
      timers.delete(timer);
      world.now = Math.max(world.now, timer.time);
      await timer.action();
    }
  }

  // ----- Functions -----
  const feed = {
    isIngestOn: true,
    calls: [],          // { at, ...input, answer }: every call that reached rally-ingest
    leaseWrites: [],    // { at, expression }, for rally-feed only
    onCall: undefined,  // called with the number of the call, from 1: "unreached" or "lost" makes it fail
    onIngestRequest: undefined, // called before each request of rally-ingest with (operation, input): it can throw
    onRequest: undefined, // called before each request of rally-feed with (operation, input): it can throw
  };
  let tried = 0;
  const ingestSend = async (operation, input) => {
    await feed.onIngestRequest?.(operation, input);
    return send(operation, input);
  };
  /** One call of rally-ingest, in the same room as rally-ws. */
  feed.ingest = (input) => createIngest({
    store: createFeedStore({ send: ingestSend, feedTable: "Feed", stateTable: "State", matchPk: "match#test" }),
    broadcast: createBroadcast({ send: ingestSend, connectionsTable: "Connections", channel: world.channel }),
    now: () => world.now,
    isFeedOn: feed.isIngestOn,
  })(input);
  /** Answers as AWS does: a function that fails still gives an answer. */
  async function invoke(payload) {
    const outcome = feed.onCall?.(++tried);
    if (outcome === "unreached") throw Object.assign(new Error("x"), { name: "TestError" });
    if (latencyMs) await wait(latencyMs / 2);
    const input = JSON.parse(payload);
    const call = { at: world.now, ...input };
    feed.calls.push(call);
    let result;
    try {
      call.answer = await feed.ingest(input);
      result = { Payload: Buffer.from(JSON.stringify(call.answer)) };
    } catch (e) {
      result = { FunctionError: "Unhandled", Payload: Buffer.from(JSON.stringify({ errorType: e.name, errorMessage: e.message })) };
    }
    if (latencyMs) await wait(latencyMs / 2);
    return outcome === "lost" ? { FunctionError: "Unhandled", Payload: Buffer.from("{}") } : result;
  }

  const feedSend = async (operation, input) => {
    feed.onRequest?.(operation, input);
    if (operation === "UpdateItem") feed.leaseWrites.push({ at: world.now, expression: input.UpdateExpression });
    return send(operation, input);
  };
  let runs = 0;
  const run = createEmitter({
    store: createAnchorStore({ send: feedSend, stateTable: "State", matchPk: "match#test" }),
    lease: createLease({ send: feedSend, stateTable: "State", leasePk: LEASE_PK }),
    now: () => world.now,
    wait,
    newRunId: () => `run-${++runs}`,
    deliver: createDeliver(invoke),
  });

  // rally-ws starts the feed without waiting for it.
  world.runs = [];
  world.startFeed = (runId) => { world.runs.push(run(runId)); };

  return Object.assign(world, {
    feed, run, at, until,
    lease: () => tables.State.get(LEASE_PK),
    /** Writes fields of the lease, as if someone else did. */
    setLease: (fields) => tables.State.set(LEASE_PK, { ...tables.State.get(LEASE_PK), pk: { S: LEASE_PK }, ...fields }),
    setAnchor: (item) => tables.State.set("match#test", item),
    items: (loop) => [...tables.Feed.values()].filter((item) => !loop || item.cycleIndex.N === String(loop)),
    /** An active visitor starts the feed. Gives `{ run }`: a promise, or undefined if none was started. */
    async start(isActive = true) {
      const before = world.runs.length;
      await world.connect("visitor");
      await world.watch("visitor", isActive);
      return { run: world.runs[before] }; // not the promise itself, which would be awaited here
    },
  });
}
