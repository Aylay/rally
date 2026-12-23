import { PREDICTIONS, type MatchPrediction, type Phase, type PredictionId } from "@rally/engine";
import { outcomeOf } from "./outcome";
import { isRefusalText, wordsOf, type PickText } from "./pickText";
import TeamMark from "./TeamMark";
import { labelOf, teamOf } from "./teams";
import { partsOf, text, type TextId } from "./texts";
import type { RoomView } from "./useRallyRoom";
import styles from "./Prediction.module.css";

const QUESTIONS: Record<PredictionId, TextId> = {
  pred_q1_leader: "prediction.q1.question",
  pred_h1_topscorer: "prediction.h1.question",
  pred_bronze: "prediction.bronze.question",
};

type Props = {
  active: MatchPrediction | null; // null: no question yet
  phase: Phase;
  pick: string | null;
  pickText: PickText | null; // null: the phase has its own text
  winners: string[];
  secondsToLock: number;
  lockFraction: number; // what is left before picks close, from 1 to 0
  room: { view: RoomView; hasOthers: boolean };
  onPick: (predictionId: string, option: string) => void;
};

const timeOf = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

function statusOf({ phase, pick, pickText, winners, room }: Props): string[] {
  if (pickText) return partsOf(wordsOf(pickText, room));
  if (phase === "locked") return pick ? partsOf("pick.locked", { option: labelOf(pick) }) : partsOf("pick.lockedNone");
  if (phase !== "resolved") return [];
  const answer = winners.map(labelOf).join(", ");
  switch (outcomeOf(pick, winners)) {
    case "none": return partsOf("pick.none", { answer });
    case "correct": return partsOf("pick.hit", { answer });
    case "missed": return partsOf("pick.miss", { answer, pick: labelOf(pick ?? "") });
  }
}

/** On my choice: a check, or a cross once it is known to be wrong. */
function ChoiceMark({ isWrong }: { isWrong: boolean }) {
  return (
    <svg className={styles.choice} viewBox="0 0 24 24" aria-hidden="true" data-mark={isWrong ? "cross" : "check"}>
      <path d={isWrong ? "M5 5l14 14M19 5L5 19" : "M4 13l5 5L20 6"} />
    </svg>
  );
}

export default function Prediction(props: Props) {
  const { active, phase, pick, pickText, winners, secondsToLock, lockFraction, onPick } = props;
  const [first, rest] = statusOf(props);
  return (
    <section aria-label={text("a11y.panel")} className={`prediction ${styles.panel}`} data-empty={active ? undefined : ""}>
      <div className={styles.bar}>
        {phase === "open" && <div className={styles.left} style={{ width: `${lockFraction * 100}%` }} />}
      </div>
      {active && <>
        <div className={styles.top}>
          <span>{text("panel.position", { n: PREDICTIONS.findIndex((p) => p.id === active.id) + 1 })}</span>
          <span className={styles.state}>
            {phase === "open" ? text("panel.countdown", { time: timeOf(secondsToLock) })
              : text(phase === "locked" ? "panel.locked" : "panel.result")}
          </span>
        </div>
        <h2 className={styles.question}>{text(QUESTIONS[active.id])}</h2>
        <div className={styles.options}>
          {active.options.map((option) => {
            const isPick = option === pick, isWinner = winners.includes(option);
            return (
              <button key={option} type="button" aria-pressed={isPick} disabled={phase !== "open"} onClick={() => onPick(active.id, option)}
                      className={`${styles.option} ${isPick ? styles.mine : ""} ${isWinner ? styles.winner : ""}`}>
                <TeamMark team={teamOf(option)} />
                <span>{labelOf(option)}</span>
                {isPick && <ChoiceMark isWrong={phase === "resolved" && !isWinner} />}
              </button>
            );
          })}
        </div>
      </>}
      {/* Always rendered, so that a change is announced. */}
      <p role="status" className={`${styles.status} ${isRefusalText(pickText ?? undefined) ? styles.error : ""}`}>
        {rest === undefined ? first : <><b>{first}</b> {rest}</>}
      </p>
    </section>
  );
}
