import type { Outcome } from "./outcome";
import styles from "./OutcomeMark.module.css";

/** How a pick went. `label`: for a screen reader, when no text next to the mark says it. */
export default function OutcomeMark({ outcome, label }: { outcome: Outcome; label?: string }) {
  return (
    <svg className={styles.mark} viewBox="0 0 18 18" data-mark={outcome}
         {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}>
      {outcome === "correct" && <>
        <rect className={styles.full} width="18" height="18" rx="2" />
        <path className={styles.check} d="M4 9.5l3.4 3.4L14 5.6" />
      </>}
      {outcome === "missed" && <>
        <rect className={styles.frame} x="1" y="1" width="16" height="16" rx="2" />
        <path className={styles.stroke} d="M5.5 5.5l7 7m0-7l-7 7" />
      </>}
      {outcome === "none" && <path className={styles.stroke} d="M5 9h8" />}
      {outcome === "unknown" && <circle className={styles.dot} cx="9" cy="9" r="2.2" />}
    </svg>
  );
}
