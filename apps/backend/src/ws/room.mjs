// The rules of the room: who may connect, who owns a nickname, who receives what. The picks are
// judged by referee.mjs, what the campaign counts is told by campaign.mjs, and watch.mjs starts the feed.
// No AWS here: the store, the channel, the clock and the configuration are given.
import { createHash, randomBytes } from "node:crypto";
import {
  SEED_EVENTS, canonicalNickname, checkNickname, completeFeed, deriveClock, loopStartOf,
} from "../../../../packages/engine/src/index.ts";
import { feedMessage } from "../ingest/outgoing.mjs";
import { campaignIn, countPlayers, isPresented, winnersToCount } from "./campaign.mjs";
import { parseJoin, parsePick, parseSeen, parseWatch } from "./messages.mjs";
import { choicesOf, judgePick, standingsMessage } from "./referee.mjs";

const MINUTE = 60_000;
const LEASE_MS = 130 * MINUTE; // 2 h 10: longer than API Gateway keeps a connection open (2 h)
const GRACE_MS = 5 * MINUTE;   // how long a nickname is kept after its connection is gone
const PICKS_TTL_MS = 60 * MINUTE; // the picks are only read during their loop
const ANCHOR_TTL_MS = MINUTE;     // the half-time can be switched on or off while an instance runs
const MAX_LOOPS_APART = 1;     // a page can be slightly ahead or late when the loop changes
const MAX_WRITES = 10;         // picks that a player may send in a loop, changes included
const FEED_GRACE_MS = 3_000;   // a message of the feed that is later than this is completed by the script

const reply = (statusCode) => ({ statusCode });

// Logs say what happened, never who: no body, token, nickname, choice or full error message.
const logRefusal = (route, reason) => console.log(JSON.stringify({ route, reason }));
const logError = (route, reason, error) => console.error(JSON.stringify({ route, reason, error: error?.name }));

// The token itself is never stored. Without one, the identity is random and cannot be resumed.
const playerIdOf = (token, canonical) => token === null
  ? randomBytes(16).toString("hex")
  : createHash("sha256").update(`${token}\n${canonical}`).digest("hex").slice(0, 32);

const header = (headers, name) =>
  Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];

/**
 * `config`: `allowedOrigins` (array) and `maxConnections`. `now()` gives the time in ms.
 * `campaign`: the campaign of the engine. Without one, nothing is counted.
 * `watch`: starts the simulated feed when it is needed, and tells whether it runs.
 * Returns the function that handles one event, with the channel to answer on.
 */
