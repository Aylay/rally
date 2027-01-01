// matchRoom.ts — the room of a football match, outside React: who I am, who is there, and where the match is, on a
// single connection (connection.ts). My picks are in footballPicks.ts.
//
// - "Am I in?" has one answer: the server said `joined`.
// - Nobody joins without a click. A spot already taken in this match comes back on its own, each time the connection
//   opens and each time the tab is visible again: another tab of this browser may have joined or picked.
import { checkNickname } from "@rally/engine";
import { createConnection, type Connection } from "./connection";
import { parseRoomMessage, type FootballRoomMessage, type Played } from "./footballMessages";
import { createFootballPicks } from "./footballPicks";
import type { MatchRow } from "./liveAnswers";
import { saveNickname } from "./playerStorage";
import { forgetSeat, saveSeat, seatOf, watchSeats } from "./seatStorage";
import { createStore } from "./store";
import type { Refusal } from "./useRallyRoom";

const ROOM_URL = process.env.NEXT_PUBLIC_RALLY_LIVE_WS_URL;
const ANSWER_MS = 8_000;
const SILENCE_MS = 5 * 60_000; // the server cuts a connection that says nothing for 10 minutes

type Player = {
  name: string;
  isConfirmed: boolean;                      // accepted by the server at least once, in this tab or in another one
  stage: "joining" | "rejoining" | "joined"; // "joining": by a click, on this connection
};

export type RoomState = {
  /** "none": no address. "connecting": first attempt. "retrying": lost, quick retries. "down": the quick retries have failed. */
  link: "none" | "connecting" | "open" | "retrying" | "down";
  player: Player | null; // null: a visitor
  field: string | null;  // what the nickname field holds. null: nothing typed yet
  refusal: Refusal | null;
  isFull: boolean;       // the server has no spot left
  played: ({ rev: number } & Played) | null;
  standings: { rev: number; rows: MatchRow[] } | null;
  names: readonly string[]; // those who were seen joining: the standings may not have them yet
};

const INITIAL: RoomState = {
  link: ROOM_URL ? "connecting" : "none", player: null, field: null, refusal: null, isFull: false, played: null, standings: null, names: [],
};

