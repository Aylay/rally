// A made-up match, played on the preview only: its script, and what it must give in the end. Everything is
// drawn from the seed by the engine.
import {
  FOOTBALL_QUESTIONS, answersOf, applyMessage, compareTimes, createFootballMatch, cutScript, readSourceMessage, scriptMatch,
} from "../../../../packages/engine/src/index.ts";

const MAX_SECONDS = 3_600;
const isWithin = (min, max) => (value) => Number.isFinite(value) && value >= min && value <= max;
const isWhole = (min, max) => (value) => Number.isInteger(value) && value >= min && value <= max;
const isSeconds = isWithin(0, MAX_SECONDS);

const FIELDS = {
  script: isWhole(1, 999_999),
  speed: isWhole(1, 20),
  delay: isSeconds,
  corrections: isWithin(0, 1),
  outage: (value) => Array.isArray(value) && value.length === 2 && value.every(isSeconds),
  late: (value) => value === true, // once the match is over, the source gives one more goal to the home side
};

/** A command with its default values, or undefined if a field is missing, unknown or out of bounds. */
export function readCommand(fields) {
  if (typeof fields !== "object" || fields === null || !Object.hasOwn(fields, "script")) return undefined;
  if (!Object.entries(fields).every(([name, value]) => Object.hasOwn(FIELDS, name) && FIELDS[name](value))) return undefined;
  return { speed: 1, delay: 60, corrections: 0, ...fields };
}

/** The script that the guard wrote with the match, or undefined if it cannot be read. */
export function parseScript(text) {
  try {
    return readCommand(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** What the source sends, `at` in ms of the match: its speed is not applied. */
export const messagesOf = ({ script, corrections }) => scriptMatch(String(script), { corrections }).messages;

/** The match at its end, for a listener that would miss nothing. */
export const finalStateOf = (script) => messagesOf(script).reduce(
  (state, { at, event, data }) => applyMessage(state, readSourceMessage(event, data), at).state, createFootballMatch(),
);

/** What the source answers about the match when its score is checked. */
export function gameOf(script, startAt, now) {
  const messages = messagesOf(script);
  const sent = messages.filter(({ at }) => startAt + at / script.speed <= now).length;
  const { data } = cutScript(messages, 0, sent)[1];
  if (!script.late || data.complete !== 100) return data;
  return { ...data, hgoals: data.hgoals + 1, hscore: data.hscore + 6 };
}

/** The answers to the 21 questions, by identifier. */
export const answersIn = (state) => Object.fromEntries(FOOTBALL_QUESTIONS.map((question) => [question.id, answersOf(question, state)]));

/** How many points have an interval instead of an exact moment. */
export const countUnknown = ({ plays }) => plays.filter(({ from, to }) => compareTimes(from, to) !== 0).length;

export const isSameTotal = (a, b) => typeof a === "object" && a !== null
  && ["home", "away"].every((side) => a[side].goal === b[side].goal && a[side].behind === b[side].behind);

/** Compares what a listener has found with the script. An answer that is missing is not a wrong one. */
export function checkState(state, script) {
  const right = finalStateOf(script);
  const expected = answersIn(right);
  const count = { same: 0, unanswered: 0, wrong: 0 };
  for (const [id, answers] of Object.entries(answersIn(state))) {
    if (JSON.stringify(answers) === JSON.stringify(expected[id])) count.same += 1;
    else if (!answers?.length) count.unanswered += 1;
    else count.wrong += 1;
  }
  return {
    isRight: isSameTotal(state.totals, right.totals) && count.wrong === 0,
    totals: state.totals, ...count, unknownPlays: countUnknown(state),
  };
}
