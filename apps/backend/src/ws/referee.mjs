// The referee: judges a pick, and tells the standings. Pure functions, on top of the engine.
// Correct answers, points, ranks and the picks of the bots are derived, never stored.
import { PREDICTIONS, computeStandings, lifecycle } from "../../../../packages/engine/src/index.ts";

const MAX_HUMAN_ROWS = 100;
const REFUSED_PHASES = { hidden: "not_open", locked: "locked", resolved: "locked" };

/**
 * Judges a pick at the position `clock` of the match, without any tolerance.
 * Gives the first `reason` to refuse it, if any, and the prediction when it is a known one of
 * the current loop.
 */
export function judgePick({ predictionId, choice, cycleIndex }, clock) {
  if (cycleIndex !== clock.cycleIndex) return { reason: "wrong_cycle" };
  const prediction = PREDICTIONS.find((p) => p.id === predictionId);
  if (!prediction) return { reason: "unknown_prediction" };
  if (!prediction.options.includes(choice)) return { prediction, reason: "unknown_choice" };
  return { prediction, reason: REFUSED_PHASES[lifecycle(prediction, clock.seq)] };
}

/** `{ predictionId: choice }`, from the item of a player in the loop. */
export const choicesOf = (item, predictions = PREDICTIONS) =>
  Object.fromEntries(predictions.filter((p) => item?.[p.id] !== undefined).map((p) => [p.id, item[p.id]]));

/**
 * The `standings` message, for `sender` (a connection).
 * `match`: `{ events }`, or `{ messages, timing }` when the feed is on. It only decides the points.
 * `items`: the players who picked in this loop, or only saw the campaign. `connections`: everyone connected.
 * A choice that can still change never appears in it, not even the sender's own.
 */
export function standingsMessage({ clock: { cycleIndex, seq }, match, items, connections, sender }) {
  // One entry per player. The name of a connection wins over the one stored with the picks, and
  // the sender comes last: its own connection was read with the strongest guarantee.
  // Someone who only saw the campaign has not picked: they are listed while connected, like anyone.
  const players = new Map(items.filter((item) => Object.keys(choicesOf(item)).length > 0)
    .map((item) => [item.playerId, { name: item.name, item }]));
  for (const { playerId, name } of [...connections, sender]) {
    if (playerId) players.set(playerId, { name, item: players.get(playerId)?.item });
  }

  // Without prototype: any nickname is a valid key, "constructor" included.
  const humanPicks = Object.create(null);
  for (const { name, item } of players.values()) humanPicks[name] = choicesOf(item);

  let humans = 0;
  const rows = computeStandings({ cycleIndex, seq, predictions: PREDICTIONS, humanPicks, ...match })
    .filter((row) => row.isBot || ++humans <= MAX_HUMAN_ROWS || row.name === sender.name);

  const isPhase = (...phases) => (p) => phases.includes(lifecycle(p, seq));
  const revealed = PREDICTIONS.filter(isPhase("locked", "resolved"));
  const listed = new Set(rows.filter((row) => !row.isBot).map((row) => row.name));
  const picks = Object.create(null);
  for (const { name, item } of players.values()) {
    const choices = choicesOf(item, revealed);
    if (listed.has(name) && Object.keys(choices).length > 0) picks[name] = choices;
  }

  const open = PREDICTIONS.find(isPhase("open"));
  const picked = open ? {
    predictionId: open.id,
    names: [...players.values()].filter(({ item }) => item?.[open.id] !== undefined).map(({ name }) => name).sort(), // code units
  } : null;

  return { type: "standings", cycleIndex, seq, rows, picks, picked };
}
