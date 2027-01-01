// footballLine.ts — the lead over time of a football match, laid out on a width. Pure functions.
// Each quarter takes a quarter of the width, whatever its length. The line stops at the moment reached.
import type { FootballPhase, FootballState, Play } from "@rally/engine";

const QUARTERS = 4;
const USUAL_LENGTH = 2_100; // seconds, for a quarter being played or whose length is not known
const SCALE_STEP = 24;      // points on each side

/** The moment of a match, and the lengths of its quarters. */
export type MatchClock = Pick<FootballState, "phase" | "quarter" | "clock" | "lengths">;
/** A lead that stays the same from one share of the width to another. Above zero, the first team leads. */
export type Segment = { from: number; to: number; lead: number };
/** `scale`: the lead, in points, that fills one side. */
export type LeadLine = { scale: number; segments: Segment[] };

export const pointsOf = ({ goal, behind }: { goal: number; behind: number }) => 6 * goal + behind;

export function footballLineOf({ phase, quarter, clock, lengths }: MatchClock, plays: Play[]): LeadLine {
  const isOver = (q: number) => q < quarter || (q === quarter && phase !== "playing");
  const lastPointOf = (q: number) => Math.max(0, ...plays.filter(({ to }) => to.quarter === q).map(({ to }) => to.clock ?? 0));
  const lengthOf = (q: number) => (isOver(q) ? lengths[q - 1] ?? Math.max(USUAL_LENGTH, lastPointOf(q)) : Math.max(USUAL_LENGTH, clock));
  const shareOf = (q: number, seconds: number) => {
    const length = lengthOf(q);
    return (q - 1 + (length > 0 ? Math.min(seconds / length, 1) : 1)) / QUARTERS;
  };

  const now = phase === "before" ? 0 : phase === "full" || quarter > QUARTERS ? 1
    : isOver(quarter) ? quarter / QUARTERS : shareOf(quarter, clock);
  const placeOf = ({ to }: Play) => {
    const place = to.quarter > QUARTERS ? 1 : to.clock !== null ? shareOf(to.quarter, to.clock)
      : isOver(to.quarter) ? to.quarter / QUARTERS : now;
    return Math.min(place, now); // a point whose time is not known may be placed later than the match
  };

  const segments: Segment[] = [{ from: 0, to: now, lead: 0 }];
  const placed = plays.map((play) => ({ place: placeOf(play), play })).sort((a, b) => a.place - b.place);
  for (const { place, play } of placed) {
    const last = segments[segments.length - 1];
    const lead = last.lead + (play.side === "home" ? 1 : -1) * (play.kind === "goal" ? 6 : 1);
    if (last.from === place) last.lead = lead; // several points at the same place are one step
    else {
      last.to = place;
      segments.push({ from: place, to: now, lead });
    }
  }
  const widest = Math.max(...segments.map(({ lead }) => Math.abs(lead)));
  return { scale: SCALE_STEP * Math.max(1, Math.ceil(widest / SCALE_STEP)), segments };
}

const PHASES: FootballPhase[] = ["before", "playing", "break", "extra", "full"];

/**
 * The same match, moved on to a later moment that came without its plays. The length of a quarter is only learnt
 * from the break that follows it. The same object when there is nothing later.
 */
export function movedTo<T extends MatchClock>(match: T, { phase, quarter, clock }: Pick<MatchClock, "phase" | "quarter" | "clock">): T {
  const isLater = quarter - match.quarter || PHASES.indexOf(phase) - PHASES.indexOf(match.phase) || clock - match.clock;
  if (isLater <= 0) return match;
  const isLengthKnown = quarter === match.quarter && match.phase === "playing" && phase !== "playing";
  const lengths = isLengthKnown ? match.lengths.map((length, i) => (i === quarter - 1 ? clock : length)) : match.lengths;
  return { ...match, phase, quarter, clock, lengths };
}
