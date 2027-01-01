// useMatchRoom.ts — the room of a football match, as its page shows it. What happens there is in matchRoom.ts.
import { useEffect, useState, useSyncExternalStore } from "react";
import { createFootballMatch } from "@rally/engine";
import { boardOf } from "./footballBoard";
import { questionsOpenIn } from "./footballQuestions";
import type { Played } from "./footballMessages";
import type { MatchAnswer } from "./liveAnswers";
import { createMatchRoom, type RoomState } from "./matchRoom";
import type { PlayMode } from "./pickText";
import { nicknameAtLoad } from "./playerStorage";
import type { TextId } from "./texts";
import type { RoomView } from "./useRallyRoom";

const neverChanges = () => () => {};
const NOT_STARTED: Played = { state: createFootballMatch(), closed: {} };

/** Nobody can enter: the server has no spot left, or refuses the connection of a full match. */
const isFullFor = ({ player, isFull, link }: RoomState, isReadFull: boolean) =>
  player === null && (isFull || (isReadFull && (link === "retrying" || link === "down")));

function viewOf({ link, player }: RoomState, isFull: boolean): RoomView {
  if (link === "none" || isFull) return "hidden";
  if (link === "open") return player?.stage ?? "form";
  if (link === "connecting") return player ? "rejoining" : "loading";
  return link === "retrying" ? "reconnecting" : "solo-offline";
}

const NOTICES: Partial<Record<RoomView, TextId>> = { "rejoining": "notice.rejoining", "reconnecting": "notice.reconnecting", "solo-offline": "notice.liveDown" };

/** `answer`: the public one, null while the picks are not open. The connection lasts as long as they are. */
export default function useMatchRoom(answer: MatchAnswer | null) {
  const [room] = useState(createMatchRoom);
  const state = useSyncExternalStore(room.subscribe, room.get, room.get);
  const { entries } = useSyncExternalStore(room.picks.subscribe, room.picks.get, room.picks.get);
  const nickname = useSyncExternalStore(neverChanges, nicknameAtLoad, () => null); // only fills the field in

  const { link, player } = state;
  const questions = answer ? questionsOpenIn(state.played ?? answer.live ?? NOT_STARTED) : [];
  const openIds = questions.map(({ id }) => id).join();
  const isHeld = answer?.status === "hold", matchId = answer?.match.id;

  // Both are declared first: a pick is judged on what is on screen.
  useEffect(() => room.picks.setOpen(openIds.split(",")), [room, openIds]);
  useEffect(() => room.picks.setHeld(isHeld), [room, isHeld, answer]);
  useEffect(() => (matchId === undefined ? undefined : room.start(matchId)), [room, matchId]);

  const isFull = isFullFor(state, answer?.isFull ?? false), view = viewOf(state, isFull);
  const me = player?.isConfirmed ? player.name : null;
  const mode: PlayMode = me === null ? "visitor" : view === "joined" ? "joined" : "offline";
  const name = state.field ?? nickname ?? "";
  const rows = boardOf(state.standings?.rows ?? answer?.standings ?? null, state.names);
  return {
    view, me, mode, isFull, isHeld, name, questions, entries, rows,
    refusal: state.refusal,
    notice: link === "none" ? "notice.liveDown" as const : NOTICES[view] ?? null,
    setName: room.setField,
    join: () => { if (view === "form") room.enter(name); },
    click: room.picks.click,
  };
}
export type MatchRoomView = ReturnType<typeof useMatchRoom>;
