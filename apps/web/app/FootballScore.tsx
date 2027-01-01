import { shortNameOf } from "./clubs";
import { wordOf } from "./footballWords";
import { pointsOf } from "./footballLine";
import type { LiveScore } from "./liveAnswers";
import { text, timeOf, type TextId } from "./texts";
import styles from "./FootballScore.module.css";

type Props = {
  home: string;
  away: string;
  score: LiveScore;
  isOver: boolean; // the match has ended, whatever the last clock says
  /** The match has not started: `time`, for the visitor, takes the place of the clock. Null: not known yet. `isLate`: it has passed. */
  start?: { time: string | null; isLate: boolean };
};

/** The long name on a wide screen, the short one below. Only the one on screen is read. */
function Name({ club }: { club: string }) {
  const short = shortNameOf(club);
  if (short === club) return <p className={styles.name}>{club}</p>;
  return <p className={styles.name}><span className={styles.long}>{club}</span><span className={styles.short}>{short}</span></p>;
}

/** A word in place of the clock, on two lines. */
function Word({ id }: { id: TextId }) {
  const word = text(id), cut = word.lastIndexOf(" ");
  return <p className={`${styles.clock} ${styles.word}`} data-over="">{word.slice(0, cut)} <span>{word.slice(cut + 1)}</span></p>;
}

function Clock({ score, isOver }: Pick<Props, "score" | "isOver">) {
  const word = isOver ? "clock.final" : wordOf(score), { quarter, clock } = score;
  if (word) return <Word id={word} />;
  return (
    <div className={styles.clock} data-over="">
      <p aria-hidden="true">{text("score.period", { period: quarter })}</p>
      <p aria-hidden="true" className={styles.time}>{timeOf(clock)}</p>
      <p className="sr">{text("a11y.clock", { clock: timeOf(clock), period: quarter })}</p>
    </div>
  );
}

const Start = ({ time }: { time: string | null }) => (
  <div className={`${styles.clock} ${styles.start}`} data-over="">
    <p>{text("before.startWord")}</p>{" "}
    <p>{time ?? "\u00a0"}</p>
  </div>
);

/** The score of a football match, as last received. Nothing moves in it. */
export default function FootballScore({ home, away, score, isOver, start }: Props) {
  const clubs = { home, away }, points = { home: pointsOf(score.totals.home), away: pointsOf(score.totals.away) };
  const lead = points.home - points.away;
  const size = Math.max(points.home, points.away) >= 100 ? styles.three : "";
  return (
    <section aria-label={text("a11y.score")} className={styles.score}>
      {(["home", "away"] as const).map((side) => {
        const { goal, behind } = score.totals[side];
        return (
          <div key={side} className={`${styles.team} ${styles[side]}`} data-side={side}>
            <Name club={clubs[side]} />
            <p className={styles.goals}>
              <span aria-hidden="true">{goal}.{behind}</span>
              <span className="sr">{text("a11y.goals", { goals: goal, behinds: behind })}</span>
            </p>
            <p className={`${styles.points} ${size}`}>{points[side]}</p>
          </div>
        );
      })}
      {start ? <Start time={start.time} /> : <Clock score={score} isOver={isOver} />}
      <p className={`${styles.lead} ${start?.isLate ? styles.waiting : ""}`} data-over="">
        {start?.isLate ? text("before.late") : lead === 0 ? text("score.level") : text("score.lead", { team: shortNameOf(lead > 0 ? home : away), margin: Math.abs(lead) })}
      </p>
    </section>
  );
}
