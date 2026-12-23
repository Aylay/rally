import { aroundOf, text } from "./texts";
import styles from "./Header.module.css";

/** `name`: null for a visitor. `rank` and `points`: null when there is nothing to show yet. */
type Props = { name: string | null; rank: number | null; points: number | null };

export default function Header({ name, rank, points }: Props) {
  const [before, count, after] = aroundOf("header.points", "points", { points: points ?? 0 });
  return (
    <header className={styles.header}>
      <h1 className={styles.title}>{text("header.name")}</h1>
      <span className={styles.replay}>{text("header.replay")}</span>
      <span className={styles.game}>{text("header.game")}</span>
      <p className={styles.me}>
        <span className={styles.name}>{name ?? text("header.visitor")}</span>
        {rank !== null && <span className={styles.rank}>{text("header.rank", { rank })}</span>}
        {points !== null && <span className={styles.points}>{before}<b>{count}</b>{after}</span>}
      </p>
    </header>
  );
}
