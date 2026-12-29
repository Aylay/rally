import { useEffect, useRef } from "react";
import { PREDICTIONS, START_OF_Q3, type Activation, type MatchPrediction, type Phase, type PredictionId } from "@rally/engine";
import { answerOf, outcomeOf, shortOf } from "./outcome";
import ErrorMark from "./ErrorMark";
import HalfTime, { correctionOf, halfTimeStatusOf, type HalfTimeLeft } from "./HalfTime";
import { isProvisional, winnersOf, type Match } from "./match";
import OutcomeMark from "./OutcomeMark";
import PickMark from "./PickMark";
import { choiceStateOf, isErrorText, pickTextOf, wordsOf, type ChoiceState, type PickEntry, type PickText, type PlayMode } from "./pickText";
import Recap, { recapTitleOf, type FinalRank } from "./Recap";
import { SponsorBand, SponsorHalfTime } from "./Sponsor";
import TeamMark from "./TeamMark";
import { labelOf, teamOf } from "./teams";
import { partsOf, text, timeOf, type TextId } from "./texts";
import type { RoomView } from "./useRallyRoom";
import styles from "./Prediction.module.css";

const QUESTIONS: Record<PredictionId, TextId> = {
  pred_q1_leader: "prediction.q1.question",
  pred_h1_topscorer: "prediction.h1.question",
  pred_bronze: "prediction.bronze.question",
};

const SHOWN_RATIO = .5;
const LAST_RESULT_SEQUENCES = 5; // how long the last result is recalled, from the opening of the next prediction

type Props = {
  isLoading: boolean; // the moment of the match is not known yet
  isFeedOn: boolean;  // this loop follows the messages of the feed
  match: Match;
  seq: number;
  active: MatchPrediction | null; // null: no question yet
  phase: Phase; // locked while the result is missing
  choices: Record<string, string>; // mine, by prediction
  arePicksUnknown: boolean;        // the server has not given them back yet: `choices` may lack some
  entry: PickEntry;                // my pick on `active`
  mode: PlayMode;
  secondsToLock: number;
  lockFraction: number; // what is left before picks close, from 1 to 0
  breakLeft: { seconds: number; share: number } | null; // null: the match is on
  finalRank: FinalRank | null; // null: not known yet
  hasHalfTime: boolean; // in this loop
  halfTime: HalfTimeLeft | null; // null: outside its first part, which shows the result
  activation: Activation | null; // what the sponsor shows now
  presentedId: PredictionId | null; // the prediction it presents, for the break
  room: { view: RoomView; hasOthers: boolean };
  onPick: (predictionId: string, option: string) => void;
  onShown: (isShown: boolean) => void; // at least half of the panel is on screen, in a visible tab
};

/** What the panel says about my pick on `active`. Empty while the page does not know it. */
function statusOf(pick: string | null, pickText: PickText | null, { match, active, phase, arePicksUnknown, room, halfTime }: Props): string[] {
  const winners = active && winnersOf(match, active);
  if (halfTime && winners) return halfTimeStatusOf(pick, winners, halfTime.rank, arePicksUnknown);
  if (pickText) return partsOf(wordsOf(pickText, room));
  if (!active || (phase !== "locked" && phase !== "resolved") || (!pick && arePicksUnknown)) return [];
  if (phase === "locked" || !winners) return pick ? partsOf("pick.locked", { option: labelOf(pick) }) : partsOf("pick.lockedNone");
  const answer = answerOf(winners);
  if (!pick) return partsOf("pick.none", { answer });
  return winners.includes(pick) ? partsOf("pick.hit", { answer }) : partsOf("pick.miss", { answer, pick: labelOf(pick) });
}

