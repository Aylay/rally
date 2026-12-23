import type { ReactNode } from "react";
import type { Standing } from "@rally/engine";
import { PICKED, isMine } from "./board";
import TeamMark from "./TeamMark";
import { labelOf, teamOf } from "./teams";
import { text } from "./texts";
import styles from "./Leaderboard.module.css";

type Props = {
  rows: Standing[];
  me: string | null;
  pickOf: (row: Standing) => string | null; // a choice, PICKED, or null
  isUpdating: boolean;
  isStale: boolean;
  children: ReactNode; // the form to join
};

export default function Leaderboard({ rows, me, pickOf, isUpdating, isStale, children }: Props) {
  const news = isUpdating ? text("board.updating") : isStale ? text("board.stale") : null;
  return (
    <section aria-labelledby="board-title" className={styles.board}>
      <div className={styles.head}>
        <h2 id="board-title" className={styles.title}>{text("board.title")}</h2>
        <p className={styles.note}>
          {!news && <span>{text("board.note")}</span>}
          {/* Always rendered, so that a change is announced. */}
          <span role="status" data-status="board" className={isStale && !isUpdating ? styles.stale : undefined}>{news}</span>
        </p>
      </div>
      {children}
      <ol>
        {rows.map((row) => {
          const isMe = isMine(row, me), isVisitor = isMe && me === null;
          const tag = row.isBot ? text("board.cpu") : isMe && !isVisitor ? text("board.you") : null;
          const pick = pickOf(row);
          return (
            <li key={row.id} className={`${styles.row} ${isMe ? styles.me : ""}`}>
              <span className={styles.rank}>{row.rank}</span>
              <span className={styles.name}>
                <span>{isVisitor ? text("board.you") : row.name}</span>
                {tag && <span className={styles.tag}>{tag}</span>}
              </span>
              <span className={styles.pick}>
                {pick === PICKED ? text("board.picked")
                  : pick && <><TeamMark team={teamOf(pick)} />{text("board.choice", { option: labelOf(pick) })}</>}
              </span>
              <span className={styles.points}>{row.points}</span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
