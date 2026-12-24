import type { GameEvent } from "@rally/engine";
import { playTextOf } from "./playText";
import TeamMark from "./TeamMark";
import { teamOf } from "./teams";
import { text } from "./texts";
import styles from "./Plays.module.css";

export type Play = { event: GameEvent; points: number };

const MAX_PLAYS = 12; // fewer on a wide screen: see the styles

/** The last baskets, the latest first. `isLoading`: the moment of the match is not known yet. `seq`: the event of the moment. */
export default function Plays({ isLoading, plays, seq }: { isLoading: boolean; plays: Play[]; seq: number }) {
  return (
    <section aria-labelledby="plays-title" className={styles.plays}>
      <div className={styles.head}>
        <h2 id="plays-title" className={styles.title}>{text("plays.title")}</h2>
        <p className={styles.note}>{text("plays.note")}</p>
      </div>
      {isLoading || plays.length === 0 ? <p className={styles.empty}>{text(isLoading ? "loading.plays" : "plays.empty")}</p> : (
        <ol>
          {plays.slice(0, MAX_PLAYS).map(({ event, points }) => (
            <li key={event.sequence} className={`${styles.play} ${event.sequence === seq ? styles.latest : ""}`}>
              <span className={styles.time}>{text("plays.time", { period: event.period, clock: event.gameClock })}</span>
              <TeamMark team={teamOf(event.teamId)} isNamed />
              <span>{playTextOf(event.descriptionEn ?? "")}</span>
              <span className={styles.points}>{text("plays.points", { points })}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
