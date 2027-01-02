// pickText.ts — what the screen says about my pick, derived from its entry.
import type { Phase } from "@rally/engine";
import type { PickRefusal } from "./messages";
import type { TextId } from "./texts";
import type { RoomView } from "./useRallyRoom";

/** Why the room of a football match refuses a pick. */
export type FootballPickRefusal = "not_joined" | "unknown_question" | "unknown_choice" | "not_open" | "locked" | "on_hold" | "rate_limited";
export type AnyPickRefusal = PickRefusal | FootballPickRefusal;

/** My pick on one prediction. On screen: `wanted` if there is one, otherwise `confirmed`. */
export type PickEntry = {
  confirmed?: string;  // saved by the server
  wanted?: string;     // clicked, not confirmed
  sent?: string;       // sent, not answered. Kept after a cut: the server may have it.
  isSlow?: boolean;    // no answer for 400 ms
  held?: PickText;     // the text shown just before the pick was sent, kept until then
  refusal?: { reason: AnyPickRefusal; kept: string | null }; // until the next click
};

export const choiceOf = (entry: PickEntry | undefined) => entry?.wanted ?? entry?.confirmed ?? null;

/** "visitor": plays alone. "offline": a player without their spot, for now. */
export type PlayMode = "visitor" | "offline" | "joined";

const TEXTS = {
  "pick-sending": "pick.sending",
  "pick-unconfirmed": "pick.unconfirmed",
  "pick-late": "pick.late",
  "pick-late-kept": "pick.lateKept",
  "pick-limit": "pick.limit",
  "pick-failed": "pick.failed",
  "pick-saved": "pick.saved",
  "pick-hold": "hold.status",
} as const satisfies Record<string, TextId>;
/** "pick-prompt": nothing picked yet. "pick-solo": picked by a visitor. Their words depend on the room. */
export type PickText = keyof typeof TEXTS | "pick-prompt" | "pick-solo";

const OPEN_ONLY: PickText[] = ["pick-prompt", "pick-solo", "pick-limit", "pick-failed", "pick-saved", "pick-hold"];

const isFailure = (text: PickText | undefined) =>
  text === "pick-late" || text === "pick-late-kept" || text === "pick-limit" || text === "pick-failed";

export const isRefusalText = (text: PickText | undefined) => isFailure(text) || text === "pick-hold";

/** The texts that say that something went wrong. A pause is not one. */
export const isErrorText = (text: PickText | null) => text !== null && (isFailure(text) || text === "pick-unconfirmed");

/** "sent": just sent, the answer is on its way. "unsaved": the text says that it is not saved yet. */
export type ChoiceState = "settled" | "sent" | "unsaved";

export function choiceStateOf(entry: PickEntry, text: PickText | null): ChoiceState {
  if (text === "pick-sending" || text === "pick-unconfirmed") return "unsaved";
  return entry.sent ? "sent" : "settled";
}

function firstThatFits(entry: PickEntry, mode: PlayMode): PickText {
  if (mode === "visitor") return entry.wanted ? "pick-solo" : "pick-prompt";
  if (mode === "joined" && entry.sent) return entry.isSlow ? "pick-sending" : entry.held ?? "pick-prompt";
  if (mode === "offline" && entry.wanted) return "pick-unconfirmed";
  if (entry.refusal) {
    const { reason, kept } = entry.refusal;
    if (reason === "locked") return kept === null ? "pick-late" : "pick-late-kept";
    if (reason === "on_hold") return "pick-hold";
    return reason === "rate_limited" ? "pick-limit" : "pick-failed";
  }
  return entry.confirmed ? "pick-saved" : "pick-prompt";
}

/** The state of my pick to put into words, or null when the card has its own text for the phase. */
export function pickTextOf(entry: PickEntry, phase: Phase, mode: PlayMode): PickText | null {
  if (phase !== "open" && phase !== "locked") return null;
  const text = firstThatFits(entry, mode);
  return phase === "locked" && OPEN_ONLY.includes(text) ? null : text;
}

/** The connection is open and the roster is up to date, with or without my spot. */
export const isRosterLive = (view: RoomView) => view === "joined" || view === "joining" || view === "form";

/** `hasOthers`: at least one other player is in the room. */
export function wordsOf(text: PickText, { view, hasOthers }: { view: RoomView; hasOthers: boolean }): TextId {
  if (text === "pick-prompt") return hasOthers && isRosterLive(view) ? "pick.open" : "pick.openAlone";
  if (text === "pick-solo") {
    const cannotJoin = view === "solo-offline" || view === "local-replay" || view === "hidden";
    return cannotJoin ? "pick.soloOnly" : "pick.soloVisitor";
  }
  return TEXTS[text];
}
