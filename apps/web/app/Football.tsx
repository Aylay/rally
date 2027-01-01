"use client";
import { CHIPS, nameOf } from "./footballWords";
import { Fixture, NoMatch, Under, When } from "./FootballMoment";
import Footer from "./Footer";
import FootballScore from "./FootballScore";
import { pointsOf } from "./footballLine";
import { useSeason } from "./live";
import type { PastMatch, SeasonMatch, SeasonTotals } from "./liveAnswers";
import { GAME_PATH, matchPathOf } from "./paths";
import { ButtonLink, Chip, INK, Mark, SportHeader } from "./SportParts";
import { dateOf, numberOf } from "./stats";
import { text } from "./texts";
import { visitorTimeOf } from "./times";
import styles from "./Football.module.css";

type Football = ReturnType<typeof useSeason>["football"];

// ---------- The match of the moment ----------

function Moment({ football: { status, serverNow, match }, hasPast }: { football: Football; hasPast: boolean }) {
  if (status === "loading") return <NoMatch detail="home.loading" />;
  if (status === "none") return <NoMatch title="football.none" detail="football.none.text" />;
  if (status === "down" || !match) return <NoMatch title="football.down" detail={hasPast ? "football.down.text" : null} />;
  const { score, players, follow } = match;
  const isToCome = status === "next" || status === "postponed";
  return <>
    {score && !isToCome && status !== "open" ? <FootballScore home={match.home} away={match.away} score={score} isOver={status === "checking"} />
      : <Fixture match={match} isOpen={status === "open"}><When match={match} status={status} serverNow={serverNow} /></Fixture>}
    <Under match={match} detail={isToCome ? text("before.title") : players > 0 && text("line.playing", { count: players })}>
      {follow === "followed" && <ButtonLink isFull href={matchPathOf(match.slug)} label={isToCome || status === "checking" ? "home.next.cta" : "home.live.cta"} />}
    </Under>
  </>;
}

// ---------- The matches to come ----------

function ComingRow({ match }: { match: SeasonMatch }) {
  const { follow, overlaps, venue, slug, startAt } = match, when = visitorTimeOf(startAt);
  const content = <>
    <span className={styles.day}>{follow === "unconfirmed" ? text("time.tbc") : <>{when.day} <span>{when.time}</span></>}</span>
    {" "}
    <span className={styles.match}>
      <span className={styles.names}>{nameOf(match)}</span> <small>{follow === "skipped" && overlaps ? text("football.skipped", { match: nameOf(overlaps) }) : venue}</small>
    </span>
  </>;
  return <li>{follow === "followed" ? <a className={styles.row} href={matchPathOf(slug)}>{content}</a> : <div className={styles.row}>{content}</div>}</li>;
}

const Coming = ({ matches }: { matches: SeasonMatch[] }) => (
  <section className={styles.list} data-block="coming">
    <div className={styles.head}><h2>{text("football.coming")}</h2><p>{text("football.coming.note")}</p></div>
    <ul>{matches.map((match) => <ComingRow key={match.id} match={match} />)}</ul>
  </section>
);

// ---------- The past matches ----------

function PastRow({ match }: { match: PastMatch }) {
  const { score, isAbandoned, players, slug, localTime } = match;
  const points = { home: pointsOf(score.home), away: pointsOf(score.away) };
  const hasWon = { home: !isAbandoned && points.home > points.away, away: !isAbandoned && points.away > points.home };
  return (
    <li>
      <a className={`${styles.row} ${styles.past}`} href={matchPathOf(slug)}>
        <span className={styles.result}>
          {(["home", "away"] as const).map((side) => (
            <span key={side} className={styles.line}>
              <Mark side={side} />
              <span className={`${styles.club} ${hasWon[side] ? styles.won : ""}`} data-won={hasWon[side] || undefined}>{match[side]}</span>
              {" "}<b>{points[side]}</b>{" "}
            </span>
          ))}
        </span>
        <span className={styles.played}>
          <span>{dateOf(localTime.slice(0, 10))}</span>{" "}
          <span>{players === 1 ? text("football.player") : text("football.players", { count: numberOf(players) })}</span>{" "}
          {isAbandoned && <span>{text("football.abandoned")}</span>}
        </span>
      </a>
    </li>
  );
}

const Past = ({ past, totals: { matches, joined, picks, correct } }: { past: PastMatch[]; totals: SeasonTotals }) => (
  <section className={`${styles.list} ${styles.court}`} data-block="past">
    <div className={styles.head}><h2>{text("football.past")}</h2>{past.length > 0 && <p>{text("football.past.note")}</p>}</div>
    {matches >= 1 && (
      <p className={styles.totals}>
        {text("football.totals", { matches: numberOf(matches), joined: numberOf(joined), picks: numberOf(picks), correct: numberOf(correct) })}
      </p>
    )}
    {past.length > 0 ? <ul>{past.map((match) => <PastRow key={match.id} match={match} />)}</ul> : <p>{text("football.past.empty")}</p>}
  </section>
);

// ---------- The page ----------

const Wait = () => (
  <section className={`${styles.wait} ${INK}`} data-block="wait">
    <p>{text("football.wait")}</p>
    <h2>{text("football.wait.title")}</h2>
    <p>{text("football.wait.text")}</p>
    <ButtonLink isFull href={GAME_PATH} label="home.replay.cta" />
  </section>
);

/** The match of the moment, those to come and those that are over. What is over stays when the rest is not known any more. */
export default function Football() {
  const { football, upcoming, history } = useSeason();
  const { status } = football;
  const isQuiet = status === "none" || status === "down";
  const coming = upcoming.filter(({ follow }) => follow !== "withdrawn");

  const blocks = status === "loading" ? [] : [
    !isQuiet && coming.length > 0 && <Coming key="coming" matches={coming} />,
    history && <Past key="past" {...history} />,
    (isQuiet || status === "next" || status === "postponed") && <Wait key="wait" />,
  ].filter(Boolean);
  const chip = CHIPS[status];
  return (
    <>
      <SportHeader>{chip && <Chip id={chip} />}</SportHeader>
      <main>
        <div className={styles.title}>
          <h1>{text("football.title")}</h1>
          <p>{text("football.intro")}</p>
        </div>
        <Moment football={football} hasPast={history !== null && history.past.length > 0} />
        {blocks.length > 0 && <div className={`${styles.columns} ${[styles.one, styles.two][blocks.length - 1] ?? ""}`}>{blocks}</div>}
      </main>
      <Footer page="football" />
    </>
  );
}
