import { Fragment } from "react";
import { PREDICTIONS } from "@rally/engine";
import { isProvisional, phaseOf, winnersOf, type Match } from "./match";
import { outcomeOf, shortOf } from "./outcome";
import OutcomeMark from "./OutcomeMark";
import { spanOf, windowOf } from "./timeline";
import styles from "./Track.module.css";

type Props = {
  match: Match | null; // null: not known yet
  seq: number;
  choices: Record<string, string>; // mine, by prediction
  arePicksUnknown: boolean;        // the server has not given them back yet: `choices` may lack some
};

/** The windows of the predictions, under the line and on the same scale, and how mine went. */
export default function Track({ match, seq, choices, arePicksUnknown }: Props) {
  return (
    <div className={styles.track} aria-hidden="true">
      {PREDICTIONS.map((prediction) => {
        const { id, openAtSequence, lockAtSequence, resolveAtSequence } = prediction;
        const phase = match ? phaseOf(prediction, seq, match) : "hidden";
        const pick = choices[id] ?? null;
        return (
          <Fragment key={id}>
            <div className={`${styles.window} ${phase === "open" || phase === "locked" ? styles.current : ""}`}
                 style={windowOf(prediction)} data-window={id}>
              <span>{shortOf(prediction)}</span>
              {match && phase === "resolved" && <OutcomeMark outcome={outcomeOf(pick, winnersOf(match, prediction), arePicksUnknown)}
                                                                 isProvisional={isProvisional(match, prediction)} />}
            </div>
            <div className={styles.open} style={spanOf(openAtSequence, lockAtSequence - 1)} />
            <div className={styles.closed} style={spanOf(lockAtSequence, resolveAtSequence)} data-closed={id} />
          </Fragment>
        );
      })}
    </div>
  );
}
