import { text } from "./texts";
import styles from "./Header.module.css";

export default function Header({ points }: { points: number }) {
  return (
    <header className={styles.header}>
      <h1 className={styles.name}>{text("header.name")}</h1>
      <span className={styles.replay}>{text("header.replay")}</span>
      <span className={styles.game}>{text("header.game")}</span>
      <span className={styles.points}>{text("header.points", { points })}</span>
    </header>
  );
}
