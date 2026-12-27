// timeline.ts — the match laid out on a width. The four quarters take the same share of it, and inside a quarter
// every sequence does. The line and the track read their positions here, so that they always agree.
import { SEED_EVENTS, deriveState, type MatchPrediction, type MatchState } from "@rally/engine";

const LAST_SEQUENCE = SEED_EVENTS[SEED_EVENTS.length - 1].sequence;

/** The first sequence of each quarter. */
export const QUARTERS = [...new Set(SEED_EVENTS.map((event) => event.period))]
  .map((period) => ({ period, first: SEED_EVENTS.find((event) => event.period === period)!.sequence }));

/** The end of a sequence, as a share of the width. 0 is the start of the match. */
export function shareOf(sequence: number): number {
  const index = Math.max(QUARTERS.findLastIndex(({ first }) => first <= sequence), 0);
  const { first } = QUARTERS[index], next = QUARTERS[index + 1]?.first ?? LAST_SEQUENCE + 1;
  return (index + (sequence - first + 1) / (next - first)) / QUARTERS.length;
}

/** The same, in CSS. The start of a sequence is the end of the one before. */
export const endOf = (sequence: number) => `${shareOf(sequence) * 100}%`;
export const startOf = (sequence: number) => endOf(sequence - 1);

/** The box of a range of sequences, both included. */
export const spanOf = (first: number, last: number) =>
  ({ left: startOf(first), width: `${(shareOf(last) - shareOf(first - 1)) * 100}%` });
export const windowOf = (p: MatchPrediction) => spanOf(p.openAtSequence, p.resolveAtSequence);

/** The lead of France, in points. Below zero, Australia leads. */
export const leadOf = ({ scoreByTeam }: MatchState) => (scoreByTeam.team_fra ?? 0) - (scoreByTeam.team_aus ?? 0);

/** The lead after each event, in order. */
export const LEADS = SEED_EVENTS.map(({ sequence }) => ({ sequence, lead: leadOf(deriveState(SEED_EVENTS, sequence)) }));
