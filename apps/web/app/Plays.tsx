import { FeedMention } from "./FeedLog";
import type { Play } from "./match";
import { playTextOf } from "./playText";
import TeamMark from "./TeamMark";
import { labelOf, teamOf } from "./teams";
import { text } from "./texts";
import styles from "./Plays.module.css";

const MAX_PLAYS = 12; // fewer on a wide screen: see the styles

/** What the first version said: the player if it is another one, otherwise the points. */
const beforeOf = ({ event, before }: Play) => before && text("plays.corrected", {
  before: before.playerId !== event.playerId ? labelOf(before.playerId ?? "") : text("plays.value", { points: before.points }),
});

type Props = { isLoading: boolean; isFeedOn: boolean; plays: Play[]; latest: number | undefined };

/** The last baskets, the latest first. `isLoading`: the moment of the match is not known yet. `latest`: the sequence of the one that has just come, if any. */
export default function Plays({ isLoading, isFeedOn, plays, latest }: Props) {
  return (
    <section aria-labelledby="plays-title" className={styles.plays}>
      <div className={styles.head}>
        <h2 id="plays-title" className={styles.title}>{text("plays.title")}</h2>
        {isFeedOn && !isLoading ? <FeedMention className={`${styles.note} ${styles.mention}`} /> : <p className={styles.note}>{text("plays.note")}</p>}
      </div>
      {isLoading || plays.length === 0 ? <p className={styles.empty}>{text(isLoading ? "loading.plays" : "plays.empty")}</p> : (
        <ol className={isFeedOn ? styles.traced : undefined}>
          {plays.slice(0, MAX_PLAYS).map((play) => ({ ...play, corrected: beforeOf(play) })).map(({ event, points, corrected }) => (
            <li key={event.sequence} className={`${styles.play} ${event.sequence === latest ? styles.latest : ""}`}>
              <span className={styles.time}>{text("plays.time", { period: event.period, clock: event.gameClock })}</span>
              <TeamMark team={teamOf(event.teamId)} isNamed />
              <span>{playTextOf(event.descriptionEn ?? "")}{corrected && <> <span className={styles.was}>{corrected}</span></>}</span>
              <span className={styles.points}>{text("plays.points", { points })}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
