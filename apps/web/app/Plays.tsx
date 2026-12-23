import type { GameEvent } from "@rally/engine";
import TeamMark from "./TeamMark";
import { teamOf } from "./teams";
import { text } from "./texts";
import styles from "./Plays.module.css";

type Play = { event: GameEvent; points: number };

/** The baskets already scored, the latest first. `seq`: the event of the moment. */
export default function Plays({ plays, seq }: { plays: Play[]; seq: number }) {
  return (
    <section aria-labelledby="plays-title" className={styles.plays}>
      <div className={styles.head}>
        <h2 id="plays-title" className={styles.title}>{text("plays.title")}</h2>
        <p className={styles.note}>{text("plays.note")}</p>
      </div>
      {plays.length === 0 ? <p className={styles.empty}>{text("plays.empty")}</p> : (
        <ol>
          {plays.map(({ event, points }) => (
            <li key={event.sequence} className={`${styles.play} ${event.sequence === seq ? styles.latest : ""}`}>
              <span className={styles.time}>{text("plays.time", { period: event.period, clock: event.gameClock })}</span>
              <TeamMark team={teamOf(event.teamId)} />
              <span>{event.descriptionEn ?? event.descriptionFr ?? ""}</span>
              <span className={styles.points}>{text("plays.points", { points })}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
