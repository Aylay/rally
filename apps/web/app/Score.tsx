import { Fragment } from "react";
import TeamMark from "./TeamMark";
import { TEAMS, type TeamId } from "./teams";
import { text } from "./texts";
import styles from "./Score.module.css";

type Props = { score: Record<TeamId, number>; period: number; gameClock: string; isBreak: boolean };

export default function Score({ score, period, gameClock, isBreak }: Props) {
  const lead = score.team_fra - score.team_aus;
  return (
    <section aria-label={text("a11y.score")} className={styles.score}>
      {TEAMS.map((team, i) => (
        <Fragment key={team.id}>
          {i === 1 && (
            <div className={styles.clock}>
              <p>{isBreak ? text("score.final") : text("score.period", { period: period || 1 })}</p>
              <p className={styles.time}>{gameClock}</p>
            </div>
          )}
          <div className={styles.team}>
            <p className={styles.name}><TeamMark team={team.id} />{team.name}</p>
            <p className={styles.points}>{score[team.id]}</p>
          </div>
        </Fragment>
      ))}
      <p className={styles.lead}>
        {lead === 0 ? text("score.level")
          : text("score.lead", { team: TEAMS[lead > 0 ? 0 : 1].name, margin: Math.abs(lead) })}
      </p>
    </section>
  );
}
