import { useRef, useState } from "react";
import type { Play } from "@rally/engine";
import { shortNameOf } from "./clubs";
import ElsewhereLink from "./ElsewhereLink";
import QuarterGrid from "./QuarterGrid";
import MatchLead from "./MatchLead";
import { Fixture } from "./FootballMoment";
import FootballScore from "./FootballScore";
import { pointsOf } from "./footballLine";
import type { MatchAnswer, MatchRow } from "./liveAnswers";
import { FOOTBALL_PATH } from "./paths";
import ShowAll from "./ShowAll";
import { ButtonLink, INK, Mark } from "./SportParts";
import { dateOf, numberOf } from "./stats";
import { text, timeOf } from "./texts";
import board from "./Leaderboard.module.css";
import styles from "./FinishedMatch.module.css";

const SOURCE_URL = "https://squiggle.com.au";
const MAX_PLAYS = 8; // before the button that shows them all

type Clubs = { home: string; away: string };

// ---------- The result ----------

function playersTextOf(players: number) {
  if (players === 0) return text("past.playedNone");
  return players === 1 ? text("past.playedOne") : text("past.played", { count: numberOf(players) });
}

/** `result`: who has won. Null for an abandoned match, which nobody has. Before its start, it has no finished prediction either. */
function Panel({ answer: { match, live, players, result: picked }, result }: { answer: MatchAnswer; result: string | null }) {
  return (
    <section aria-labelledby="result-title" className={`${styles.panel} ${INK}`} data-block="result">
      <p>{text("past.when", { date: dateOf(match.localTime.slice(0, 10)), round: match.roundName, venue: match.venue })}</p>
      <h2 id="result-title">{result ?? text("football.abandoned")}</h2>
      {!result && live && <p>{text("match.abandoned")}</p>}
      <p>{playersTextOf(players)}</p>
      {picked && picked.picks >= 1 && <p>{text("past.picks", { picks: numberOf(picked.picks), correct: numberOf(picked.correct) })}</p>}
      <ButtonLink isFull href={FOOTBALL_PATH} label="header.matches" />
    </section>
  );
}

// ---------- The leaderboard ----------

const Row = ({ row: { rank, name, isBot, correct, total, points } }: { row: MatchRow }) => (
  <li className={styles.row}>
    <span className={styles.rank}>{rank}</span>{" "}
    <span className={styles.name}><span>{name}</span>{isBot && <> <span className={board.tag}>{text("board.cpu")}</span></>}</span>{" "}
    <span className={styles.hits}>
      <span aria-hidden="true">{text("board.hits", { correct, total })}</span>
      <span className="sr">{text("board.hits.a11y", { correct, total })}</span>
    </span>{" "}
    <span className={styles.points}>{numberOf(points)}</span>
  </li>
);

/** `standings`: null once the nicknames are deleted. */
const Board = ({ standings }: { standings: MatchRow[] | null }) => (
  <section aria-labelledby="board-title" className={styles.board} data-block="board">
    <div className={styles.head}><h2 id="board-title">{text("past.board")}</h2>{standings && <p>{text("past.board.kept")}</p>}</div>
    {standings ? <ol>{standings.map((row, i) => <Row key={i} row={row} />)}</ol> : <p className={styles.gone}>{text("past.board.gone")}</p>}
  </section>
);

// ---------- The scoring plays ----------

/** Nothing is said of a moment that is only known to be between two others. */
const timeTextOf = ({ from, to }: Play) => (to.clock === null || from.quarter !== to.quarter || from.clock !== to.clock
  ? text("plays.gap") : text("plays.time", { period: to.quarter, clock: timeOf(to.clock) }));

const PlayRow = ({ play, clubs, isAdded }: { play: Play; clubs: Clubs; isAdded: boolean }) => (
  <li className={styles.play} tabIndex={isAdded ? -1 : undefined}>
    <span className={styles.playTime}>{timeTextOf(play)}</span>{" "}
    <Mark side={play.side} />
    <span>{text(play.kind === "goal" ? "plays.goal" : "plays.behind", { team: shortNameOf(clubs[play.side]) })}</span>{" "}
    <span className={styles.playPoints}>{text("plays.points", { points: play.kind === "goal" ? 6 : 1 })}</span>
  </li>
);

/** The latest first. */
function Plays({ plays, clubs }: { plays: Play[]; clubs: Clubs }) {
  const [isWhole, setIsWhole] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);
  const latestFirst = [...plays].sort((a, b) => b.n - a.n);
  return (
    <section aria-labelledby="plays-title" className={styles.plays} data-block="plays">
      <div className={styles.head}>
        <h2 id="plays-title">{text("plays.title")}</h2>
        <p><ElsewhereLink href={SOURCE_URL} where={new URL(SOURCE_URL).hostname}>{text("plays.source")}</ElsewhereLink></p>
      </div>
      {plays.length === 0 ? <p className={styles.gone}>{text("plays.none")}</p> : (
        <ol ref={listRef}>
          {(isWhole ? latestFirst : latestFirst.slice(0, MAX_PLAYS)).map((play, i) => <PlayRow key={play.n} play={play} clubs={clubs} isAdded={i >= MAX_PLAYS} />)}
        </ol>
      )}
      {!isWhole && plays.length > MAX_PLAYS && (
        <ShowAll listRef={listRef} shown={MAX_PLAYS} onShow={() => setIsWhole(true)}>{text("plays.all", { count: plays.length })}</ShowAll>
      )}
    </section>
  );
}

// ---------- The whole match ----------

/** A match that is over: played to its end, or abandoned. One that was abandoned before its start has nothing to show but that. */
export default function FinishedMatch({ answer }: { answer: MatchAnswer }) {
  const { match, live, standings, status } = answer, { home, away } = match;
  if (!live) {
    return <>
      <Fixture match={match}><b>{text("football.abandoned")}</b></Fixture>
      <div className={`${styles.blocks} ${styles.alone}`}><Panel answer={answer} result={null} /></div>
    </>;
  }

  const { state, plays } = live, clubs = { home, away };
  const lead = pointsOf(state.totals.home) - pointsOf(state.totals.away), margin = Math.abs(lead), leader = lead > 0 ? home : away;
  const result = status === "abandoned" ? null : lead === 0 ? text("final.draw") : text("final.win", { team: leader, margin });
  const score = lead === 0 ? text("score.level") : text("score.lead", { team: shortNameOf(leader), margin });
  return <>
    <FootballScore home={home} away={away} score={state} isOver={status === "final"} />
    <MatchLead home={home} away={away} state={state} plays={plays} sentence={result ?? score} />
    <div className={styles.blocks}>
      <Panel answer={answer} result={result} />
      <Board standings={standings} />
      <Plays plays={plays} clubs={clubs} />
    </div>
    <QuarterGrid state={{ ...state, plays }} clubs={clubs} />
  </>;
}