export function createMatchRoom() {
  const store = createStore<RoomState>(INITIAL);
  const picks = createFootballPicks();
  const { get } = store;
  const update = (change: Partial<RoomState>) => store.set({ ...get(), ...change });

  let connection: Connection | null = null;
  let matchId = "";
  let token: string | null = null; // never displayed, never logged
  let isJoinAwaited = false, isSyncAwaited = false;
  let hasJoinedAgain = false; // because of a pick, since the last one that was accepted
  let isSyncDue = false;      // the silence has lasted too long in a hidden tab
  let silence: ReturnType<typeof setTimeout> | undefined;

  // ---------- What is sent ----------

  const settle = () => { if (!isJoinAwaited && !isSyncAwaited) connection?.settle(); };

  function sync() {
    isSyncDue = false;
    if (connection?.send({ action: "sync" }, ANSWER_MS)) isSyncAwaited = true;
  }

  function sendJoin(player: Player) {
    token ??= crypto.randomUUID();
    if (!connection?.send({ action: "join", v: 1, name: player.name, token }, ANSWER_MS)) return;
    isJoinAwaited = true;
    picks.joining();
    update({ player });
  }

  /** Takes the spot of this browser in the match, if there is one. */
  function takeSeat() {
    const seat = get().player ? null : seatOf(matchId);
    if (!seat) return;
    token = seat.token;
    update({ player: { name: seat.name, isConfirmed: true, stage: "rejoining" }, refusal: null });
  }
  function takeSeatOfAnotherTab() {
    if (get().player) return;
    takeSeat();
    const { player } = get();
    if (player) sendJoin(player);
  }

  function onVisibility() {
    if (document.hidden) return;
    if (isSyncDue) sync();
    const { player } = get();
    if (player?.stage === "joined") sendJoin(player); // for the picks made in another tab
    else takeSeatOfAnotherTab();
  }

  // ---------- The connection ----------

  function hear() {
    clearTimeout(silence);
    isSyncDue = false;
    silence = setTimeout(() => { if (document.hidden) isSyncDue = true; else sync(); }, SILENCE_MS);
  }

  function opened() {
    update({ link: "open" });
    hear();
    sync();
    const { player } = get();
    if (player) sendJoin({ ...player, stage: "rejoining" });
  }

  function closed(link: RoomState["link"]) {
    clearTimeout(silence);
    isJoinAwaited = isSyncAwaited = isSyncDue = false;
    picks.left();
    const { player } = get();
    update({ link, player: player && { ...player, stage: "rejoining" } });
  }

  /** Back to visitor, on the same connection. The picks belong to the nickname that is lost: someone who never had one keeps theirs. */
  function leave(change: Partial<RoomState>) {
    const { player } = get();
    picks.left();
    if (player?.isConfirmed) {
      picks.clear();
      token = null;
    }
    isJoinAwaited = false;
    settle();
    update({ player: null, ...change });
  }

  // ---------- What is received ----------

  const addName = (name: string) => (get().names.includes(name) ? get().names : [...get().names, name]);

  function refuseName(reason: Refusal["reason"]) {
    const { player } = get();
    if (!isJoinAwaited || !player) return;
    if (player.isConfirmed) forgetSeat(matchId);
    leave({ field: player.name, refusal: { reason, isAnswer: player.stage === "joining" } });
  }

  function receive(message: FootballRoomMessage) {
    const { player, played, standings } = get();
    switch (message.type) {
      case "match":
        isSyncAwaited = false;
        settle();
      // falls through
      case "live":
        if (!played || message.rev >= played.rev) update({ played: { rev: message.rev, state: message.state, closed: message.closed } });
        break;
      case "standings":
        if (!standings || message.rev >= standings.rev) update({ standings: { rev: message.rev, rows: message.rows } });
        break;
      case "player_joined": update({ names: addName(message.name) }); break;
      case "joined": {
        if (!isJoinAwaited || !player || !token) return;
        isJoinAwaited = false;
        settle();
        const { name } = message;
        saveSeat({ match: matchId, name, token });
        saveNickname(name);
        update({ player: { name, isConfirmed: true, stage: "joined" }, field: name, refusal: null, isFull: false, names: addName(name) });
        picks.joined(message.picks, player.isConfirmed);
        break;
      }
      case "name_taken": refuseName("taken"); break;
      case "name_invalid": refuseName(message.reason); break;
      case "match_full": if (isJoinAwaited) leave({ isFull: true }); break;
      case "pick_ok":
        hasJoinedAgain = false;
        picks.accepted(message.questionId, message.choice);
        break;
      case "pick_rejected":
        if (message.reason === "not_joined") {
          if (player?.stage !== "joined") return; // the spot is being asked for
          if (!hasJoinedAgain) {
            hasJoinedAgain = true;
            picks.left();
            return sendJoin({ ...player, stage: "rejoining" }); // `joined` sends the pick again
          }
        }
        picks.refused(message.questionId, message.reason, message.kept);
    }
  }

  return {
    get,
    subscribe: store.subscribe,
    picks,

    /** Opens the connection to the room of a match. Gives the function that closes it. */
    start(id: string) {
      matchId = id;
      takeSeat();
      if (!ROOM_URL) return () => {};
      const url = new URL(ROOM_URL);
      url.searchParams.set("match", id);
      connection = createConnection(url.href, {
        open: opened,
        message: (data) => {
          hear();
          const message = parseRoomMessage(data);
          if (message) receive(message);
        },
        lost: (isExhausted) => closed(isExhausted ? "down" : "retrying"),
        asleep: () => closed(get().link === "open" ? "connecting" : get().link),
      });
      picks.attach(connection);
      // After the connection, which opens again first when the tab is back.
      document.addEventListener("visibilitychange", onVisibility);
      const stopWatching = watchSeats(takeSeatOfAnotherTab);
      connection.start();
      return () => {
        document.removeEventListener("visibilitychange", onVisibility);
        stopWatching();
        connection?.stop();
        connection = null;
        closed("connecting");
      };
    },

    setField(field: string) { update({ field, refusal: null }); },

    /** A click on the button: the only way in. */
    enter(typed: string) {
      const nickname = checkNickname(typed);
      if (!nickname.ok) return update({ refusal: { reason: nickname.reason, isAnswer: true } });
      update({ refusal: null });
      sendJoin({ name: nickname.name, isConfirmed: false, stage: "joining" });
    },
  };
}
