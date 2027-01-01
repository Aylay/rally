import type { LeadLine } from "./footballLine";
import styles from "./Home.module.css";

/** The lead over time at the bottom of a card, without a word. Null: a flat line. Wide screens only. */
export default function Strip({ line }: { line: LeadLine | null }) {
  return (
    <div className={styles.strip} aria-hidden="true" data-strip="">
      {line && (
        <svg viewBox={`0 ${-line.scale} 100 ${line.scale * 2}`} preserveAspectRatio="none">
          {line.segments.map(({ from, to, lead }) => lead !== 0 && to > from && (
            <rect key={from} className={lead > 0 ? styles.ahead : styles.behind} data-lead={lead}
                  x={from * 100} width={(to - from) * 100} y={Math.min(-lead, 0)} height={Math.abs(lead)} />
          ))}
          <path d={`M0 0${line.segments.map(({ to, lead }) => `V${-lead}H${to * 100}`).join("")}`} />
        </svg>
      )}
    </div>
  );
}
