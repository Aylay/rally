import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { PREDICTIONS, lifecycle } from "@rally/engine";
import type { Match } from "./match";
import { TEAMS } from "./teams";
import { text } from "./texts";
import { QUARTERS, endOf, leadOf, shareOf, spanOf, startOf } from "./timeline";
import Track from "./Track";
import styles from "./Line.module.css";

const FULL_LEAD = 16; // the lead, in points, that fills one side. The scale never changes: a larger one stops there
const NOW_WIDTH = 3;  // px, as in the stylesheet
const ROOM = 6;       // px, the least that keeps two labels apart

type Props = {
  match: Match;
  seq: number; // of the clock: the windows follow it. The lead follows the match, which may be one event late
  isBreak: boolean;
  playing: number | null; // null: not known
  choices: Record<string, string>;
  arePicksUnknown: boolean;
};

/** The lead as it is drawn. */
const drawn = (lead: number) => Math.max(-FULL_LEAD, Math.min(FULL_LEAD, lead));

/** The drawing in one sentence, for a screen reader. */
function sentenceOf({ match: { state, isComplete }, isBreak }: Props): string {
  if (isBreak && isComplete) return text("a11y.line.final");
  const lead = leadOf(state), { period, gameClock: clock } = state;
  if (lead === 0) return text("a11y.line.level", { period, clock });
  const values = { team: TEAMS[lead > 0 ? 0 : 1].name, margin: Math.abs(lead), period };
  return clock === "00:00" ? text("a11y.line.periodEnd", values) : text("a11y.line.lead", { ...values, clock });
}

type Sizes = { width: number; label: number; quarters: { left: number; right: number }[] };

/** What the texts take on screen, in px. null: not displayed yet. */
function useSizes() {
  const zoneRef = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<Sizes | null>(null);
  useLayoutEffect(() => {
    const zone = zoneRef.current!;
    const label = zone.querySelector("[data-now] > span")!, quarters = [...zone.querySelectorAll("[data-quarter] > span")];
    const observer = new ResizeObserver(() => {
      const { left: origin, width } = zone.getBoundingClientRect();
      const next = {
        width, label: label.getBoundingClientRect().width,
        quarters: quarters.map((e) => { const { left, right } = e.getBoundingClientRect(); return { left: left - origin, right: right - origin }; }),
      };
      flushSync(() => setSizes(next)); // before the frame is painted: no text is ever seen over another
    });
    for (const element of [zone, label, ...quarters]) observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { zoneRef, sizes };
}

/** What does not depend on the moment, painted before the lead. */
const Quarters = ({ isCovered }: { isCovered?: (index: number) => boolean }) => QUARTERS.map(({ period, first }, i) => (
  <div key={period} className={styles.quarter} style={{ left: startOf(first) }} data-quarter={period}>
    <span className={isCovered?.(i) ? styles.covered : undefined}>{text("score.period", { period })}</span>
  </div>
));

/** The same, painted after it. */
const Zero = () => <>
  <div className={styles.zero} />
  <span className={`${styles.side} ${styles.above}`}>{text("line.above")}</span>
  <span className={`${styles.side} ${styles.below}`}>{text("line.below")}</span>
</>;

/** The scale and the windows alone, while the moment of the match is not known. */
export const LoadingLine = () => (
  <section aria-label={text("a11y.line")}>
    <p className="sr">{text("a11y.line.loading")}</p>
    <div aria-hidden="true" className={`${styles.line} ${styles.early}`}><Quarters /><Zero /></div>
    <Track match={null} seq={0} choices={{}} arePicksUnknown={false} />
  </section>
);

/**
 * The lead over time, event by event, up to the current moment. Below, the windows of the predictions.
 * Something moves only when the match goes one event further, not when the page opens nor when it catches
 * up. A basket that comes late, or a correction, changes the columns at once. A new loop, or the shared clock taking over, mounts it again: see its key.
 */
export default function Line(props: Props) {
  const { match, seq, playing, choices, arePicksUnknown } = props;
  const { sequence: now, leads } = match, lead = leads[leads.length - 1].lead;
  const [shown, setShown] = useState({ now, lead, isStep: false });
  if (shown.now !== now || shown.lead !== lead) setShown({ now, lead, isStep: now === shown.now + 1 });
  const { zoneRef, sizes } = useSizes();

  const current = QUARTERS.findLast(({ first }) => first <= now) ?? QUARTERS[0];
  const isEarly = current === QUARTERS[0]; // the texts are on the side that is still empty
  const open = PREDICTIONS.find((p) => lifecycle(p, seq) === "open");

  /** The label of the current moment would touch the one of this quarter. */
  function isCovered(index: number) {
    if (!sizes) return QUARTERS[index] === current;
    const { width, label, quarters } = sizes;
    const left = Math.min(Math.max(width * shareOf(now) - NOW_WIDTH / 2, 0), width - NOW_WIDTH);
    const start = isEarly ? left : left + NOW_WIDTH - label;
    return quarters[index].left < start + label + ROOM && start - ROOM < quarters[index].right;
  }

  return (
    <section aria-label={text("a11y.line")}>
      <p className="sr">{sentenceOf(props)}</p>
      <div ref={zoneRef} aria-hidden="true"
           className={`${styles.line} ${isEarly ? styles.early : ""} ${shown.isStep ? styles.step : ""}`}>
        <Quarters isCovered={isCovered} />
        {leads.map(({ sequence, lead }) => lead !== 0 && (
          <div key={sequence} data-lead={lead} data-sequence={sequence}
               className={`${styles.column} ${lead > 0 ? styles.fra : styles.aus} ${sequence === now ? styles.latest : ""}`}
               style={{ ...spanOf(sequence, sequence), height: `${(Math.abs(drawn(lead)) / FULL_LEAD) * 50}%` }} />
        ))}
        <Zero />
        <svg className={styles.outline} viewBox={`0 ${-FULL_LEAD} 100 ${FULL_LEAD * 2}`} preserveAspectRatio="none">
          <path d={`M0 0${leads.map(({ sequence, lead }) => `V${-drawn(lead)}H${shareOf(sequence) * 100}`).join("")}`} />
        </svg>
        {open && (
          <div className={styles.lock} style={{ left: startOf(open.lockAtSequence) }} data-lock="">
            <span>
              <svg viewBox="0 0 14 16"><rect x="1.5" y="7" width="11" height="7.5" /><path d="M4 7V4.6a3 3 0 016 0V7" /></svg>
              <span>{text("line.lock")}</span>
            </span>
          </div>
        )}
        <div className={styles.now} style={{ left: `clamp(0px, ${endOf(now)} - ${NOW_WIDTH / 2}px, 100% - ${NOW_WIDTH}px)` }} data-now={now}>
          <span>{playing === null ? text("line.now") : text("line.playing", { count: playing })}</span>
        </div>
      </div>
      <Track match={match} seq={seq} choices={choices} arePicksUnknown={arePicksUnknown} />
    </section>
  );
}
