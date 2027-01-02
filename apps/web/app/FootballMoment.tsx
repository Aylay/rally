// The top of a page about one football match, until it is over: the page of football and the one of the match have it.
import { useSyncExternalStore, type ReactNode } from "react";
import type { MatchStatus, SeasonMatch, Status } from "./liveAnswers";
import { text, type TextId } from "./texts";
import { groundTimeOf, visitorTimeOf } from "./times";
import styles from "./FootballMoment.module.css";

const MINUTE_MS = 60_000;

const watchNothing = () => () => {};
/** False in the HTML of the server, and until the page runs: the time zone of the visitor is not known yet. */
export const useIsInBrowser = () => useSyncExternalStore(watchNothing, () => true, () => false);

type WhenProps = { match: SeasonMatch; status: Status | MatchStatus; serverNow: number };

/** When a match starts, for the visitor then at the ground. A time that is not confirmed is never given. */
export function When({ match, status, serverNow }: WhenProps) {
  const isInBrowser = useIsInBrowser();
  if (match.follow === "unconfirmed" || match.follow === "withdrawn") return <b>{text("time.tbc")}</b>;
  const minutes = Math.ceil((match.startAt - serverNow) / MINUTE_MS), isOpen = status === "open";
  if (status === "hold" || (isOpen && minutes <= 0)) return <b className={styles.late}>{text("before.late")}</b>;
  const { day, time } = visitorTimeOf(match.startAt);
  return <>
    {isOpen && <span>{text("home.starts", { minutes })}</span>}
    {isInBrowser && <b>{day}, {time}</b>}
    {isInBrowser && <span>{groundTimeOf(match)}</span>}
  </>;
}

/** The two teams of a match that has not started. `isOpen`: one more line in the middle. `children`: what the middle says. */
export const Fixture = ({ match, isOpen = false, children }: { match: SeasonMatch; isOpen?: boolean; children: ReactNode }) => (
  <div className={`${styles.fixture} ${isOpen ? styles.open : ""}`} data-fixture="">
    <p className={`${styles.side} ${styles.home}`}>{match.home}</p>
    <p className={`${styles.side} ${styles.away}`}>{match.away}</p>
    <p className={styles.when} data-over="">{children}</p>
  </div>
);

/** Where the match is played, a detail, and a button. */
export const Under = ({ match, detail, children }: { match: SeasonMatch; detail: ReactNode; children: ReactNode }) => (
  <div className={styles.under} data-under="">
    <p>
      {text("football.where", { round: match.roundName, venue: match.venue })}
      {detail && <span>{detail}</span>}
    </p>
    {children}
  </div>
);

/** A message in place of the match. */
export const NoMatch = ({ title, detail }: { title?: TextId; detail?: TextId | null }) => (
  <div className={styles.empty}>
    {title && <h2>{text(title)}</h2>}
    {detail && <p>{text(detail)}</p>}
  </div>
);
