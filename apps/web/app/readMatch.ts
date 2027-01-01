// readMatch.ts — the match that a page is asked for, as the server of the site reads it. Never imported by the browser.
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { RefusedRead, isSlug, matchAnswerOf, matchQueryOf, readAnswer, type MatchAnswer } from "./liveAnswers";
import { matchPathOf } from "./paths";

const TIMEOUT_MS = 5_000;

/**
 * Read once for each request, whoever needs it. Null when it could not be read: the browser will try. An address that
 * leads to no match is a 404, and one that is not used any more a redirection.
 */
const readMatch = cache(async (slug: string): Promise<MatchAnswer | null> => {
  if (!isSlug(slug)) notFound();
  const address = process.env.RALLY_LIVE_SERVER_URL || process.env.NEXT_PUBLIC_RALLY_LIVE_URL; // the first one: for the tests only
  if (!address) return null;
  let answer: MatchAnswer;
  try {
    answer = await readAnswer(address, matchQueryOf(slug), matchAnswerOf, { timeoutMs: TIMEOUT_MS, cache: "no-store" });
  } catch (error) {
    if (error instanceof RefusedRead && error.status === 404) notFound();
    return null;
  }
  if (answer.match.slug !== slug) redirect(matchPathOf(answer.match.slug));
  return answer;
});
export default readMatch;
