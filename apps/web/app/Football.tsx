"use client";
import { CHIPS } from "./footballWords";
import Footer from "./Footer";
import FootballScore from "./FootballScore";
import { pointsOf } from "./footballLine";
import { useSeason, type PastMatch, type Season, type SeasonMatch, type SeasonTotals } from "./live";
import { GAME_PATH, matchPathOf } from "./paths";
import { ButtonLink, Chip, INK, Mark, SportHeader } from "./SportParts";
import { dateOf, numberOf } from "./stats";
import { text, type TextId } from "./texts";
import { groundTimeOf, visitorTimeOf } from "./times";
import styles from "./Football.module.css";

const MINUTE_MS = 60_000;

type Football = ReturnType<typeof useSeason>["football"];
type Current = NonNullable<Season["match"]>;

const nameOf = ({ home, away }: { home: string; away: string }) => text("match.name", { home, away });

// ---------- The match of the moment ----------

/** When a match starts, for the visitor then at the ground. A time that is not confirmed is never given. */
function When({ match, status, serverNow }: { match: Current; status: Football["status"]; serverNow: number }) {
  if (match.follow === "unconfirmed") return <b>{text("time.tbc")}</b>;
  const minutes = Math.ceil((match.startAt - serverNow) / MINUTE_MS), isOpen = status === "open";
  if (status === "hold" || (isOpen && minutes <= 0)) return <b className={styles.late}>{text("before.late")}</b>;
  const { day, time } = visitorTimeOf(match.startAt);
  return <>
    {isOpen && <span>{text("home.starts", { minutes })}</span>}
    <b>{day}, {time}</b>
    <span>{groundTimeOf(match)}</span>
  </>;
}

/** The two teams of a match that has not started. */
const Fixture = (props: Parameters<typeof When>[0]) => (
  <div className={`${styles.fixture} ${props.status === "open" ? styles.open : ""}`} data-fixture="">
    <p className={`${styles.side} ${styles.home}`}>{props.match.home}</p>
    <p className={`${styles.side} ${styles.away}`}>{props.match.away}</p>
    <p className={styles.when} data-over=""><When {...props} /></p>
  </div>
);

function Moment({ football: { status, serverNow, match }, hasPast }: { football: Football; hasPast: boolean }) {
  if (status === "loading") return <div className={styles.empty}><p>{text("home.loading")}</p></div>;
  if (status === "none" || status === "down" || !match) {
    const isNone = status === "none", detail: TextId | null = isNone ? "football.none.text" : hasPast ? "football.down.text" : null;
    return (
      <div className={styles.empty}>
        <h2>{text(isNone ? "football.none" : "football.down")}</h2>
        {detail && <p>{text(detail)}</p>}
      </div>
    );
  }
  const { score, players, roundName, venue, follow } = match;
  const isToCome = status === "next" || status === "postponed";
  return <>
    {score && !isToCome && status !== "open" ? <FootballScore home={match.home} away={match.away} score={score} isOver={status === "checking"} />
      : <Fixture match={match} status={status} serverNow={serverNow} />}
    <div className={styles.under} data-under="">
      <p>
        {text("football.where", { round: roundName, venue })}
        {isToCome ? <span>{text("before.title")}</span> : players > 0 && <span>{text("line.playing", { count: players })}</span>}
      </p>
      {follow === "followed" && <ButtonLink isFull href={matchPathOf(match.slug)} label={isToCome || status === "checking" ? "home.next.cta" : "home.live.cta"} />}
    </div>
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
