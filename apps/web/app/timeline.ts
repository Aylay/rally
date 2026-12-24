// timeline.ts — the match laid out on a width. Every sequence takes the same share of it, and the line and
// the track read their positions here, so that they always agree.
import { SEED_EVENTS, deriveState, type MatchPrediction, type MatchState } from "@rally/engine";

const LAST_SEQUENCE = SEED_EVENTS[SEED_EVENTS.length - 1].sequence;

/** The end of a sequence, as a share of the width. */
export const shareOf = (sequence: number) => sequence / LAST_SEQUENCE;

/** The same, in CSS. The start of a sequence is the end of the one before. */
export const endOf = (sequence: number) => `${shareOf(sequence) * 100}%`;
export const startOf = (sequence: number) => endOf(sequence - 1);

/** The box of a range of sequences, both included. */
export const spanOf = (first: number, last: number) => ({ left: startOf(first), width: endOf(last - first + 1) });
export const windowOf = (p: MatchPrediction) => spanOf(p.openAtSequence, p.resolveAtSequence);

/** The lead of France, in points. Below zero, Australia leads. */
export const leadOf = ({ scoreByTeam }: MatchState) => (scoreByTeam.team_fra ?? 0) - (scoreByTeam.team_aus ?? 0);

/** The lead after each event, in order. */
export const LEADS = SEED_EVENTS.map(({ sequence }) => ({ sequence, lead: leadOf(deriveState(SEED_EVENTS, sequence)) }));

/** The first sequence of each quarter. */
export const QUARTERS = [...new Set(SEED_EVENTS.map((event) => event.period))]
  .map((period) => ({ period, first: SEED_EVENTS.find((event) => event.period === period)!.sequence }));
