"use client";
// useRallyRoom — the shared room: who I am and who is there, on a single connection
// (connection.ts). It passes the messages about the game to picks.ts, scores.ts and feed.ts,
// and tells seen.ts who I am.
// The components only display.
//
// - "Am I in?" has one answer: the server said `joined`. The roster never tells.
// - A known player joins again on their own, with the same name and token, each time the
//   connection opens. A player replaced by another tab is no longer known: only a click joins again.
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { checkNickname, type ClockTiming, type MatchPrediction } from "@rally/engine";
import type { FeedStore } from "./useFeed";
import { createConnection, type Connection } from "./connection";
import { parseServerMessage, type NameRefusal } from "./messages";
import { matchOf, type Match } from "./match";
import { createPicks } from "./picks";
import type { PlayMode } from "./pickText";
import { blankScores, createScores } from "./scores";
import { createSeen } from "./seen";
import { forgetPlayer, nicknameAtLoad, playerAtLoad, saveNickname, savePlayer } from "./playerStorage";
import { roundOf } from "./store";
import type { Clock } from "./useMatchClock";

const WS_URL = process.env.NEXT_PUBLIC_RALLY_WS_URL;
const JOIN_TIMEOUT_MS = 8_000;

// "connecting": first attempt. "retrying": lost, quick retries. "down": the quick retries have failed.
// A retry does not change the link until it opens, so the screen does not blink at each attempt.
type Link = "connecting" | "open" | "retrying" | "down";

type Player = {
  name: string;
  isConfirmed: boolean;                       // accepted by the server at least once
  stage: "joining" | "rejoining" | "joined";  // "joining": first join, sent by a click on this connection
  isSaved: boolean;                           // found at the load of the page, and not accepted since
};

const resumed = (name: string): Player => ({ name, isConfirmed: true, stage: "rejoining", isSaved: true });
const neverChanges = () => () => {};
const NO_ENTRIES: ReturnType<ReturnType<typeof createPicks>["get"]>["entries"] = new Map();

export type RoomView =
  | "loading" | "local-replay" | "hidden" | "joined" | "rejoining" | "reconnecting" | "solo-offline"
  | "waiting" | "joining" | "form";
/**
 * Why the nickname is refused. Each refusal is a new object, even for the same reason. `isAnswer`: it answers
 * the player, who has just sent the form. Otherwise, the page was asking for the spot again on its own.
 */
export type Refusal = { reason: "taken" | NameRefusal; isAnswer: boolean };

/** The single state that the page shows. The order matters: the first that fits wins. */
function viewOf(link: Link, player: Player | null, clock: Clock): RoomView {
  if (clock === "loading") return "loading";
  if (clock === "local") return "local-replay";
  if (!WS_URL) return "hidden";
  if (link === "open") return player?.stage ?? "form";
  if (link === "connecting") return player ? "rejoining" : "waiting";
  return player && link === "retrying" ? "reconnecting" : "solo-offline";
}

