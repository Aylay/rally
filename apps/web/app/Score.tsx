import { useState } from "react";
import type { Play } from "./match";
import { TEAMS, labelOf, type TeamId } from "./teams";
import { aroundOf, text, timeOf } from "./texts";
import styles from "./Score.module.css";

type Props = {
  score: Record<TeamId, number>;
  period: number;
  gameClock: string;
  isBreak: boolean;
  halfTimeLeft: number;       // in seconds, 0 outside the half-time
  lastPlay: Play | undefined; // the last basket of the match
  scoring: string | undefined; // the team of the basket that has just come, if any
  isCorrected: boolean;       // a correction has just changed it
};

/**
 * The points of a team. They rise in place when a basket of this team has just come, even late, not when the
 * page opens, nor when it catches up with the match, nor with a correction. A new loop mounts them again: see the key of Score.
 */
function Points({ points, isScoring }: { points: number; isScoring: boolean }) {
  const [shown, setShown] = useState({ points, isRising: false });
  if (shown.points !== points) setShown({ points, isRising: isScoring && points > shown.points });
  return (
    <p className={styles.points}>
      <span key={points} className={shown.isRising ? styles.rising : undefined}>{points}</span>
    </p>
  );
}

function LastPlay({ play: { event, points } }: { play: Play }) {
  const [before, player, after] = aroundOf("score.lastPlay", "player", { points, player: labelOf(event.playerId ?? "") });
  return <p className={styles.last}><b>{before}</b>{player}{after}</p>;
}

/** The two teams alone, while the moment of the match is not known. */
export const LoadingScore = () => (
  <section aria-label={text("a11y.score")} className={styles.score}>
    {TEAMS.map((team) => (
      <div key={team.id} className={`${styles.team} ${styles[team.id]}`}><p className={styles.name}>{team.name}</p></div>
    ))}
  </section>
);

export default function Score({ score, period, gameClock, isBreak, halfTimeLeft, lastPlay, scoring, isCorrected }: Props) {
  const lead = score.team_fra - score.team_aus;
  return (
    <section aria-label={text("a11y.score")} className={styles.score}>
      {TEAMS.map((team) => {
        const last = lastPlay?.event.teamId === team.id ? lastPlay : null;
        return (
          <div key={team.id} className={`${styles.team} ${styles[team.id]}`}>
            <p className={styles.name}>{team.name}</p>
            <Points points={score[team.id]} isScoring={scoring === team.id} />
            {last && <LastPlay play={last} />}
          </div>
        );
      })}
      <div className={styles.clock}>
        <p>{isBreak ? text("score.final") : halfTimeLeft > 0 ? text("score.halfTime") : text("score.period", { period })}</p>
        <p className={styles.time}>{halfTimeLeft > 0 ? timeOf(halfTimeLeft) : gameClock}</p>
      </div>
      <p className={styles.lead}>
        {isCorrected ? text("score.corrected") : lead === 0 ? text("score.level")
          : text("score.lead", { team: TEAMS[lead > 0 ? 0 : 1].name, margin: Math.abs(lead) })}
      </p>
    </section>
  );
}
