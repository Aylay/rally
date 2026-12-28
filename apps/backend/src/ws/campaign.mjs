// What the campaign counts in a loop. Pure functions, on top of the engine: the campaign, the
// sequences and the right answer all come from it.
import {
  PREDICTIONS, deriveState, isCampaignOn, loopStartOf, resolve, resultOf, sequenceStartOf,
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

/**
 * The right answers to count at `seq`, or null when it is too early. `match`: `{ events }`, or
 * `{ messages }` when the feed is on. A provisional result is not counted: a correction may change it.
 */
export function winnersToCount(prediction, seq, { events, messages }) {
  const { resolveAtSequence } = prediction;
  if (seq < resolveAtSequence) return null;
  if (events) return resolve(prediction, deriveState(events, resolveAtSequence));
  const result = resultOf(prediction, messages);
  return result?.isOfficial ? result.winners : null;
}

/** `{ players, entries, correct }` of a loop, from the items of its players and its right answers. */
export function countPlayers(prediction, items, winners) {
  const choices = items.map((item) => item[prediction.id]).filter((choice) => choice !== undefined);
  return {
    // Someone can answer without having sent `seen`: they saw the prediction all the same.
    players: items.filter((item) => item.seen !== undefined || item[prediction.id] !== undefined).length,
    entries: choices.length,
    correct: choices.filter((choice) => winners.includes(choice)).length,
  };
}
