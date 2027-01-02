import { nameOf } from "./footballWords";
import type { MatchAnswer, SeasonMatch } from "./liveAnswers";
import Notice from "./Notice";
import { FOOTBALL_PATH } from "./paths";
import { Chip, SportHeader } from "./SportParts";
import { dateOf } from "./stats";
import { aroundOf, text, type TextId } from "./texts";
import styles from "./MatchHeader.module.css";

/** `name`: null for a visitor. `points`: null while the server has not given my spot back. */
export type Me = { name: string | null; points: number | null };

/** The match, with its date once it is sure. */
function datedNameOf({ follow, localTime, ...clubs }: SeasonMatch) {
  const name = nameOf(clubs);
  return follow === "unconfirmed" || follow === "withdrawn" ? name : text("match.dated", { match: name, date: dateOf(localTime.slice(0, 10)) });
}

function MyPoints({ name, points }: Me) {
  const [before, count, after] = aroundOf("header.points", "points", { points: points ?? 0 });
  return (
    <p className={styles.me} data-me="">
      {name === null ? <span>{text("header.visitor")}</span> : <span className={styles.nickname}>{name}</span>}
      {name !== null && points !== null && <span className={styles.points}>{before}<b>{count}</b>{after}</span>}
    </p>
  );
}

/** `match`: null while it is not known. `me`: null when nobody can play. `notice`: the message about the connection, if any. */
export default function MatchHeader({ match, chip, me, notice }: { match: MatchAnswer["match"] | null; chip: TextId | null; me: Me | null; notice: TextId | null }) {
  return (
    <SportHeader className={styles.header}>
      {chip && <Chip id={chip} />}
      <a className={styles.all} href={FOOTBALL_PATH}>{text("header.matches")}</a>
      {match && <p className={styles.matchName}>{datedNameOf(match)}</p>}
      {me && <MyPoints {...me} />}
      {me && <Notice id={notice} isBelow />}
    </SportHeader>
  );
}
