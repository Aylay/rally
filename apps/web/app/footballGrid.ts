// footballGrid.ts — the score and the answers of each quarter of a match that is over. Pure functions. The answers are
// those of the engine. The score of a quarter follows the same rule: when it is not certain, it is not given.
import { FOOTBALL_QUESTIONS, answersOf, type FootballAnswer, type FootballQuestion, type FootballState, type FootballTotals } from "@rally/engine";

const LAST_QUARTER = 4;

/** `answers`: none when there is no result, or when it is not known. Two when both teams are right. */
export type Answered = { question: FootballQuestion; answers: FootballAnswer[] };
/** `totals`: since the start of the match. Null when a point may have been scored before or after the end of the quarter. */
export type QuarterResult = { quarter: number; totals: FootballTotals | null; answered: Answered[] };

function totalsAfter(quarter: number, { plays, gapFrom }: FootballState): FootballTotals | null {
  const isMissing = gapFrom !== null && gapFrom.quarter <= quarter; // points of this quarter may not have been received
  if (isMissing || plays.some(({ from, to }) => from.quarter <= quarter && to.quarter > quarter)) return null;
  const totals: FootballTotals = { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } };
  for (const { side, kind, to } of plays) if (to.quarter <= quarter) totals[side][kind]++;
  return totals;
}

/** The quarters that have started, then the whole match. */
export function gridOf(state: FootballState): { quarters: QuarterResult[]; whole: Answered[] } {
  const answeredOf = (quarter: number | null): Answered[] => FOOTBALL_QUESTIONS.filter((question) => question.quarter === quarter)
    .map((question) => ({ question, answers: answersOf(question, state) ?? [] }));
  const started = Array.from({ length: Math.min(state.quarter, LAST_QUARTER) }, (_, i) => i + 1);
  return {
    quarters: started.map((quarter) => ({ quarter, totals: totalsAfter(quarter, state), answered: answeredOf(quarter) })),
    whole: answeredOf(null),
  };
}