export default function useRallyRoom(opts: {
  cycle: number; // current loop: a message about another one is ignored
  seq: number;
  clock: Clock; // "shared": the connection may open
  timing: ClockTiming;
  presented: MatchPrediction | null; // by the sponsor, in this loop
  feed: FeedStore;
  match: Match;
  isFeedOn: boolean; // in this loop
}) {
  const { cycle, seq, clock, timing, presented, feed, match, isFeedOn } = opts;
  const [link, setLink] = useState<Link>("connecting");
  // The player saved by this tab, unknown to the server render. It counts until something changes.
  const saved = useSyncExternalStore(neverChanges, playerAtLoad, () => null);
  const [changedPlayer, setPlayer] = useState<Player | null | undefined>(undefined);
  const player = changedPlayer !== undefined ? changedPlayer : saved && resumed(saved.name); // null: a visitor
  const [roster, setRoster] = useState<string[]>([]);
  const [isRosterFresh, setIsRosterFresh] = useState(false); // received on this connection
  const [input, setInput] = useState<string | null>(null); // null: nothing typed yet
  const lastName = useSyncExternalStore(neverChanges, nicknameAtLoad, () => null); // only fills the field in
  const name = input ?? saved?.name ?? lastName ?? "";
  const [refusal, setRefusal] = useState<Refusal | null>(null); // of the nickname
  const [isReplaced, setIsReplaced] = useState(false);

  // The picks and the scores of another round are never shown, not even while the new one starts.
  const round = roundOf(clock, cycle);
  const [picks] = useState(createPicks);
  const [scores] = useState(createScores);
  const [seen] = useState(createSeen);
  const picksState = useSyncExternalStore(picks.subscribe, picks.get, picks.get);
  const scoresState = useSyncExternalStore(scores.subscribe, scores.get, scores.get);

  const connectionRef = useRef<Connection | null>(null);
  const playerRef = useRef<Player | null>(null); // the same player, for the callbacks of the connection
  const tokenRef = useRef<string | null>(null);  // never displayed, never logged

  function changePlayer(next: Player | null) {
    playerRef.current = next;
    setPlayer(next);
  }

  function sendJoin(next: Player) {
    tokenRef.current ??= crypto.randomUUID();
    const message = { action: "join", v: 2, name: next.name, token: tokenRef.current };
    if (!connectionRef.current?.send(message, JOIN_TIMEOUT_MS)) return;
    changePlayer(next);
    seen.joining();
  }

  const onOpen = useEffectEvent(() => {
    setLink("open");
    if (playerRef.current) sendJoin({ ...playerRef.current, stage: "rejoining" });
    else connectionRef.current?.settle();
    seen.opened();
    scores.opened();
    feed.opened();
  });

  const onLost = useEffectEvent((isExhausted: boolean) => {
    setIsRosterFresh(false);
    picks.left();
    scores.closed();
    seen.closed();
    feed.closed();
    setLink(isExhausted ? "down" : "retrying");
    if (playerRef.current) changePlayer({ ...playerRef.current, stage: "rejoining" });
    if (playerRef.current && !isExhausted) return;
    setRoster([]); // solo: only me and the bots are left on the leaderboard
    scores.forget();
  });

  const onAsleep = useEffectEvent(() => {
    setIsRosterFresh(false);
    picks.left();
    scores.closed();
    seen.closed();
    feed.closed();
    setLink((previous) => (previous === "open" ? "connecting" : previous));
    if (playerRef.current) changePlayer({ ...playerRef.current, stage: "rejoining" });
  });

  /**
   * Back to visitor, on the same connection. The token stays, for the next click on "Join".
   * The picks belong to the nickname that is lost. Someone who never had one keeps theirs.
   */
  function leave() {
    picks.left();
    if (playerRef.current?.isConfirmed) picks.clear();
    seen.left();
    connectionRef.current?.settle();
    forgetPlayer();
    changePlayer(null);
  }

  const onMessage = useEffectEvent((data: unknown) => {
    const message = parseServerMessage(data);
    const current = playerRef.current;
    const isJoinAwaited = current !== null && current.stage !== "joined";
    switch (message?.type) {
      case "roster":
        setRoster(message.players);
        setIsRosterFresh(true);
        break;
      case "joined": {
        if (!isJoinAwaited || !tokenRef.current) return; // late answer: another tab has taken the place since
        const saved = message.cycleIndex === cycle ? message.picks : {};
        connectionRef.current?.settle();
        savePlayer({ name: message.name, token: tokenRef.current });
        saveNickname(message.name);
        changePlayer({ name: message.name, isConfirmed: true, stage: "joined", isSaved: false });
        setInput(message.name);
        picks.joined(saved, current.isConfirmed);
        scores.joined(message.name, Object.keys(saved).length > 0);
        seen.joined(message.name);
        break;
      }
      case "name_taken":
      case "name_invalid":
        if (!isJoinAwaited) return;
        leave();
        setRefusal({ reason: message.type === "name_taken" ? "taken" : message.reason, isAnswer: current.stage === "joining" });
        break;
      case "replaced":
        if (!current) return;
        leave();
        setInput(current.name);
        setIsReplaced(true);
        break;
      case "pick_ok": picks.accepted(message); break;
      case "pick_rejected": picks.refused(message); break;
      case "picked": scores.picked(message); break;
      case "standings":
        // What is known now: the last messages may not be on screen yet.
        scores.received(message, isFeedOn ? matchOf(feed.get().messages, seq, timing) : null);
        break;
      case "feed_status": feed.told(message.status); break;
      case "feed": feed.add(message.cycleIndex, message.messages);
    }
  });

  // Declared first: a message is judged at the position on screen.
  useEffect(() => {
    const moment = { round, cycle, seq };
    picks.setMoment(moment);
    seen.setMoment(moment, presented);
    const isSeen = seen.isSentAs(playerRef.current?.name ?? null);
    scores.setMoment(moment, picks.isConfirmed, (id) => isSeen && id === presented?.id, isFeedOn ? match : null);
  }, [picks, scores, seen, round, cycle, seq, presented, match, isFeedOn]);

  // Declared before the effect that starts the connection: the saved player must be known when it opens.
  useEffect(() => {
    const player = playerAtLoad();
    playerRef.current = player && resumed(player.name);
    tokenRef.current = player && player.token;
    if (!WS_URL) return;
    const connection = createConnection(WS_URL, {
      open: () => onOpen(),
      message: (data) => onMessage(data),
      lost: (isExhausted) => onLost(isExhausted),
      asleep: () => onAsleep(),
    });
    connectionRef.current = connection;
    picks.attach(connection);
    scores.attach(connection);
    seen.attach(connection);
    feed.attach(connection);
    return () => {
      connection.stop();
      picks.left();
      scores.closed();
      seen.closed();
      feed.closed();
    };
  }, [picks, scores, seen, feed]);

  useEffect(() => {
    if (clock === "shared") connectionRef.current?.start();
  }, [clock]);

  const view = viewOf(link, player, clock);

  function setName(typed: string) {
    setInput(typed);
    setRefusal(null);
  }

  function join() {
    if (view !== "form") return;
    const nickname = checkNickname(name);
    if (!nickname.ok) return setRefusal({ reason: nickname.reason, isAnswer: true });
    setRefusal(null);
    setIsReplaced(false);
    sendJoin({ name: nickname.name, isConfirmed: false, stage: "joining", isSaved: false });
  }

  const me = player?.isConfirmed ? player.name : null;
  const mode: PlayMode = me === null || view === "local-replay" || view === "hidden" ? "visitor"
    : view === "joined" ? "joined" : "offline";
  return {
    view, name, setName, refusal, isReplaced, me, join, mode,
    isSpotUnknown: (view === "rejoining" || view === "reconnecting") && player !== null && player.isSaved,
    /** After a reload, until the server gives my picks of this loop back, or until the next loop. */
    arePicksUnknown: mode === "offline" && !picksState.isComplete,
    /** The server has told that I am the only player in the room. */
    isAlone: view === "joined" && me !== null && isRosterFresh && roster.includes(me) && roster.every((player) => player === me),
    // A player always counts themselves: the roster can arrive after `joined`.
    roster: me === null || roster.includes(me) ? roster : [...roster, me],
    picks: picksState.round === round ? picksState.entries : NO_ENTRIES,
    scores: scoresState.round === round ? scoresState : blankScores(round),
    isOpen: link === "open",
    click: picks.click,
    showPanel: seen.show,
  };
}
