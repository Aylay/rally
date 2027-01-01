import type { LeadLine } from "./footballLine";
import LeadShape from "./LeadShape";
import styles from "./Home.module.css";

/** The lead over time at the bottom of a card, without a word. Null: a flat line. Wide screens only. */
export default function Strip({ line }: { line: LeadLine | null }) {
  return <div className={styles.strip} aria-hidden="true" data-strip="">{line && <LeadShape line={line} />}</div>;
}
