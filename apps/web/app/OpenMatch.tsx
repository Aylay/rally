import { useEffect, useRef, useState, type RefObject } from "react";
import { createFootballMatch } from "@rally/engine";
import ElsewhereLink from "./ElsewhereLink";
import { useIsInBrowser } from "./FootballMoment";
import FootballPanel from "./FootballPanel";
import { answerTextOf, isTeam, type Clubs } from "./footballQuestions";
import FootballScore from "./FootballScore";
import JoinForm from "./JoinForm";
import type { MatchAnswer, MatchRow } from "./liveAnswers";
import MatchLead from "./MatchLead";
import { choiceOf } from "./pickText";
import { Mark } from "./SportParts";
import { SOURCE_URL } from "./source";
import { numberOf } from "./stats";
import { text } from "./texts";
import { visitorTimeOf } from "./times";
import type { MatchRoomView } from "./useMatchRoom";
import board from "./Leaderboard.module.css";
import plays from "./Plays.module.css";
import styles from "./OpenMatch.module.css";

const NOT_STARTED = createFootballMatch();

/** The time of the start has passed, on the clock of the server: `serverNow` is the one of the last answer. */
function useIsLate(startAt: number, serverNow: number) {
  const [passed, setPassed] = useState<number | null>(null); // the start that has passed while this answer was shown
  useEffect(() => {
    if (serverNow >= startAt) return;
    const timer = setTimeout(() => setPassed(startAt), startAt - serverNow);
    return () => clearTimeout(timer);
  }, [startAt, serverNow]);
  return serverNow >= startAt || passed === startAt;
}

/**
 * The question on screen: the first one that I have not answered. Once the visitor has pressed something in the
 * panel, it only changes when it closes.
 */
function useShownQuestion({ questions, entries }: MatchRoomView) {
  const [kept, keep] = useState<string | null>(null);
  const shown = questions.find(({ id }) => id === kept) ?? questions.find(({ id }) => choiceOf(entries.get(id)) === null) ?? questions.at(0);
  return { shown, keep };
}

type RowProps = { row: MatchRow; isMe: boolean; pick: string | null; clubs: Clubs };
const Row = ({ row: { rank, name, isBot, points, correct, total }, isMe, pick, clubs }: RowProps) => (
  <li className={`${board.row} ${styles.row} ${isMe ? board.me : ""}`} data-mine={isMe || undefined}>
    <span className={board.rank}>{rank}</span>{" "}
    <span className={board.name}><span>{name}</span>{(isBot || isMe) && <> <span className={board.tag}>{text(isBot ? "board.cpu" : "board.you")}</span></>}</span>{" "}
    <span className={`${board.pick} ${styles.pick}`}>
      {pick && <>{isTeam(pick) && <Mark side={pick} />}<span>{text("board.choice", { option: answerTextOf(pick as Parameters<typeof answerTextOf>[0], clubs) })}</span></>}
    </span>{" "}
    <span className={styles.hits}>
      {total > 0 && <><span aria-hidden="true">{text("board.hits", { correct, total })}</span><span className="sr">{text("board.hits.a11y", { correct, total })}</span></>}
    </span>{" "}
    <span className={board.points}>{numberOf(points)}</span>
  </li>
);

function Board({ room, clubs, pick, titleRef }: { room: MatchRoomView; clubs: Clubs; pick: string | null; titleRef: RefObject<HTMLHeadingElement | null> }) {
  const { rows, me, isFull } = room;
  const isMine = (row: MatchRow) => !row.isBot && row.name === me;
  const isAlone = me !== null && rows !== null && rows.some((row) => row.isBot) && rows.every((row) => row.isBot || isMine(row));
  return (
    <section aria-labelledby="board-title" className={board.board}>
      <div className={board.head}>
        {/* Out of the keyboard order: it only takes the focus that the form loses. */}
        <h2 id="board-title" ref={titleRef} tabIndex={-1} className={board.title}>{text("board.title")}</h2>
        <p className={board.note}>{text("board.match")}</p>
      </div>
      <JoinForm view={room.view} name={room.name} setName={room.setName} refusal={room.refusal} join={room.join} exitRef={titleRef}
                texts={{ invite: "join.live", button: "join.match", taken: "join.taken.live", keep: "join.keep" }} />
      {/* Always rendered, so that a change is announced. */}
      <p role="status" className={isFull ? board.sentence : undefined} data-status="full">{isFull && text("live.full")}</p>
      {rows ? <ol>{rows.map((row) => <Row key={`${row.isBot} ${row.name}`} row={row} isMe={isMine(row)} pick={isMine(row) ? pick : null} clubs={clubs} />)}</ol>
        : <p className={board.sentence}>{text("loading.board")}</p>}
      {isAlone && <p className={board.sentence}>{text("board.alone")}</p>}
    </section>
  );
}

const Plays = () => (
  <section aria-labelledby="plays-title" className={plays.plays}>
    <div className={plays.head}>
      <h2 id="plays-title" className={plays.title}>{text("plays.title")}</h2>
      <p className={plays.note}><ElsewhereLink href={SOURCE_URL} where={new URL(SOURCE_URL).hostname}>{text("plays.source")}</ElsewhereLink></p>
    </div>
    <p className={plays.empty}>{text("before.plays")}</p>
    <p className={styles.delay}>{text("plays.delay")}</p>
  </section>
);

/** A match whose picks are open and that has not started. */
export default function OpenMatch({ answer: { match, serverNow }, room }: { answer: MatchAnswer; room: MatchRoomView }) {
  const { home, away, startAt } = match, clubs = { home, away };
  const isInBrowser = useIsInBrowser(), isLate = useIsLate(startAt, serverNow);
  const { shown, keep } = useShownQuestion(room);
  const titleRef = useRef<HTMLHeadingElement>(null);
  return <>
    <FootballScore home={home} away={away} score={NOT_STARTED} isOver={false} start={{ time: isInBrowser ? visitorTimeOf(startAt).time : null, isLate }} />
    <MatchLead home={home} away={away} state={NOT_STARTED} plays={[]} sentence={text("score.level")} />
    <div className="below">
      <FootballPanel questions={room.questions} shown={shown} entries={room.entries} clubs={clubs} mode={room.mode} view={room.view} isHeld={room.isHeld} onShow={keep}
                     onPick={(id, answer) => { keep(id); room.click(id, answer); }} />
      <Board room={room} clubs={clubs} pick={shown ? choiceOf(room.entries.get(shown.id)) : null} titleRef={titleRef} />
      <Plays />
    </div>
  </>;
}
