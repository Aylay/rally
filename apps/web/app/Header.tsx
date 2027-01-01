import { FeedMention } from "./FeedLog";
import Notice from "./Notice";
import { HOME_PATH } from "./paths";
import { aroundOf, text, type TextId } from "./texts";
import styles from "./Header.module.css";

/** `name`: null for a visitor. `rank` and `points`: null when there is nothing to show yet. */
type Me = { name: string | null; rank: number | null; points: number | null };

function MyScore({ name, rank, points }: Me) {
  const [before, count, after] = aroundOf("header.points", "points", { points: points ?? 0 });
  return (
    <p className={styles.me}>
      <span className={styles.name}>{name ?? text("header.visitor")}</span>
      {rank !== null && <span className={styles.rank}>{text("header.rank", { rank })}</span>}
      {points !== null && <span className={styles.points}>{before}<b>{count}</b>{after}</span>}
    </p>
  );
}

type Props = {
  me: Me | null;         // null while the moment of the match is not known
  isFeedOn: boolean;     // this loop follows the simulated feed: the header always says so
  notice: TextId | null; // the message about the connection, if any
};

export default function Header({ me, isFeedOn, notice }: Props) {
  return (
    <header className={styles.header}>
      <h1 className={styles.title}><a className={styles.home} href={HOME_PATH} aria-label={text("site.home")}>{text("header.name")}</a></h1>
      <span className={styles.replay}>{text("header.replay")}</span>
      {isFeedOn && <FeedMention className={styles.feed} />}
      {!notice && <span className={styles.game}>{text("header.game")}</span>}
      <Notice id={notice} />
      {me && <MyScore {...me} />}
    </header>
  );
}
