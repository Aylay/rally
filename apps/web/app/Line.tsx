import { text } from "./texts";
import styles from "./Line.module.css";

const FULL_LEAD = 15; // the lead, in points, that fills half of the bar

/** The gap between the teams, whose words are in the score, and how many are playing. null: not known. */
export default function Line({ lead, playing }: { lead: number; playing: number | null }) {
  const width = Math.min(Math.abs(lead) / FULL_LEAD, 1) * 50;
  return (
    <section aria-label={text("a11y.line")} className={styles.line}>
      <div className={styles.gap} aria-hidden="true">
        <div className={`${styles.lead} ${lead >= 0 ? styles.fra : styles.aus}`}
             style={{ left: `${lead >= 0 ? 50 - width : 50}%`, width: `${width}%` }} />
      </div>
      <p>{playing === null ? text("line.now") : text("line.playing", { count: playing })}</p>
    </section>
  );
}
