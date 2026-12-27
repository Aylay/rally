// sponsor.ts — what a sponsor campaign shows at each moment of the match, DERIVED from its data.
import { START_OF_Q3 } from "./clock";
import { PREDICTIONS, type PredictionId } from "./match";

export interface Campaign {
  id: string;
  predictionId: PredictionId;      // the one prediction it presents
  isActive: boolean;
  startsAt?: string;               // ISO date in UTC, included
  endsAt?: string;                 // ISO date in UTC, excluded
}

export type Activation = "presented" | "win";

export interface ActivationMoment {
  seq: number;
  loopStartedAt: number | null;    // start of the loop in ms, null when unknown (local replay)
  isCorrect: boolean;              // true only when the pick is known to be right
  hasHalfTime?: boolean;           // the match stops at half time, which is when the win is shown
}

// How long the win message stays once the next prediction has opened.
const WIN_SEQUENCES_AFTER_NEXT_OPENS = 5;

/**
 * Whether the campaign is on, for the whole loop. Its dates are compared with the start of
 * the loop, so every client agrees and a campaign never stops in the middle of a match.
 */
export function isCampaignOn(campaign: Campaign, loopStartedAt: number | null): boolean {
  const { isActive, startsAt, endsAt } = campaign;
  if (!isActive) return false;
  if (startsAt === undefined && endsAt === undefined) return true;
  if (loopStartedAt === null) return false;
  return (startsAt === undefined || loopStartedAt >= Date.parse(startsAt))
    && (endsAt === undefined || loopStartedAt < Date.parse(endsAt));
}

/** What the campaign shows at `seq`. `isCorrect` has no effect before the result. */
export function activationOf(campaign: Campaign, { seq, loopStartedAt, isCorrect, hasHalfTime = false }: ActivationMoment): Activation | null {
  if (!isCampaignOn(campaign, loopStartedAt)) return null;
  const index = PREDICTIONS.findIndex((p) => p.id === campaign.predictionId);
  if (index === -1) return null;
  const prediction = PREDICTIONS[index];
  const nextOpensAt = PREDICTIONS[index + 1]?.openAtSequence ?? Infinity; // the last one lasts until the end

  if (seq < prediction.openAtSequence) return null;
  if (seq < nextOpensAt) return isCorrect && seq >= prediction.resolveAtSequence ? "win" : "presented";
  if (hasHalfTime && nextOpensAt === START_OF_Q3) return null; // the win had the whole break
  return isCorrect && seq < nextOpensAt + WIN_SEQUENCES_AFTER_NEXT_OPENS ? "win" : null;
}