export function createRoom({ store, now, config, campaign, watch }) {
  let known; // the last anchor found by this instance
  let readAt; // the time of the event that last read it, even in vain
  let countedLoop; // the last loop whose players are known to be counted

  return async function handle({ route, connectionId, headers, body }, channel) {
    // The time of the event, read once, before anything else: a slow table must not make a pick late.
    const at = now();
    let anchor; // the one of this event, given by getClock

    // Items without `expiresAt` were created before it existed.
    const isValid = (connection) => connection !== undefined && (connection.expiresAt === undefined
      ? at - connection.joinedAt <= LEASE_MS
      : connection.expiresAt * 1000 > at);

    const validConnections = async (options) => (await store.listConnections(options)).filter(isValid);

    /** The position of the match at the time of the event, or null if the anchor is missing. */
    async function getClock() {
      if (!known) {
        known = await store.getAnchor();
        readAt = at;
      } else if (at - readAt >= ANCHOR_TTL_MS) {
        readAt = at; // before the read: a table that fails is not asked again at every event
        try {
          known = await store.getAnchor() ?? known;
        } catch (e) {
          logError(route, "anchor-stale", e); // the previous anchor still serves
        }
      }
      anchor = known;
      if (anchor) return deriveClock(anchor, at);
      logError(route, "anchor-missing");
      return null;
    }

    // ----- Departures and messages -----

    /** The single rule for "this connection is gone". Tells whether a player left the roster. */
    async function leave(id) {
      const connection = await store.removeConnection(id);
      if (!connection?.name) return false; // spectator, or already gone
      await store.shortenLease(canonicalNickname(connection.name), id, at + GRACE_MS);
      return true;
    }

    /** Sends one message. A dead connection leaves. Tells whether a player left the roster. */
    async function deliver(id, message) {
      try {
        return !(await channel.send(id, message)) && await leave(id);
      } catch (e) {
        logError(route, "send-failed", e); // the other connections must still be served
        return false;
      }
    }

    const deliverToAll = async (connections, message) =>
      (await Promise.all(connections.map((c) => deliver(c.connectionId, message)))).includes(true);

    /** Sends the roster to everyone. Tells whether a player left meanwhile. */
    async function sendRoster() {
      const connections = await validConnections({ consistent: true }); // must include a player who just joined
      const players = connections.filter((c) => c.name).map((c) => c.name);
      return deliverToAll(connections, { type: "roster", players, count: players.length });
    }

    /** Broadcasts the roster, once more if dead players were found, and never again. */
    async function broadcastRoster() {
      if (await sendRoster()) await sendRoster();
    }

    /** Answers the sender, when no roster is about to follow. */
    async function answer(message) {
      if (await deliver(connectionId, message)) await broadcastRoster();
    }

    // ----- Match -----

    /**
     * What the points are computed on: the real match or, when the feed is on, the messages of the
     * loop, completed by its script. A feed that cannot be read never stops the standings.
     */
    async function readMatch({ cycleIndex }) {
      if (!watch.isFeedOn) return { events: SEED_EVENTS };
      // Without any message, nobody sends the feed: the page plays the script without delay, and so do we.
      const complete = (received) => completeFeed(received, {
        cycleIndex, timing: anchor, elapsedMs: at - loopStartOf(anchor, cycleIndex), graceMs: received.length > 0 ? FEED_GRACE_MS : 0,
      });
      let messages;
      try {
        messages = complete((await store.listFeed(cycleIndex)).map(({ body: message }) => JSON.parse(message)));
      } catch (e) {
        logError(route, "feed-failed", e);
        messages = complete([]);
      }
      return { messages, timing: anchor };
    }

    // ----- Campaign counters -----

    /** Runs a write of the counters. Its failure is logged, and never disturbs anything else. */
    async function count(write) {
      try {
        await write();
      } catch (e) {
        logError(route, "stats-failed", e);
      }
    }

    /** Counts the players of the loop, once, from its result to the end of the break. With the feed, from its official result. */
    async function countLoop({ cycleIndex, seq }, items, match) {
      if (countedLoop === cycleIndex) return;
      const shown = campaignIn(campaign, anchor, cycleIndex);
      const winners = shown && winnersToCount(shown.prediction, seq, match);
      if (!winners) return;
      const counts = countPlayers(shown.prediction, items, winners);
      if (counts.players === 0) return;
      await store.addLoop(campaign.id, shown.day, cycleIndex, counts); // refused when another request came first
      countedLoop = cycleIndex;
    }

    // ----- Routes -----

    async function onConnect() {
      if (!config.allowedOrigins.includes(header(headers, "origin"))) {
        logRefusal(route, "origin");
        return reply(403);
      }
      // Two simultaneous connections can both pass: a small overrun is accepted.
      if ((await validConnections({ consistent: false })).length >= config.maxConnections) {
        logRefusal(route, "full");
        return reply(503);
      }
      await store.addConnection(connectionId, at, at + LEASE_MS);
      return reply(200);
    }

    async function onJoin() {
      const request = parseJoin(body);
      if (!request) return logRefusal(route, "malformed");

      const nickname = checkNickname(request.name);
      if (!nickname.ok) {
        logRefusal(route, nickname.reason);
        // Clients without `v` do not know `name_invalid`: they ask for another name on `name_taken`.
        return answer(request.token === null
          ? { type: "name_taken", name: request.name }
          : { type: "name_invalid", reason: nickname.reason });
      }
      const { name, canonical } = nickname;

      const connection = await store.getConnection(connectionId);
      if (!isValid(connection)) return logRefusal(route, "unknown-connection");
      const isOtherName = (named) => canonicalNickname(named.name) !== canonical;
      if (connection.name && isOtherName(connection)) return logRefusal(route, "already-joined");

      const clock = await getClock();
      if (!clock) return;
      // Gives the player their own picks back, the open prediction included.
      const joined = async (displayed, id) => ({
        type: "joined", name: displayed, cycleIndex: clock.cycleIndex, seq: clock.seq,
        picks: choicesOf(await store.getPicks(clock.cycleIndex, id)),
      });
      if (connection.name) return answer(await joined(connection.name, connection.playerId));

      const playerId = playerIdOf(request.token, canonical);
      const lease = await store.reserveName({
        canonical, display: name, playerId, connectionId, now: at, heldUntil: at + LEASE_MS,
      });
      if (!lease.ok) {
        // Held by this very connection: a simultaneous join, without the same token, came first.
        if (lease.current?.connectionId === connectionId) {
          return answer(await joined(lease.current.display, lease.current.playerId));
        }
        logRefusal(route, "taken");
        return answer({ type: "name_taken", name });
      }

      const naming = await store.nameConnection(connectionId, name, playerId);

      // The same player held the name on another connection, which becomes a spectator. The lease
      // has moved, so this applies even if the present connection could not be named.
      const { previous } = lease;
      const replaced = previous?.playerId === playerId && previous.connectionId !== connectionId
        && (await store.unnameConnection(previous.connectionId, playerId)).ok;
      if (replaced) await deliver(previous.connectionId, { type: "replaced" });

      if (naming.ok) {
        // The same player may have joined on another connection before this one had its name, and
        // so without replacing it. The lease tells which one came last. It is never shortened
        // here: it belongs to the other connection.
        if ((await store.confirmLease(canonical, connectionId)).ok) {
          await deliver(connectionId, await joined(name, playerId));
          return broadcastRoster();
        }
        logRefusal(route, "replaced");
        // When the name is already gone, the other connection has sent `replaced`.
        const withdrawn = (await store.unnameConnection(connectionId, playerId)).ok;
        if (withdrawn) await deliver(connectionId, { type: "replaced" });
        if (withdrawn || replaced) await broadcastRoster();
        return;
      }

      if (naming.current && !isOtherName(naming.current)) {
        // A simultaneous join of the same name came first: the lease is this connection's own.
        await answer(await joined(naming.current.name, naming.current.playerId));
      } else {
        // The connection closed during its join, or a simultaneous join gave it another name.
        logRefusal(route, naming.current ? "already-joined" : "closed-during-join");
        await store.shortenLease(canonical, connectionId, at + GRACE_MS);
      }
      if (replaced) await broadcastRoster();
    }

    // Only the author ever receives a choice before the lock. The others learn who has picked.
    async function onPick() {
      const pick = parsePick(body);
      if (!pick) return logRefusal(route, "malformed");
      const { predictionId, choice, cycleIndex } = pick;

      const reject = (reason, kept = null) => {
        logRefusal(route, reason);
        return answer({ type: "pick_rejected", predictionId, cycleIndex, reason, kept });
      };

      const connection = await store.getConnection(connectionId);
      if (!isValid(connection)) return logRefusal(route, "unknown-connection");
      const { name, playerId } = connection;
      if (!playerId) return reject("not_joined");

      const clock = await getClock();
      if (!clock) return;
      const { prediction, reason } = judgePick(pick, clock);
      if (reason) {
        return reject(reason, prediction && (await store.getPicks(cycleIndex, playerId))?.[predictionId]);
      }

      const written = await store.writePick({
        cycleIndex, playerId, name, predictionId, choice, maxWrites: MAX_WRITES, expiresAt: at + PICKS_TTL_MS,
      });
      if (!written.ok) return reject("rate_limited", written.current?.[predictionId]);

      const accepted = { type: "pick_ok", predictionId, choice, cycleIndex };
      if (written.previous?.[predictionId] !== undefined) return answer(accepted); // a change: nothing new for the others

      const senderLeft = await deliver(connectionId, accepted);
      const picked = { type: "picked", name, predictionId, cycleIndex };
      const playerLeft = await deliverToAll(await validConnections({ consistent: false }), picked);
      if (senderLeft || playerLeft) await sendRoster();
    }

    // Open to spectators. Computed on demand: nothing runs between two requests.
    async function onSync() {
      const sender = await store.getConnection(connectionId);
      if (!isValid(sender)) return logRefusal(route, "unknown-connection");
      const clock = await getClock();
      if (!clock) return;
      const [items, connections, match] = await Promise.all([
        store.listPicks(clock.cycleIndex), validConnections({ consistent: false }), readMatch(clock),
      ]);
      await answer(standingsMessage({ clock, match, items, connections, sender }));
      await count(() => countLoop(clock, items, match));
    }

    // Open to spectators, and never answered. A connection sends it again after taking a nickname.
    async function onSeen() {
      const seen = parseSeen(body);
      if (!seen) return logRefusal(route, "malformed");
      const connection = await store.getConnection(connectionId);
      if (!isValid(connection)) return logRefusal(route, "unknown-connection");
      const clock = await getClock();
      if (!clock) return;
      const { cycleIndex, seq } = clock;
      if (seen.cycleIndex !== cycleIndex) return logRefusal(route, "wrong_cycle");
      const shown = campaignIn(campaign, anchor, cycleIndex);
      if (!shown) return;
      if (!isPresented(shown.prediction, seq)) return logRefusal(route, "not_open");

      await count(async () => {
        if ((await store.markConnectionSeen(connectionId, cycleIndex)).ok) await store.addView(campaign.id, shown.day);
      });
      const { playerId } = connection;
      if (playerId) await count(() => store.markPlayerSeen(cycleIndex, playerId, at + PICKS_TTL_MS));
    }

    // Open to spectators. Answers whether the feed runs, then with all that the loop has received so far.
    async function onWatch() {
      const message = parseWatch(body);
      if (!message) return logRefusal(route, "malformed");
      if (!isValid(await store.getConnection(connectionId))) return logRefusal(route, "unknown-connection");
      if (!watch.isFeedOn) return answer({ type: "feed_status", status: "off" });

      const { cycleIndex, isActive } = message;
      const clock = await getClock();
      if (!clock) return;
      if (Math.abs(cycleIndex - clock.cycleIndex) > MAX_LOOPS_APART) return logRefusal(route, "wrong_cycle");

      const status = await watch.start({ isActive, at, logError: (reason, error) => logError(route, reason, error) });
      await answer({ type: "feed_status", status });
      if (status !== "on") return;
      await answer(feedMessage({ cycleIndex, isSnapshot: true, items: await store.listFeed(cycleIndex) }));
    }

    async function onDisconnect() {
      if (await leave(connectionId)) await broadcastRoster();
    }

    try {
      switch (route) {
        case "$connect": return await onConnect();
        case "join": await onJoin(); break;
        case "pick": await onPick(); break;
        case "sync": await onSync(); break;
        case "seen": await onSeen(); break;
        case "watch": await onWatch(); break;
        case "$disconnect": await onDisconnect(); break;
      }
      return reply(200);
    } catch (e) {
      logError(route, "failed", e);
      return reply(500);
    }
  };
}
