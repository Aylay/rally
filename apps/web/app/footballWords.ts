// footballWords.ts — the words that the pages of football share: the label of a state, and where a match is.
import type { LiveScore, MatchStatus, Status } from "./liveAnswers";
import { text, type TextId } from "./texts";

export const nameOf = ({ home, away }: { home: string; away: string }) => text("match.name", { home, away });

/** Null: nothing is known yet. */
export const CHIPS: Record<Status | MatchStatus | "loading", TextId | null> = {
  loading: null, live: "state.live", hold: "state.hold", checking: "state.final", open: "state.open", next: "state.next", postponed: "state.next",
  none: "state.none", down: "state.down", scheduled: "state.next", final: "state.final", abandoned: "football.abandoned",
};

const BREAKS: TextId[] = ["clock.break.1", "clock.break.2", "clock.break.3"];

/** What takes the place of the clock outside play. A break after the fourth quarter comes before extra time. */
export const wordOf = ({ phase, quarter }: LiveScore): TextId | null =>
  (phase === "playing" ? null : phase === "full" ? "clock.final" : phase === "break" ? BREAKS[quarter - 1] ?? "clock.extra" : "clock.extra");