/** The result of the prediction before `active`, at the start of this one. The half-time has already shown it. */
function LastResult({ match, seq, active, phase, choices, arePicksUnknown, hasHalfTime }: Props) {
  const last = active && PREDICTIONS[PREDICTIONS.indexOf(active) - 1];
  if (!last || phase !== "open" || seq >= active.openAtSequence + LAST_RESULT_SEQUENCES) return null;
  if (hasHalfTime && active.openAtSequence === START_OF_Q3) return null;
  const pick = choices[last.id] ?? null, winners = winnersOf(match, last), outcome = outcomeOf(pick, winners, arePicksUnknown);
  if (!winners || outcome === "unknown") return null;
  const values = { short: shortOf(last), answer: answerOf(winners) };
  return (
    <p className={styles.last} data-last-result="">
      <OutcomeMark outcome={outcome} isProvisional={isProvisional(match, last)} />
      <span>{outcome === "missed" ? text("last.miss", { ...values, pick: labelOf(pick ?? "") })
        : text(outcome === "correct" ? "last.hit" : "last.none", values)}</span>
    </p>
  );
}

type OptionProps = {
  id: string;
  phase: Phase;
  pick: string | null;
  choiceState: ChoiceState;
  winners: string[]; // none before the result
  onClick: () => void;
};

/** An answer, full in the colour of its team or empty. On mine, a check or a cross takes the place of the team mark. */
function Option({ id, phase, pick, choiceState, winners, onClick }: OptionProps) {
  const isMine = id === pick, isResolved = phase === "resolved", team = teamOf(id);
  const isFull = isResolved ? winners.includes(id) : isMine || (phase === "open" && !pick);
  const mark = !isMine ? null : isResolved ? (isFull ? "check" : "cross") : choiceState === "settled" ? "check" : null;
  const isDashed = isMine && !isResolved && choiceState === "unsaved";
  return (
    <button type="button" aria-pressed={isMine} disabled={phase !== "open"} onClick={onClick}
            className={[styles.option, isFull && team && styles[team], isMine && styles.mine, isDashed && styles.dashed].filter(Boolean).join(" ")}>
      {mark ? <PickMark mark={mark} className={styles.mark} /> : <TeamMark team={team} isPlain={isFull} />}
      <span>{labelOf(id)}</span>
    </button>
  );
}

function Question(props: Props & { active: MatchPrediction; pick: string | null; pickText: PickText | null }) {
  const { match, active, phase, pick, pickText, entry, secondsToLock, onPick } = props;
  const winners = (phase === "resolved" && winnersOf(match, active)) || [];
  return <>
    <div className={styles.top} data-panel-top="">
      <span>{text("panel.position", { n: PREDICTIONS.indexOf(active) + 1 })}</span>
      <span className={styles.state}>
        {phase === "open" ? <>
          <span className="sr">{text("a11y.countdown")} </span>
          <span>{text("panel.countdown", { time: timeOf(secondsToLock) })}</span>
        </> : text(phase === "locked" ? "panel.locked" : isProvisional(match, active) ? "result.provisional" : "panel.result")}
      </span>
    </div>
    <h2 className={styles.title}>{text(QUESTIONS[active.id])}</h2>
    <div className={`${styles.options} ${active.options.length > 2 ? styles.three : ""}`}>
      {active.options.map((option) => (
        <Option key={option} id={option} phase={phase} pick={pick} choiceState={choiceStateOf(entry, pickText)}
                winners={winners} onClick={() => onPick(active.id, option)} />
      ))}
    </div>
  </>;
}

const Loading = () => <>
  <p className={styles.top} data-panel-top="">{text("header.replay")}</p>
  <h2 className={styles.title}>{text("loading.title")}</h2>
  <p className={styles.note}>{text("loading.note")}</p>
</>;

/** Before the first prediction. */
const Start = () => <>
  <p className={styles.top} data-panel-top="">{text("panel.position", { n: 1 })}</p>
  <h2 className={styles.title}>{text("restart.title")}</h2>
  <p className={styles.note}>{text("restart.note")}</p>
</>;

