"use client";
import { useRef } from "react";
import FeedLog from "./FeedLog";
import Footer from "./Footer";
import Header from "./Header";
import JoinForm from "./JoinForm";
import Leaderboard from "./Leaderboard";
import Line, { LoadingLine } from "./Line";
import { useNotice } from "./Notice";
import Plays from "./Plays";
import Prediction from "./Prediction";
import Score, { LoadingScore } from "./Score";
import useFeed from "./useFeed";
import useMatchClock from "./useMatchClock";
import useIsSlow from "./useIsSlow";
import useRallyRoom from "./useRallyRoom";

import { boardNoteOf, boardOf, chipOf, isMine, marksOf, myRankSince } from "./board";
import { isProvisional, phaseOf, winnersOf } from "./match";
import { outcomeOf } from "./outcome";
import { choiceOf, isRosterLive } from "./pickText";
import { SLOW_MS } from "./scores";
import {
  CAMPAIGN, END_OF_Q2, PREDICTIONS, START_OF_Q3, activationOf, halfTimeLeftOf, isCampaignOn, lifecycle, sequenceStartOf,
} from "@rally/engine";
import type { Phase } from "@rally/engine";

/** The basketball game, replayed in a loop. */
export default function Basketball() {
  const position = useMatchClock();
  const { clock, timing, seq, atMs, cycle, paused, loopStartedAt, secondsLeft, breakShare } = position;
  const isLoading = clock === "loading"; // neither the loop nor the sequence means anything yet

  // What has happened comes from the messages, when it counts comes from the clock.
  const { feed, messages, received, match, isOn: isFeedOn, isScoreCorrected } = useFeed(position);

  const hasHalfTime = (timing.halfTimeMs ?? 0) > 0;
  const secondsUntil = (sequence: number) => Math.max(0, Math.ceil((sequenceStartOf(timing, sequence) - atMs) / 1000));

  // The sponsor: the engine alone decides when it is shown.
  const presented = isCampaignOn(CAMPAIGN, loopStartedAt) ? PREDICTIONS.find((p) => p.id === CAMPAIGN.predictionId) : undefined;

  // THE shared room: identity, presence, picks and scores, a single connection for everything.
  const room = useRallyRoom({ cycle, seq, clock, timing, presented: presented ?? null, feed, match, isFeedOn });
  const { me, scores, view, roster } = room;

  // The choices on screen: confirmed by the server or not yet.
  const choices: Record<string, string> = {};
  for (const [id, entry] of room.picks) { const choice = choiceOf(entry); if (choice) choices[id] = choice; }

  const { scoreByTeam, period, gameClock } = match.state;
  const score = { team_fra: scoreByTeam.team_fra ?? 0, team_aus: scoreByTeam.team_aus ?? 0 };

  // Active prediction: the one in progress (open/locked), else the last resolved, else none.
  const inFlight = PREDICTIONS.find((p) => { const ph = lifecycle(p, seq); return ph === "open" || ph === "locked"; });
  const lastResolved = [...PREDICTIONS].reverse().find((p) => lifecycle(p, seq) === "resolved");
  const active = inFlight ?? lastResolved ?? null;
  const phase: Phase = active ? phaseOf(active, seq, match) : "hidden";
  const secondsToLock = active ? secondsUntil(active.lockAtSequence) : 0;
  const lockAt = active ? sequenceStartOf(timing, active.lockAtSequence) : 0, openAt = active ? sequenceStartOf(timing, active.openAtSequence) : 0;
  const lockFraction = active ? Math.max(0, Math.min(1, (lockAt - atMs) / (lockAt - openAt))) : 0;

  // Leaderboard OF THE LOOP: the rows of the server as soon as a player has answered. My points are those of my row.
  const { isSpotUnknown, arePicksUnknown } = room;
  const board = { cycle, seq, timing, messages, match, scores, roster, me, choices, isSpotUnknown, arePicksUnknown };
  const standings = boardOf(board);
  const mine = standings.find((row) => isMine(row, me));
  // Until the server gives my spot back, neither my rank nor my points are known. A visitor has no rank.
  const isWaiting = view === "rejoining";
  const isRejoinSlow = useIsSlow(isWaiting, SLOW_MS);
  const notice = useNotice(view, room.isReplaced, isRejoinSlow);
  const boardTitleRef = useRef<HTMLHeadingElement>(null);
  const rank = me === null ? null : myRankSince(PREDICTIONS[0], standings, board, isWaiting)?.rank ?? null;
  const points = isWaiting || (isSpotUnknown && !mine) ? null : mine?.points ?? 0;
  const finalRank = scores.isStale ? null : myRankSince(PREDICTIONS[PREDICTIONS.length - 1], standings, board, isWaiting);

  // The first part of the half-time shows the result of `active`, once it is known. The next prediction opens before the match resumes.
  const halfTimeSeconds = Math.ceil((sequenceStartOf(timing, START_OF_Q3) - sequenceStartOf(timing, END_OF_Q2)) / 1000);
  const halfTime = active && hasHalfTime && seq === END_OF_Q2 && phase === "resolved" ? {
    seconds: secondsUntil(START_OF_Q3), share: secondsUntil(START_OF_Q3) / halfTimeSeconds,
    rank: scores.isStale ? null : myRankSince(active, standings, board, isWaiting),
  } : null;

  // The sponsor waits for the official result: its thanks are never taken back.
  const isCorrect = presented !== undefined && !isProvisional(match, presented)
    && outcomeOf(choices[presented.id] ?? null, winnersOf(match, presented), arePicksUnknown) === "correct";
  const activation = activationOf(CAMPAIGN, { seq, loopStartedAt, isCorrect, hasHalfTime });

  return (
    <>
      <Header me={isLoading ? null : { name: me, rank, points }} isFeedOn={!isLoading && isFeedOn} notice={notice} />
      <main data-loop={isLoading ? undefined : cycle} data-clock={clock}>
        {isLoading ? <><LoadingScore /><LoadingLine /></> : <>
          {/* The key: another loop, or the shared clock taking over, is a new score and a new line, not a basket. */}
          <Score key={`score:${clock}:${cycle}`} score={score} period={period} gameClock={gameClock} isBreak={paused}
                 halfTimeLeft={Math.ceil(halfTimeLeftOf({ ...timing, baseStartedAt: 0 }, atMs) / 1000)} lastPlay={match.plays[0]} scoring={match.latest?.teamId}
                 isCorrected={isScoreCorrected} />
          <Line key={`line:${clock}:${cycle}`} match={match} seq={seq} isBreak={paused} choices={choices} arePicksUnknown={arePicksUnknown}
                playing={isRosterLive(view) && roster.length > 0 ? roster.length : null} />
        </>}
        <div className="below">
          <Prediction isLoading={isLoading} isFeedOn={isFeedOn} match={match} seq={seq} active={active} phase={phase} choices={choices} arePicksUnknown={arePicksUnknown}
                      entry={(active && room.picks.get(active.id)) ?? {}} mode={room.mode}
                      secondsToLock={secondsToLock} lockFraction={lockFraction}
                      breakLeft={paused ? { seconds: secondsLeft, share: breakShare } : null} finalRank={finalRank}
                      hasHalfTime={hasHalfTime} halfTime={halfTime}
                      activation={activation} presentedId={presented?.id ?? null}
                      room={{ view, hasOthers: roster.some((name) => name !== me) }} onPick={room.click} onShown={room.showPanel} />
          <Leaderboard isLoading={isLoading} rows={standings} me={me} titleRef={boardTitleRef} marksOf={(row) => marksOf(row, board)}
                       pickOf={(row) => (active && !paused ? chipOf(row, active, board) : null)}
                       note={boardNoteOf(standings, board, halfTime !== null && active !== null && match.replaced.get(active.id) != null)}
                       isUpdating={isRejoinSlow || (room.isOpen && scores.isUpdating)} isStale={room.isOpen && scores.isStale}
                       isAlone={room.isAlone && standings.every((row) => row.isBot || isMine(row, me))}>
            <JoinForm view={view} name={room.name} setName={room.setName} refusal={room.refusal} join={room.join} exitRef={boardTitleRef} />
          </Leaderboard>
          <Plays isLoading={isLoading} isFeedOn={isFeedOn} plays={match.plays} latest={match.latest?.sequence} />
        </div>
        <FeedLog isShown={!isLoading && isFeedOn} messages={messages} received={received} timing={timing} startedAt={loopStartedAt ?? 0} />
      </main>
      <Footer page="game" />
    </>
  );
}
