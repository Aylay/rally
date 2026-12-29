// The first part of the half-time: the result of the prediction that has just resolved, and how its answers compare.
import { deriveState, tallyOf, type MatchPrediction } from "@rally/engine";
import { isProvisional, type Match } from "./match";
import { answerOf, shortOf } from "./outcome";
import PickMark from "./PickMark";
import TeamMark from "./TeamMark";
import { labelOf, teamOf } from "./teams";
import { ordinalOf, text, timeOf } from "./texts";
import type { FinalRank } from "./Recap";
import panelStyles from "./Prediction.module.css";
import styles from "./HalfTime.module.css";

/** `share`: what is left before the next prediction, from 1 to 0. `rank`: null until the result counts. */
export type HalfTimeLeft = { seconds: number; share: number; rank: FinalRank | null };

/** How my pick went, then my rank. Empty while the page does not know my pick. */
export function halfTimeStatusOf(pick: string | null, winners: string[], rank: FinalRank | null, arePicksUnknown: boolean): string[] {
  if (!pick) return arePicksUnknown ? [] : [text("half.none")];
  const result = winners.includes(pick) ? text("half.hit") : text("half.miss", { pick: labelOf(pick) });
  return rank ? [result, text(rank.isShared ? "half.rankEqual" : "half.rank", { ordinal: ordinalOf(rank.rank) })] : [result];
}

/**
 * What a correction that changes the answer does to my points. Null: there is none. Empty while the page does not know
 * my pick. `replaced`: the right answers before it.
 */
export function correctionOf(pick: string | null, winners: string[], replaced: string[] | null, arePicksUnknown: boolean): string[] | null {
  if (!replaced) return null;
  if (!pick && arePicksUnknown) return [];
  const isRight = pick !== null && winners.includes(pick), wasRight = pick !== null && replaced.includes(pick);
  return [
    text("half.correction", { right: answerOf(winners), wrong: answerOf(replaced) }),
    text(!pick ? "half.none" : isRight === wasRight ? "half.same" : isRight ? "half.gain" : "half.lose"),
  ];
}

type Props = { match: Match; prediction: MatchPrediction; winners: string[]; pick: string | null; seconds: number; isFeedOn: boolean };

export default function HalfTime({ match, prediction, winners, pick, seconds, isFeedOn }: Props) {
  const { options, resolveAtSequence, resolveOn } = prediction;
  const tally = tallyOf(deriveState(match.events, resolveAtSequence), resolveOn);
  const isStillProvisional = isProvisional(match, prediction);
  const most = Math.max(...options.map((id) => tally[id] ?? 0));
  return <>
    <div className={panelStyles.top} data-panel-top="">
      <span>{text("half.countdown")}</span>
      <span className={`${panelStyles.state} ${styles.state}`}>{timeOf(seconds)}</span>
    </div>
    <h2 className={`${panelStyles.title} ${styles.title}`}>
      {text("recap.line", { short: shortOf(prediction), answer: answerOf(winners) })}
      {isFeedOn && <>{" "}<span className={`${styles.stage} ${isStillProvisional ? styles.provisional : ""}`}>
        {text(isStillProvisional ? "result.provisional" : "result.official")}
      </span></>}
    </h2>
    {/* In the order of the answers, never sorted. */}
    <ul className={styles.race}>
      {options.map((id) => {
        const points = tally[id] ?? 0, isBest = winners.includes(id), team = teamOf(id);
        return (
          <li key={id} className={isBest ? styles.best : undefined}>
            {id === pick ? <PickMark mark={isBest ? "check" : "cross"} className={styles.mark} /> : <TeamMark team={team} />}
            <span>{labelOf(id)}</span>
            <span className={styles.lane} aria-hidden="true">
              <span className={`${styles.length} ${isBest && team ? styles[team] : ""}`} style={{ width: `${(points / most) * 100}%` }} />
            </span>
            <span className={styles.points}>
              <span aria-hidden="true">{points}</span>
              <span className="sr">{text("header.points", { points })}</span>
            </span>
          </li>
        );
      })}
    </ul>
  </>;
}
