// pickText.ts — what the screen says about my pick, derived from its entry.
import type { Phase } from "@rally/engine";
import type { PickRefusal } from "./messages";

/** My pick on one prediction. On screen: `wanted` if there is one, otherwise `confirmed`. */
export type PickEntry = {
  confirmed?: string;  // saved by the server
  wanted?: string;     // clicked, not confirmed
  sent?: string;       // sent, not answered. Kept after a cut: the server may have it.
  isSlow?: boolean;    // no answer for 400 ms
  held?: PickText;     // the text shown just before the pick was sent, kept until then
  refusal?: { reason: PickRefusal; kept: string | null }; // until the next click
};

export const choiceOf = (entry: PickEntry | undefined) => entry?.wanted ?? entry?.confirmed ?? null;

/** "visitor": plays alone. "offline": a player without their spot, for now. */
export type PlayMode = "visitor" | "offline" | "joined";

const TEXTS = {
  "pick-prompt": "Tap an option — picks close soon",
  "pick-solo": "You can still change until picks close",
  "pick-sending": "Saving your pick…",
  "pick-unconfirmed": "Not saved yet. We'll retry if picks are still open.",
  "pick-late": "Too late. Picks were already closed.",
  "pick-late-kept": "Too late to change. Your earlier pick stands.",
  "pick-limit": "Too many changes. Your last saved pick stands.",
  "pick-failed": "That pick didn't go through. Try again.",
  "pick-saved": "Pick saved. You can change it until picks close.",
};
export type PickText = keyof typeof TEXTS;

const OPEN_ONLY: PickText[] = ["pick-prompt", "pick-solo", "pick-limit", "pick-failed", "pick-saved"];

export const isRefusalText = (text: PickText | undefined) =>
  text === "pick-late" || text === "pick-late-kept" || text === "pick-limit" || text === "pick-failed";

function firstThatFits(entry: PickEntry, mode: PlayMode): PickText {
  if (mode === "visitor") return entry.wanted ? "pick-solo" : "pick-prompt";
  if (mode === "joined" && entry.sent) return entry.isSlow ? "pick-sending" : entry.held ?? "pick-prompt";
  if (mode === "offline" && entry.wanted) return "pick-unconfirmed";
  if (entry.refusal) {
    const { reason, kept } = entry.refusal;
    if (reason === "locked") return kept === null ? "pick-late" : "pick-late-kept";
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

export const wordsOf = (text: PickText | null) => text && TEXTS[text];
