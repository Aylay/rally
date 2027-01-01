import { shortNameOf } from "./clubs";
import { footballLineOf, type MatchClock } from "./footballLine";
import LeadShape from "./LeadShape";
import { text } from "./texts";
import type { Play } from "@rally/engine";
import styles from "./MatchLead.module.css";

const QUARTERS = [1, 2, 3, 4];
const USUAL_SCALE = 24; // points on each side: a larger scale is written

const startOf = (period: number) => `${(period - 1) * 25}%`;

type Props = { home: string; away: string; state: MatchClock; plays: Play[]; sentence: string };

/** The lead over time of a match that is over. `sentence`: what a screen reader says in place of the drawing. */
export default function MatchLead({ home, away, state, plays, sentence }: Props) {
  const line = footballLineOf(state, plays), last = line.segments[line.segments.length - 1].lead;
  return (
    <section aria-label={text("a11y.line")}>
      <p className="sr">{sentence}</p>
      <div className={styles.line} aria-hidden="true" data-line="">
        <div className={styles.zero} />
        {QUARTERS.slice(1).map((period) => <div key={period} className={styles.quarterMark} style={{ left: startOf(period) }} />)}
        <LeadShape line={line} />
        {QUARTERS.map((period) => (
          <span key={period} className={styles.quarter} style={{ left: period === 1 ? undefined : `calc(${startOf(period)} + 6px)` }}>{text("score.period", { period })}</span>
        ))}
        <span className={`${styles.ahead} ${styles.above}`}>{text("line.ahead", { team: shortNameOf(home) })}</span>
        <span className={`${styles.ahead} ${styles.below}`}>{text("line.ahead", { team: shortNameOf(away) })}</span>
        {/* On the side where the line does not end. */}
        {line.scale > USUAL_SCALE && (
          <span className={`${styles.scale} ${last >= 0 ? styles.bottom : styles.top}`} data-scale="">{text("line.scale", { points: line.scale })}</span>
        )}
      </div>
    </section>
  );
}
