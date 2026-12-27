import { PREDICTIONS, type PredictionId } from "@rally/engine";
import { answerOf, outcomeOf, shortOf, winnersOf } from "./outcome";
import OutcomeMark from "./OutcomeMark";
import { SponsorLine } from "./Sponsor";
import { ordinalOf, text } from "./texts";
import styles from "./Recap.module.css";

export type FinalRank = { rank: number; isShared: boolean };

/** The first sentence of the break. `rank`: null until the last result counts. */
export function recapTitleOf(rank: FinalRank | null, hasPicked: boolean): string {
  if (!rank || !hasPicked) return text("recap.noPick");
  return text(rank.isShared ? "recap.finishedEqual" : "recap.finished", { ordinal: ordinalOf(rank.rank) });
}

const LABELS = { correct: "a11y.mark.correct", missed: "a11y.mark.missed", none: "a11y.mark.none" } as const;

type Props = {
  choices: Record<string, string>; // mine, by prediction
  arePicksUnknown: boolean;        // the server has not given them back yet: `choices` may lack some
  presentedId: PredictionId | null; // the prediction of the sponsor
};

/** How my three picks went, in the order of the match. */
export default function Recap({ choices, arePicksUnknown, presentedId }: Props) {
  return (
    <ol>
      {PREDICTIONS.map((prediction) => {
        const winners = winnersOf(prediction);
        const outcome = outcomeOf(choices[prediction.id] ?? null, winners, arePicksUnknown);
        return (
          <li key={prediction.id} className={styles.line}>
            <OutcomeMark outcome={outcome} label={outcome === "unknown" ? undefined : text(LABELS[outcome])} />
            <span>{text("recap.line", { short: shortOf(prediction), answer: answerOf(winners) })}</span>
            {outcome === "correct" && <b className={styles.points}>{text("recap.points")}</b>}
            {prediction.id === presentedId && <SponsorLine />}
          </li>
        );
      })}
    </ol>
  );
}
