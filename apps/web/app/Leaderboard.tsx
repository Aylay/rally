import type { ReactNode, Ref } from "react";
import type { Standing } from "@rally/engine";
import { PICKED, isMine, type RowMark } from "./board";
import ErrorMark from "./ErrorMark";
import { shortOf } from "./outcome";
import OutcomeMark from "./OutcomeMark";
import TeamMark from "./TeamMark";
import { labelOf, teamOf } from "./teams";
import { text, type TextId } from "./texts";
import styles from "./Leaderboard.module.css";

type Props = {
  isLoading: boolean; // the moment of the match is not known yet: no row
  rows: Standing[];
  me: string | null;
  titleRef: Ref<HTMLHeadingElement>;
  marksOf: (row: Standing) => RowMark[];
  pickOf: (row: Standing) => string | null; // a choice, PICKED, or null
  note: TextId; // unless the points are late
  isUpdating: boolean;
  isStale: boolean;
  isAlone: boolean;
  children: ReactNode; // the form to join
};

export default function Leaderboard({ isLoading, rows, me, titleRef, marksOf, pickOf, note, isUpdating, isStale, isAlone, children }: Props) {
  const isError = isStale && !isUpdating;
  const news = isUpdating ? text("board.updating") : isStale ? text("board.stale") : null;
  return (
    <section aria-labelledby="board-title" className={styles.board}>
      <div className={styles.head}>
        {/* Out of the keyboard order: it only takes the focus that the form loses once the player is in. */}
        <h2 id="board-title" ref={titleRef} tabIndex={-1} className={styles.title}>{text("board.title")}</h2>
        <p className={styles.note}>
          {!news && !isLoading && <span>{text(note)}</span>}
          {/* Always rendered, so that a change is announced. */}
          <span role="status" data-status="board" className={isError ? styles.stale : undefined}>
            {isError && <ErrorMark />}{news && <span>{news}</span>}
          </span>
        </p>
      </div>
      {children}
      {isLoading ? <p className={styles.sentence}>{text("loading.board")}</p> : <ol>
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
              <span className={styles.marks}>
                {marksOf(row).map(({ prediction, outcome, label, isProvisional }) => (
                  <OutcomeMark key={prediction.id} outcome={outcome} isProvisional={isProvisional}
                               label={label ? text(label, { short: shortOf(prediction) }) : undefined} />
                ))}
              </span>
              <span className={styles.pick}>
                {pick === PICKED ? text("board.picked")
                  : pick && <><TeamMark team={teamOf(pick)} />{text("board.choice", { option: labelOf(pick) })}</>}
              </span>
              <span className={styles.points}>{row.points}</span>
            </li>
          );
        })}
      </ol>}
      {isAlone && <p className={styles.sentence}>{text("board.alone")}</p>}
    </section>
  );
}
