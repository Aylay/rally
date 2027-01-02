"use client";
import BeforeMatch from "./BeforeMatch";
import FinishedMatch from "./FinishedMatch";
import { CHIPS, nameOf } from "./footballWords";
import { Fixture, NoMatch, Under, When } from "./FootballMoment";
import FootballScore from "./FootballScore";
import Footer from "./Footer";
import { isOver, isToCome, useMatch } from "./live";
import type { MatchAnswer } from "./liveAnswers";
import MatchHeader from "./MatchHeader";
import { useCalmNotice } from "./Notice";
import OpenMatch from "./OpenMatch";
import { FOOTBALL_PATH } from "./paths";
import { SLOW_MS } from "./scores";
import { ButtonLink } from "./SportParts";
import { text } from "./texts";
import useIsSlow from "./useIsSlow";
import useMatchRoom from "./useMatchRoom";

/** Its picks will open. */
const isBefore = ({ status, match: { follow } }: MatchAnswer) => isToCome(status) && follow !== "skipped" && follow !== "withdrawn";

/** Its picks are open, or on hold, and it has not started. */
const isOpenMatch = ({ status, live }: MatchAnswer) => status === "open" || (status === "hold" && (!live || live.state.phase === "before"));

/** Why the picks will never open. Nothing for a match that has left the calendar. */
const toComeTextOf = ({ overlaps, follow }: MatchAnswer["match"]) => follow === "skipped" && overlaps && text("football.skipped", { match: nameOf(overlaps) });

/** A match being played, or that nobody will play here: the top of the page of football, for this match. */
function OtherMatch({ answer: { match, status, serverNow, live, players } }: { answer: MatchAnswer }) {
  return <>
    {live && !isToCome(status) ? <FootballScore home={match.home} away={match.away} score={live.state} isOver={status === "checking"} />
      : <Fixture match={match}><When match={match} status={status} serverNow={serverNow} /></Fixture>}
    <Under match={match} detail={isToCome(status) ? toComeTextOf(match) : players > 0 && text("line.playing", { count: players })}>
      <ButtonLink isFull href={FOOTBALL_PATH} label="header.matches" />
    </Under>
  </>;
}

/** The page of a match. `initial`: what the server of the site has read, or null if it could not: the browser then reads it. */
export default function MatchPage({ slug, initial }: { slug: string; initial: MatchAnswer | null }) {
  const read = useMatch(slug, initial), answer = typeof read === "object" ? read : null, status = answer ? answer.status : read as "loading" | "down";
  const open = answer && isOpenMatch(answer) ? answer : null;
  const room = useMatchRoom(open);
  const isRejoining = room.view === "rejoining", isRejoinSlow = useIsSlow(isRejoining, SLOW_MS);
  const notice = useCalmNotice(room.notice, isRejoining && !isRejoinSlow);

  const points = room.view === "joined" ? room.rows?.find((row) => !row.isBot && row.name === room.me)?.points ?? 0 : null;
  return (
    <>
      <MatchHeader match={answer && answer.match} chip={answer?.match.follow === "withdrawn" ? null : CHIPS[status]}
                   me={open && { name: room.me, points }} notice={notice} />
      <main>
        <h1 className="sr">{answer ? nameOf(answer.match) : text("football.title")}</h1>
        {!answer ? <NoMatch {...(status === "loading" ? { detail: "home.loading" } : { title: "football.down" })} />
          : isOver(answer.status) ? <FinishedMatch answer={answer} /> : open ? <OpenMatch answer={open} room={room} />
            : isBefore(answer) ? <BeforeMatch answer={answer} /> : <OtherMatch answer={answer} />}
      </main>
      <Footer page="football" />
    </>
  );
}
