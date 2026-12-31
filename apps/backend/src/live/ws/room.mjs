// The rules of the room of a match: who may connect, who owns a nickname, who receives what. The picks are judged
// by referee.mjs. The score is sent by the listener of the match, and here only to the page that asks for it.
// No AWS here: the store, the clock, the sending of the messages and the configuration are given.
import { createHash } from "node:crypto";
import { canonicalNickname, checkNickname, createFootballMatch } from "../../../../../packages/engine/src/index.ts";
import { isValid } from "../connections.mjs";
import { FOLLOWED_MS, HOUR_MS, MADE_UP_SEASON, isMatchId } from "../matches.mjs";
import { createSender } from "../sender.mjs";
import { messageOf, picksOf } from "../standings.mjs";
import { parseJoin, parsePick, parseSync } from "./messages.mjs";
import { readPick, refusalOf } from "./referee.mjs";

const LEASE_MS = 130 * 60_000; // 2 h 10: longer than API Gateway keeps a connection open (2 h)
const MATCH_ID_LENGTH = 30;
const MAX_READINGS = 5;        // of a player and a connection that keep changing during a join, or of a leaderboard
const SPREAD_MS = 1_000;       // pages that ask together do not all rank the players: most of them find it done

const reply = (statusCode) => ({ statusCode });

// Logs give reasons and numbers, never who: no body, token, nickname, choice or full error message.
const log = (event, reason, fields) => console.log(JSON.stringify({ route: "live-ws", event, reason, ...fields }));

// The token itself is never stored. With the match in it, the same token is another player in another match.
const playerIdOf = (token, matchId, canonical) =>
  createHash("sha256").update(`${token}\n${matchId}\n${canonical}`).digest("hex").slice(0, 32);

const originOf = (headers) => Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "origin")?.[1];

/** The match before anything is written of it. */
function untouched() {
  const { plays, ...state } = createFootballMatch();
  return { rev: 0, state, closed: {}, plays };
}

/**
 * `config`: `allowedOrigins` (array), `maxConnections`, `isLiveEnabled` and `isPreview`. `now()` gives the time in ms.
 * Returns the function that handles one event, with `post`, which sends a message to a connection.
 */