/** Tells when at least half of the zone is on screen, in a visible tab. */
function useShown(onShown: (isShown: boolean) => void) {
  const zoneRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let isOnScreen = false;
    const tell = () => onShown(isOnScreen && !document.hidden);
    const observer = new IntersectionObserver((entries) => {
      isOnScreen = entries[entries.length - 1].intersectionRatio >= SHOWN_RATIO;
      tell();
    }, { threshold: SHOWN_RATIO });
    if (zoneRef.current) observer.observe(zoneRef.current);
    document.addEventListener("visibilitychange", tell);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", tell);
      onShown(false);
    };
  }, [onShown]);
  return zoneRef;
}

export default function Prediction(props: Props) {
  const { isLoading, isFeedOn, match, active, phase, choices, arePicksUnknown, entry, mode, lockFraction, breakLeft, finalRank, halfTime, activation, presentedId, onShown } = props;
  const contentRef = useShown(onShown);
  const pick = active ? choices[active.id] ?? null : null;
  const winners = active && winnersOf(match, active);
  const pickText = active && !breakLeft ? pickTextOf(entry, phase, mode) : null;
  const isError = isErrorText(pickText);
  // At half time, a correction takes the place of the result and of my rank.
  const correction = halfTime && active && winners ? correctionOf(pick, winners, match.replaced.get(active.id) ?? null, arePicksUnknown) : null;
  const [first, rest] = breakLeft ? [] : correction ?? statusOf(pick, pickText, props);
  const countdown = breakLeft ?? halfTime; // in seconds. The one of a prediction follows the match
  const share = countdown ? countdown.share : phase === "open" ? lockFraction : null;
  return (
    <section aria-label={text("a11y.panel")} className={`prediction ${styles.panel}`}>
      <div className={styles.bar}>
        {/* The key: the bar of another countdown starts full, it does not fill up. */}
        {share !== null && <div key={breakLeft ? "break" : halfTime ? "half" : active?.id} style={{ width: `${share * 100}%` }}
                                className={`${styles.left} ${countdown ? styles.seconds : ""}`} data-bar="" />}
      </div>
      {/* The content, not the panel: next to a long leaderboard, the panel is a column that is mostly empty. */}
      <div ref={contentRef} className={styles.content}>
        {activation && !breakLeft && (halfTime ? <SponsorHalfTime activation={activation} /> : <SponsorBand activation={activation} />)}
        {breakLeft ? <>
          <div className={styles.top} data-panel-top="">
            <span>{text("recap.countdown")}</span>
            <span className={styles.state}>{timeOf(breakLeft.seconds)}</span>
          </div>
          <h2 className={styles.title}>{recapTitleOf(finalRank, Object.keys(choices).length > 0, (active && match.results.get(active.id)) ?? null)}</h2>
          <Recap match={match} choices={choices} arePicksUnknown={arePicksUnknown} presentedId={presentedId} />
        </> : halfTime && active && winners ? <HalfTime match={match} prediction={active} winners={winners} pick={pick}
                                                       seconds={halfTime.seconds} isFeedOn={isFeedOn} /> : active ? <>
          <LastResult {...props} />
          <Question key={active.id} {...props} active={active} pick={pick} pickText={pickText} />
        </> : isLoading ? <Loading /> : <Start />}
        {/* Always rendered, so that a change is announced. */}
        <p role="status" className={`${styles.status} ${active && !breakLeft ? "" : styles.unused} ${halfTime ? styles.held : ""} ${halfTime && isFeedOn ? styles.two : ""} ${isError ? styles.error : ""}`}>
          {isError && <ErrorMark />}
          <span className={correction ? styles.corrected : undefined}>
            {rest === undefined ? (halfTime && first ? <b>{first}</b> : first) : correction ? <>{first} <b>{rest}</b></> : <><b>{first}</b> {rest}</>}
          </span>
        </p>
      </div>
    </section>
  );
}
