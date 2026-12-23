import { Fragment } from "react";
import { PREDICTIONS, lifecycle, type PredictionId } from "@rally/engine";
import { outcomeOf, winnersOf } from "./outcome";
import OutcomeMark from "./OutcomeMark";
import { text, type TextId } from "./texts";
import { spanOf, windowOf } from "./timeline";
import styles from "./Track.module.css";

const NAMES: Record<PredictionId, TextId> = {
  pred_q1_leader: "prediction.q1.short",
  pred_h1_topscorer: "prediction.h1.short",
  pred_bronze: "prediction.bronze.short",
};

type Props = {
  seq: number;
  choices: Record<string, string>; // mine, by prediction
  isWaiting: boolean;              // the server has not given my picks back yet
};

/** The windows of the predictions, under the line and on the same scale, and how mine went. */
export default function Track({ seq, choices, isWaiting }: Props) {
  return (
    <div className={styles.track} aria-hidden="true">
      {PREDICTIONS.map((prediction) => {
        const { id, openAtSequence, lockAtSequence, resolveAtSequence } = prediction;
        const phase = lifecycle(prediction, seq);
        const pick = choices[id] ?? null;
        return (
          <Fragment key={id}>
            <div className={`${styles.window} ${phase === "open" || phase === "locked" ? styles.current : ""}`}
                 style={windowOf(prediction)} data-window={id}>
              <span>{text(NAMES[id])}</span>
              {phase === "resolved" && <OutcomeMark outcome={!pick && isWaiting ? "unknown" : outcomeOf(pick, winnersOf(prediction))} />}
            </div>
            <div className={styles.open} style={spanOf(openAtSequence, lockAtSequence - 1)} />
            <div className={styles.closed} style={spanOf(lockAtSequence, resolveAtSequence)} data-closed={id} />
          </Fragment>
        );
      })}
    </div>
  );
}
