import type { LeadLine } from "./footballLine";
import styles from "./LeadShape.module.css";

/** The lead over time, drawn on the whole of its box. Above the middle, the first team leads. The outline is painted last. */
export default function LeadShape({ line: { scale, segments } }: { line: LeadLine }) {
  return (
    <svg className={styles.shape} viewBox={`0 ${-scale} 100 ${scale * 2}`} preserveAspectRatio="none">
      {segments.map(({ from, to, lead }) => lead !== 0 && to > from && (
        <rect key={from} className={lead > 0 ? styles.ahead : styles.behind} data-lead={lead}
              x={from * 100} width={(to - from) * 100} y={Math.min(-lead, 0)} height={Math.abs(lead)} />
      ))}
      <path d={`M0 0${segments.map(({ to, lead }) => `V${-lead}H${to * 100}`).join("")}`} />
    </svg>
  );
}
