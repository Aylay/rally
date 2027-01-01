"use client";
import FinishedMatch from "./FinishedMatch";
import { CHIPS, nameOf } from "./footballWords";
import { Fixture, NoMatch, Under, When } from "./FootballMoment";
import FootballScore from "./FootballScore";
import Footer from "./Footer";
import { isOver, useMatch } from "./live";
import type { MatchAnswer } from "./liveAnswers";
import { FOOTBALL_PATH } from "./paths";
import { ButtonLink, Chip, SportHeader } from "./SportParts";
import { dateOf } from "./stats";
import { text } from "./texts";
import styles from "./MatchPage.module.css";

/** When the picks open, or why they never will. Nothing for a match that has left the calendar. */
function toComeTextOf({ follow, overlaps }: MatchAnswer["match"]) {
  if (follow === "skipped") return overlaps && text("football.skipped", { match: nameOf(overlaps) });
  return follow === "withdrawn" ? null : text("before.title");
}

/** The match, with its date once it is sure. */
function datedNameOf({ follow, localTime, ...clubs }: MatchAnswer["match"]) {
  const name = nameOf(clubs);
  return follow === "unconfirmed" || follow === "withdrawn" ? name : text("match.dated", { match: name, date: dateOf(localTime.slice(0, 10)) });
}

/** A match that is not over: the top of the page of football, for this match. */
function UnfinishedMatch({ answer: { match, status, serverNow, live, players } }: { answer: MatchAnswer }) {
  const isToCome = status === "scheduled" || status === "postponed";
  return <>
    {live && !isToCome && status !== "open" ? <FootballScore home={match.home} away={match.away} score={live.state} isOver={status === "checking"} />
      : <Fixture match={match} isOpen={status === "open"}><When match={match} status={status} serverNow={serverNow} /></Fixture>}
    <Under match={match} detail={isToCome ? toComeTextOf(match) : players > 0 && text("line.playing", { count: players })}>
      <ButtonLink isFull href={FOOTBALL_PATH} label="header.matches" />
    </Under>
  </>;
}

/** The page of a match. `initial`: what the server of the site has read, or null if it could not: the browser then reads it. */
export default function MatchPage({ slug, initial }: { slug: string; initial: MatchAnswer | null }) {
  const answer = useMatch(slug, initial);
  const isKnown = typeof answer === "object", status = isKnown ? answer.status : answer;
  const name = isKnown && nameOf(answer.match), chip = CHIPS[status];
  return (
    <>
      <SportHeader>
        {chip && <Chip id={chip} />}
        <a className={styles.all} href={FOOTBALL_PATH}>{text("header.matches")}</a>
        {isKnown && <p className={styles.matchName}>{datedNameOf(answer.match)}</p>}
      </SportHeader>
      <main>
        <h1 className="sr">{name || text("football.title")}</h1>
        {!isKnown ? <NoMatch {...(status === "loading" ? { detail: "home.loading" } : { title: "football.down" })} />
          : isOver(status) ? <FinishedMatch answer={answer} /> : <UnfinishedMatch answer={answer} />}
      </main>
      <Footer page="football" />
    </>
  );
}
