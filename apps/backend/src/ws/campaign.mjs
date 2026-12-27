// What the campaign counts in a loop. Pure functions, on top of the engine: the campaign, the
// sequences and the right answer all come from it.
import {
  PREDICTIONS, SEED_EVENTS, deriveState, isCampaignOn, isWinningChoice, loopStartOf, sequenceStartOf,
} from "../../../../packages/engine/src/index.ts";

/**
 * The prediction that the campaign presents in the loop `cycleIndex`, and the UTC day it counts
 * for. Null when the campaign is off or missing.
 * The day is the one when the prediction opens, so a loop over midnight counts for a single day.
 */
export function campaignIn(campaign, anchor, cycleIndex) {
  const loopStartedAt = loopStartOf(anchor, cycleIndex);
  if (!campaign || !isCampaignOn(campaign, loopStartedAt)) return null;
  const prediction = PREDICTIONS.find((p) => p.id === campaign.predictionId);
  if (!prediction) return null;
  const opensAt = loopStartedAt + sequenceStartOf(anchor, prediction.openAtSequence);
  return { prediction, day: new Date(opensAt).toISOString().slice(0, 10) };
}

/** Whether `seq` goes from the opening of the prediction to its result, both included. */
export const isPresented = ({ openAtSequence, resolveAtSequence }, seq) =>
  seq >= openAtSequence && seq <= resolveAtSequence;

/** `{ players, entries, correct }` of a loop, from the items of its players. */
export function countPlayers(prediction, items) {
  const choices = items.map((item) => item[prediction.id]).filter((choice) => choice !== undefined);
  const result = deriveState(SEED_EVENTS, prediction.resolveAtSequence);
  return {
    // Someone can answer without having sent `seen`: they saw the prediction all the same.
    players: items.filter((item) => item.seen !== undefined || item[prediction.id] !== undefined).length,
    entries: choices.length,
    correct: choices.filter((choice) => isWinningChoice(prediction, result, choice)).length,
  };
}
