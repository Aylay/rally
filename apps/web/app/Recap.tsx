import { PREDICTIONS, type FeedResult, type PredictionId } from "@rally/engine";
import { isProvisional, winnersOf, type Match } from "./match";
import { answerOf, outcomeOf, shortOf } from "./outcome";
import OutcomeMark from "./OutcomeMark";
import { SponsorLine } from "./Sponsor";
import { ordinalOf, text } from "./texts";
import styles from "./Recap.module.css";

export type FinalRank = { rank: number; isShared: boolean };

/** The first sentence of the break. `rank`: null until the last result counts. `result`: the last one, null while it is missing. */
export function recapTitleOf(rank: FinalRank | null, hasPicked: boolean, result: FeedResult | null): string {
  if (!result) return text("recap.waiting");
  if (!rank || !hasPicked) return text(result.isOfficial ? "recap.noPick" : "recap.waiting");
  if (!result.isOfficial) return text(rank.isShared ? "recap.soFarEqual" : "recap.soFar", { ordinal: ordinalOf(rank.rank) });
  return text(rank.isShared ? "recap.finishedEqual" : "recap.finished", { ordinal: ordinalOf(rank.rank) });
}

const LABELS = { correct: "a11y.mark.correct", missed: "a11y.mark.missed", none: "a11y.mark.none" } as const;

type Props = {
  match: Match;
  choices: Record<string, string>; // mine, by prediction
  arePicksUnknown: boolean;        // the server has not given them back yet: `choices` may lack some
  presentedId: PredictionId | null; // the prediction of the sponsor
};

/** How my three picks went, in the order of the match. A result that is missing leaves its name alone. */
export default function Recap({ match, choices, arePicksUnknown, presentedId }: Props) {
  return (
    <ol>
      {PREDICTIONS.map((prediction) => {
        const winners = winnersOf(match, prediction);
        const outcome = outcomeOf(choices[prediction.id] ?? null, winners, arePicksUnknown);
        return (
          <li key={prediction.id} className={styles.line}>
            <OutcomeMark outcome={outcome} isProvisional={isProvisional(match, prediction)}
                         label={outcome === "unknown" ? undefined : text(LABELS[outcome])} />
            <span>{winners ? text("recap.line", { short: shortOf(prediction), answer: answerOf(winners) }) : shortOf(prediction)}</span>
            {outcome === "correct" && <b className={styles.points}>{text("recap.points")}</b>}
            {prediction.id === presentedId && <SponsorLine />}
          </li>
        );
      })}
    </ol>
  );
}