export function createRoom({ store, now, wait, config }) {
  return async function handle({ route, connectionId, headers, query, body }, post) {
    // The time of the event, read once, before anything else: a slow table must not make a pick late.
    const at = now();
    const sendToAll = createSender({ post, wait });
    const refuse = (reason) => log(route, reason);

    /** Sends a message to connections of a match. The dead ones are forgotten. */
    async function deliver(matchId, connectionIds, message) {
      const { failed, gone, error } = await sendToAll(connectionIds, message);
      if (failed > 0) log(route, "send-failed", { failed, error });
      await Promise.all(gone.map((id) => store.removeConnection(matchId, id)));
    }

    // ----- Routes -----

    /** Why the match cannot be joined now, with the status to answer, or undefined. */
    async function findRefusal(matchId) {
      if (!config.allowedOrigins.includes(originOf(headers))) return [403, "origin"];
      if (!config.isLiveEnabled) return [503, "off"];
      if (!isMatchId(matchId) || matchId.length > MATCH_ID_LENGTH) return [404, "malformed"];
      if (Number(matchId.split("-")[0]) === MADE_UP_SEASON && !config.isPreview) return [404, "not-preview"];
      const match = await store.getMatch(matchId);
      if (match?.follow !== "followed") return [404, "unknown-match"];
      if (match.startAt - at > HOUR_MS) return [404, "too-early"];
      if (at - match.startAt >= FOLLOWED_MS) return [404, "too-late"]; // even if nobody has seen its end
      if ((await store.getLive(matchId))?.endedAt) return [404, "ended"];
      // Two simultaneous connections can both pass: a small overrun is accepted.
      if ((await store.listConnections(matchId, at)).length >= config.maxConnections) return [503, "full"];
      return undefined;
    }

    async function onConnect() {
      const matchId = query?.match;
      const refusal = await findRefusal(matchId);
      if (refusal) {
        refuse(refusal[1]);
        return reply(refusal[0]);
      }
      await store.addConnection(matchId, connectionId, { joinedAt: at, expiresAt: at + LEASE_MS });
      return reply(200);
    }

    async function onJoin() {
      const request = parseJoin(body);
      if (!request) return refuse("malformed");
      const nickname = checkNickname(request.name);
      if (!nickname.ok) {
        refuse(nickname.reason);
        const connection = await store.getConnection(connectionId);
        if (!isValid(connection, at)) return;
        return deliver(connection.matchId, [connectionId], { type: "name_invalid", reason: nickname.reason });
      }
      const { name, canonical } = nickname;

      // Read again when another tab of the player, or another message of the page, came first.
      for (let i = 0; i < MAX_READINGS; i++) {
        const connection = await store.getConnection(connectionId);
        if (!isValid(connection, at)) return refuse("unknown-connection");
        if (connection.playerId && canonicalNickname(connection.name) !== canonical) return refuse("already-joined");
        const { matchId } = connection;
        const answer = (message) => deliver(matchId, [connectionId], message);

        const playerId = playerIdOf(request.token, matchId, canonical);
        const player = await store.getPlayer(matchId, playerId, now());
        if (player) {
          const isNamed = connection.playerId === playerId || (await store.nameConnection(connectionId, { playerId, name: player.name })).ok;
          if (!isNamed) continue;
          return answer({ type: "joined", name: player.name, picks: picksOf(player) });
        }

        const outcome = await store.addPlayer({ matchId, connectionId, playerId, name, canonical, now: now() });
        if (outcome === "changed") continue;
        if (outcome === "expired") return refuse(outcome);
        if (outcome !== "added") {
          refuse(outcome === "full" ? "match-full" : outcome);
          return answer({ type: outcome === "full" ? "match_full" : "name_taken" });
        }
        await answer({ type: "joined", name, picks: {} });
        const players = await store.countPlayers(matchId, now());
        return deliver(matchId, await store.listConnections(matchId, at), { type: "player_joined", name, players });
      }
      refuse("changing");
    }

    // Only the author ever receives a choice.
    async function onPick() {
      const pick = parsePick(body);
      if (!pick) return refuse("malformed");
      const { questionId, choice } = pick;
      const connection = await store.getConnection(connectionId);
      if (!isValid(connection, at)) return refuse("unknown-connection");
      const { matchId, playerId } = connection;
      const answer = (message) => deliver(matchId, [connectionId], message);
      const reject = (reason, player) => {
        refuse(reason);
        return answer({ type: "pick_rejected", questionId, reason, kept: player?.[questionId] ?? null });
      };

      if (!playerId) return reject("not_joined");
      const { question, reason } = readPick(pick);
      if (!question) return reject(reason);
      if (reason) return reject(reason, await store.getPlayer(matchId, playerId, now()));
      const [live, match] = await Promise.all([store.getLive(matchId), store.getMatch(matchId)]);
      // A match put off closes its room, even to the pages that are still there.
      const refusal = match?.startAt - at > HOUR_MS ? "not_open" : refusalOf(question, live, match?.startAt, at);
      if (refusal) return reject(refusal, await store.getPlayer(matchId, playerId, now()));
      const { ok, current } = await store.writePick(matchId, playerId, questionId, choice, now());
      if (!ok) return isValid(current, now()) ? reject("rate_limited", current) : reject("not_joined");
      return answer({ type: "pick_ok", questionId, choice });
    }

    // Open to everyone, without a player.
    async function onSync() {
      if (!parseSync(body)) return refuse("malformed");
      const connection = await store.getConnection(connectionId);
      if (!isValid(connection, at)) return refuse("unknown-connection");
      const { matchId } = connection;
      const [played, players] = await Promise.all([store.getPlayed(matchId), store.countPlayers(matchId, now())]);
      const { rev, state, closed, plays, sourceAt = null, heardAt = null } = played ?? untouched();
      await deliver(matchId, [connectionId], {
        type: "match", rev, state, closed, plays, sourceAt, heardAt, players, serverNow: now(),
      });
      try {
        await giveStandings(matchId, players);
      } catch (error) {
        log(route, "standings-failed", { error: error?.name }); // the page has the match all the same
      }
    }

    /** Sends the recorded leaderboard. It is made again when a player is missing, since reading them all costs a lot. */
    async function giveStandings(matchId, players) {
      let count = players;
      let hasWaited = false; // since the last leaderboard sent
      for (let i = 0; i < MAX_READINGS; i++) {
        let standings = await store.getStandings(matchId, now);
        if (standings?.players !== count) {
          if (!hasWaited) {
            hasWaited = true;
            await wait(store.draw(SPREAD_MS));
            count = await store.countPlayers(matchId, now());
            continue;
          }
          const { rev, state, closed, plays } = await store.getPlayed(matchId) ?? untouched();
          standings = await store.rankPlayers(matchId, { rev, state: { ...state, plays }, closed }, now);
        }
        const message = messageOf(standings, now());
        if (message) await deliver(matchId, [connectionId], message);
        // Whoever joined in the meantime was announced before this message, which does not have them.
        count = await store.countPlayers(matchId, now());
        if (count === standings.players) return;
        hasWaited = false;
      }
    }

    // The place of the player stays.
    async function onDisconnect() {
      const connection = await store.getConnection(connectionId);
      if (connection) await store.removeConnection(connection.matchId, connectionId);
    }

    try {
      switch (route) {
        case "$connect": return await onConnect();
        case "join": await onJoin(); break;
        case "pick": await onPick(); break;
        case "sync": await onSync(); break;
        case "$disconnect": await onDisconnect(); break;
      }
      return reply(200);
    } catch (error) {
      log(route, "failed", { error: error?.name });
      return reply(500);
    }
  };
}
