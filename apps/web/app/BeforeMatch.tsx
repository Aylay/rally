import { Fixture, When, useIsInBrowser } from "./FootballMoment";
import type { MatchAnswer, SeasonMatch } from "./liveAnswers";
import { opensAtOf } from "./opening";
import { INK } from "./SportParts";
import { text } from "./texts";
import { visitorTimeOf } from "./times";
import Wait from "./Wait";
import styles from "./FinishedMatch.module.css";
import own from "./BeforeMatch.module.css";

/** On the clock of the visitor, which the server does not know: the line keeps its place until then. */
function Opens({ match }: { match: SeasonMatch }) {
  const isInBrowser = useIsInBrowser(), { day, time } = visitorTimeOf(opensAtOf(match));
  return <p className={own.opens} data-opens="">{isInBrowser ? text("before.opens", { time: `${day}, ${time}` }) : "\u00a0"}</p>;
}

/** A match whose picks are not open yet: when they open, and what can be played until then. */
export default function BeforeMatch({ answer: { match, status, serverNow } }: { answer: MatchAnswer }) {
  return <>
    <Fixture match={match}><When match={match} status={status} serverNow={serverNow} /></Fixture>
    <div className={styles.blocks}>
      <section aria-labelledby="before-title" className={`${styles.panel} ${INK}`} data-block="before">
        {match.follow !== "unconfirmed" && <Opens match={match} />}
        <h2 id="before-title">{text("before.title")}</h2>
        <p>{text("before.text")}</p>
        <p className={own.where}>{text("football.where", { round: match.roundName, venue: match.venue })}</p>
      </section>
      <section aria-labelledby="board-title" className={styles.board} data-block="board">
        <div className={styles.head}><h2 id="board-title">{text("board.title")}</h2></div>
        <p className={styles.gone}>{text("before.board")}</p>
      </section>
      <Wait className={own.wait} />
    </div>
  </>;
}
