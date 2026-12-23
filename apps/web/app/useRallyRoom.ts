"use client";
// useRallyRoom — the shared room: who I am, who is there, and the relay of picks, on a single
// connection (connection.ts). Presence.tsx only displays; page.tsx consumes the picks.
//
// - "Am I in?" has one answer: the server said `joined`. The roster never tells.
// - A known player joins again on their own, with the same name and token, each time the
//   connection opens. A player replaced by another tab is no longer known: only a click joins again.
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { checkNickname } from "@rally/engine";
import { createConnection, type Connection } from "./connection";
import { parseServerMessage, type NameRefusal } from "./messages";
import { forgetPlayer, playerAtLoad, savePlayer } from "./playerStorage";

const WS_URL = process.env.NEXT_PUBLIC_RALLY_WS_URL;
const JOIN_TIMEOUT_MS = 8_000;

// "connecting": first attempt. "retrying": lost, quick retries. "down": the quick retries have failed.
// A retry does not change the link until it opens, so the screen does not blink at each attempt.
type Link = "connecting" | "open" | "retrying" | "down";

type Player = {
  name: string;
  isConfirmed: boolean;                       // accepted by the server at least once
  stage: "joining" | "rejoining" | "joined";  // "joining": first join, sent by a click on this connection
};

const resumed = (name: string): Player => ({ name, isConfirmed: true, stage: "rejoining" });
const neverChanges = () => () => {};

export type RoomView =
  | "local-replay" | "hidden" | "joined" | "rejoining" | "reconnecting" | "solo-offline"
  | "waiting" | "joining" | "form";
export type NameError = "taken" | NameRefusal;

/** The single state that the banner shows. The order matters: the first that fits wins. */
function viewOf(link: Link, player: Player | null, isSynced: boolean, isLocalReplay: boolean): RoomView {
  if (isLocalReplay) return "local-replay";
  if (isSynced && !WS_URL) return "hidden";
  if (link === "open") return player?.stage ?? "form";
  if (link === "connecting") return player ? "rejoining" : "waiting";
  return player && link === "retrying" ? "reconnecting" : "solo-offline";
}

export default function useRallyRoom(opts: {
  cycle: number;                                    // current loop: tags outgoing picks, filters incoming ones
  canAcceptPick: (predictionId: string) => boolean; // lock rule, checked on the client
  isSynced: boolean;                                // the anchor is there: the connection may open
  isLocalReplay: boolean;
}) {
  const { isSynced, isLocalReplay } = opts;
  const [link, setLink] = useState<Link>("connecting");
  // The player saved by this tab, unknown to the server render. It counts until something changes.
  const saved = useSyncExternalStore(neverChanges, playerAtLoad, () => null);
  const [changedPlayer, setPlayer] = useState<Player | null | undefined>(undefined);
  const player = changedPlayer !== undefined ? changedPlayer : saved && resumed(saved.name); // null: a visitor
  const [roster, setRoster] = useState<string[]>([]);
  const [input, setInput] = useState<string | null>(null); // null: nothing typed yet
  const name = input ?? saved?.name ?? "";
  const [nameError, setNameError] = useState<NameError | null>(null);
  const [isReplaced, setIsReplaced] = useState(false);
  // nickname → { predictionId → choice } — current loop ONLY (cleared when it changes)
  const [remotePicks, setRemotePicks] = useState<Record<string, Record<string, string>>>({});

  const connectionRef = useRef<Connection | null>(null);
  const playerRef = useRef<Player | null>(null); // the same player, for the callbacks of the connection
  const tokenRef = useRef<string | null>(null);  // never displayed, never logged

  // New loop: picks from the previous one no longer count. Adjusted during render, before paint.
  const [picksCycle, setPicksCycle] = useState(opts.cycle);
  if (picksCycle !== opts.cycle) {
    setPicksCycle(opts.cycle);
    setRemotePicks({});
  }

  // Effect event: the socket callbacks ALWAYS see the current loop and lock rule,
  // without making them dependencies that would reopen the connection.
  const shouldAcceptPick = useEffectEvent((cycleIndex: number, predictionId: string) =>
    cycleIndex === opts.cycle && opts.canAcceptPick(predictionId));

  function changePlayer(next: Player | null) {
    playerRef.current = next;
    setPlayer(next);
  }

  function sendJoin(next: Player) {
    tokenRef.current ??= crypto.randomUUID();
    const message = { action: "join", v: 2, name: next.name, token: tokenRef.current };
    if (connectionRef.current?.send(message, JOIN_TIMEOUT_MS)) changePlayer(next);
  }

  const onOpen = useEffectEvent(() => {
    setLink("open");
    if (playerRef.current) sendJoin({ ...playerRef.current, stage: "rejoining" });
    else connectionRef.current?.settle();
  });

  const onLost = useEffectEvent((isExhausted: boolean) => {
    setLink(isExhausted ? "down" : "retrying");
    if (playerRef.current) changePlayer({ ...playerRef.current, stage: "rejoining" });
    if (playerRef.current && !isExhausted) return;
    setRoster([]); // solo: only me and the bots are left on the leaderboard
    setRemotePicks({});
  });

  const onAsleep = useEffectEvent(() => {
    setLink((previous) => (previous === "open" ? "connecting" : previous));
    if (playerRef.current) changePlayer({ ...playerRef.current, stage: "rejoining" });
  });

  /** Back to visitor, on the same connection. The token stays, for the next click on "Join". */
  function leave() {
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
        break;
      case "joined":
        if (!isJoinAwaited || !tokenRef.current) return; // late answer: another tab has taken the place since
        connectionRef.current?.settle();
        savePlayer({ name: message.name, token: tokenRef.current });
        changePlayer({ name: message.name, isConfirmed: true, stage: "joined" });
        setInput(message.name);
        break;
      case "name_taken":
      case "name_invalid":
        if (!isJoinAwaited) return;
        leave();
        setNameError(message.type === "name_taken" ? "taken" : message.reason);
        break;
      case "replaced":
        if (!current) return;
        leave();
        setInput(current.name);
        setIsReplaced(true);
        break;
      case "pick": {
        // Filters on RECEPTION, on the client: other loop or after the lock → ignored
        const { name: author, predictionId, choice, cycleIndex } = message;
        if (!shouldAcceptPick(cycleIndex, predictionId)) return;
        setRemotePicks((previous) => ({ ...previous, [author]: { ...previous[author], [predictionId]: choice } }));
      }
    }
  });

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
    return () => connection.stop();
  }, []);

  useEffect(() => {
    if (isSynced) connectionRef.current?.start();
  }, [isSynced]);

  const view = viewOf(link, player, isSynced, isLocalReplay);

  function setName(typed: string) {
    setInput(typed);
    setNameError(null);
  }

  function join() {
    if (view !== "form" || !name.trim()) return;
    const nickname = checkNickname(name);
    if (!nickname.ok) return setNameError(nickname.reason);
    setNameError(null);
    setIsReplaced(false);
    sendJoin({ name: nickname.name, isConfirmed: false, stage: "joining" });
  }

  // Sends MY pick to the relay. The server attaches my nickname (read from its table) and
  // broadcasts it to everyone, me included (the echo has no effect: same key, same value).
  // Without a connection the game is solo: the pick stays local.
  function sendPick(predictionId: string, choice: string) {
    connectionRef.current?.send({ action: "pick", predictionId, choice, cycleIndex: opts.cycle });
  }

  const me = player?.isConfirmed ? player.name : null;
  return { view, roster, name, setName, nameError, isReplaced, me, join, remotePicks, sendPick };
}
