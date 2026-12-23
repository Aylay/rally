// The rules of the room: who may connect, who owns a nickname, who receives what.
// No AWS here: the store, the channel, the clock and the configuration are given.
import { createHash, randomBytes } from "node:crypto";
import { canonicalNickname, checkNickname, deriveClock } from "../../../../packages/engine/src/index.ts";

const MINUTE = 60_000;
const LEASE_MS = 130 * MINUTE; // 2 h 10: longer than API Gateway keeps a connection open (2 h)
const GRACE_MS = 5 * MINUTE;   // how long a nickname is kept after its connection is gone
const MAX_BODY_BYTES = 512;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const reply = (statusCode) => ({ statusCode });

// Logs say what happened, never who: no body, token, nickname or full error message.
const logRefusal = (route, reason) => console.log(JSON.stringify({ route, reason }));
const logError = (route, reason, error) => console.error(JSON.stringify({ route, reason, error: error?.name }));

/** The message as an object, or null if it is too long or is not a JSON object. */
function parseBody(body) {
  if (typeof body !== "string" || Buffer.byteLength(body, "utf8") > MAX_BODY_BYTES) return null;
  try {
    const message = JSON.parse(body);
    return message !== null && typeof message === "object" ? message : null;
  } catch {
    return null;
  }
}

/** `{ name, token }`, or null if the message must be ignored. Clients without `v` have no token. */
function parseJoin(body) {
  const message = parseBody(body);
  if (typeof message?.name !== "string") return null;
  if (!Object.hasOwn(message, "v")) return { name: message.name, token: null };
  if (message.v !== 2 || typeof message.token !== "string" || !UUID.test(message.token)) return null;
  return { name: message.name, token: message.token };
}

// The token itself is never stored. Without one, the identity is random and cannot be resumed.
const playerIdOf = (token, canonical) => token === null
  ? randomBytes(16).toString("hex")
  : createHash("sha256").update(`${token}\n${canonical}`).digest("hex").slice(0, 32);

const header = (headers, name) =>
  Object.entries(headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];

/**
 * `config`: `allowedOrigins` (array) and `maxConnections`. `now()` gives the time in ms.
 * Returns the function that handles one event, with the channel to answer on.
 */
export function createRoom({ store, now, config }) {
  let anchor; // fixed once seeded, so it is read once per instance

  // Items without `expiresAt` were created before it existed.
  const isValid = (connection) => connection !== undefined && (connection.expiresAt === undefined
    ? now() - connection.joinedAt <= LEASE_MS
    : connection.expiresAt * 1000 > now());

  const validConnections = async (options) => (await store.listConnections(options)).filter(isValid);

  return async function handle({ route, connectionId, headers, body }, channel) {
    // ----- Departures and messages -----

    /** The single rule for "this connection is gone". Tells whether a player left the roster. */
    async function leave(id) {
      const connection = await store.removeConnection(id);
      if (!connection?.name) return false; // spectator, or already gone
      await store.shortenLease(canonicalNickname(connection.name), id, now() + GRACE_MS);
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
      await store.addConnection(connectionId, now(), now() + LEASE_MS);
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

      anchor ??= await store.getAnchor();
      if (!anchor) return logError(route, "anchor-missing");
      const joined = (displayed) => {
        const { cycleIndex, seq } = deriveClock(anchor, now());
        return { type: "joined", name: displayed, cycleIndex, seq, picks: {} };
      };
      if (connection.name) return answer(joined(connection.name));

      const playerId = playerIdOf(request.token, canonical);
      const lease = await store.reserveName({
        canonical, display: name, playerId, connectionId, now: now(), heldUntil: now() + LEASE_MS,
      });
      if (!lease.ok) {
        // Held by this very connection: a simultaneous join, without the same token, came first.
        if (lease.current?.connectionId === connectionId) return answer(joined(lease.current.display));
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
          await deliver(connectionId, joined(name));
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
        await answer(joined(naming.current.name));
      } else {
        // The connection closed during its join, or a simultaneous join gave it another name.
        logRefusal(route, naming.current ? "already-joined" : "closed-during-join");
        await store.shortenLease(canonical, connectionId, now() + GRACE_MS);
      }
      if (replaced) await broadcastRoster();
    }

    // Pure relay: the nickname comes from the table, never from the message.
    async function onPick() {
      const { predictionId, choice, cycleIndex } = parseBody(body) ?? {};
      if (typeof predictionId !== "string" || typeof choice !== "string" || typeof cycleIndex !== "number") {
        return logRefusal(route, "malformed");
      }
      const connection = await store.getConnection(connectionId);
      if (!isValid(connection) || !connection.name) return logRefusal(route, "not-joined");

      const message = { type: "pick", name: connection.name, predictionId, choice, cycleIndex };
      if (await deliverToAll(await validConnections({ consistent: false }), message)) await sendRoster();
    }

    async function onDisconnect() {
      if (await leave(connectionId)) await broadcastRoster();
    }

    try {
      switch (route) {
        case "$connect": return await onConnect();
        case "join": await onJoin(); break;
        case "pick": await onPick(); break;
        case "$disconnect": await onDisconnect(); break;
      }
      return reply(200);
    } catch (e) {
      logError(route, "failed", e);
      return reply(500);
    }
  };
}
