// The referee: judges a pick. Pure functions, on top of the engine. The time is the one of the event, on the server.
import {
  FOOTBALL_QUESTIONS, closeQuestions, createFootballMatch, isQuestionOpen,
} from "../../../../../packages/engine/src/index.ts";
import { parseScript } from "../made-up.mjs";
import { isOnHold, momentAt } from "../played.mjs";

/** `{ question }`, or the first `reason` why the pick cannot be read, with the question when it is known. */
export function readPick({ questionId, choice }) {
  const question = FOOTBALL_QUESTIONS.find(({ id }) => id === questionId);
  if (!question) return { reason: "unknown_question" };
  return { question, reason: question.options.includes(choice) ? undefined : "unknown_choice" };
}

/**
 * Why a question takes no pick at the time `at`, or undefined. `live`: the live item, missing or without a state
 * until the match is listened to. `startAt`: when it should start. What the time closes is closed, even if no
 * listener has written it yet.
 */
export function refusalOf(question, live, startAt, at) {
  const state = live?.state ? JSON.parse(live.state) : createFootballMatch();
  const speed = live?.script ? parseScript(live.script)?.speed ?? 1 : 1; // only a made-up match has a script
  const time = momentAt(state, live?.clockAt, at, speed);
  const closed = closeQuestions(live?.closed ? JSON.parse(live.closed) : {}, time, state.totals);
  if (Object.hasOwn(closed, question.id)) return "locked";
  if (!isQuestionOpen(question, time, closed)) return "not_open";
  const { sourceAt, heardAt } = live ?? {};
  return isOnHold({ phase: state.phase, startAt, sourceAt, heardAt }, at) ? "on_hold" : undefined;
}

/** `{ questionId: choice }`, from the item of a player. */
export const picksOf = (player) =>
  Object.fromEntries(FOOTBALL_QUESTIONS.filter(({ id }) => player[id] !== undefined).map(({ id }) => [id, player[id]]));
