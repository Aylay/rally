"use client";
import { useRef } from "react";
import Footer from "./Footer";
import Header from "./Header";
import JoinForm from "./JoinForm";
import Leaderboard from "./Leaderboard";
import Line, { LoadingLine } from "./Line";
import { useNotice } from "./Notice";
import Plays from "./Plays";
import Prediction from "./Prediction";
import Score, { LoadingScore } from "./Score";
import useMatchClock from "./useMatchClock";
import useIsSlow from "./useIsSlow";
import useRallyRoom from "./useRallyRoom";

import { boardOf, chipOf, isMine, marksOf, myRankSince } from "./board";
import { outcomeOf, winnersOf } from "./outcome";
import { choiceOf, isRosterLive } from "./pickText";
import { SLOW_MS } from "./scores";
import { CAMPAIGN, SEED_EVENTS, PREDICTIONS, activationOf, deriveState, isCampaignOn, lifecycle, sequenceStartOf } from "@rally/engine";
import type { Phase } from "@rally/engine";

// Points by event type — DISPLAY only (the +2/+3 of the scoring plays). The score itself
// comes from the engine.
const PTS: Record<string, number> = { shot_2pts: 2, shot_3pts: 3, free_throw: 1 };

export default function Home() {
  const { clock, timing, seq, cycle, paused, loopStartedAt, secondsLeft, breakShare } = useMatchClock();
  const isLoading = clock === "loading"; // neither the loop nor the sequence means anything yet

  // The sponsor: the engine alone decides when it is shown.
  const presented = isCampaignOn(CAMPAIGN, loopStartedAt) ? PREDICTIONS.find((p) => p.id === CAMPAIGN.predictionId) : undefined;

  // THE shared room: identity, presence, picks and scores, a single connection for everything.
  const room = useRallyRoom({ cycle, seq, clock, presented: presented ?? null });
  const { me, scores, view, roster } = room;

  // The choices on screen: confirmed by the server or not yet.
  const choices: Record<string, string> = {};
  for (const [id, entry] of room.picks) { const choice = choiceOf(entry); if (choice) choices[id] = choice; }

  const match = deriveState(SEED_EVENTS, seq);
  const score = { team_fra: match.scoreByTeam.team_fra ?? 0, team_aus: match.scoreByTeam.team_aus ?? 0 };
  const plays = SEED_EVENTS.filter((e) => e.sequence <= seq && PTS[e.type]).reverse()
    .map((event) => ({ event, points: PTS[event.type] }));

  // Active prediction: the one in progress (open/locked), else the last resolved, else none.
  const inFlight = PREDICTIONS.find((p) => { const ph = lifecycle(p, seq); return ph === "open" || ph === "locked"; });
  const lastResolved = [...PREDICTIONS].reverse().find((p) => lifecycle(p, seq) === "resolved");
  const active = inFlight ?? lastResolved ?? null;
  const phase: Phase = active ? lifecycle(active, seq) : "hidden";
  const secondsToLock = active ? Math.max(0, Math.ceil((sequenceStartOf(timing, active.lockAtSequence) - sequenceStartOf(timing, seq)) / 1000)) : 0;
  const lockFraction = active ? Math.max(0, Math.min(1, (active.lockAtSequence - seq) / (active.lockAtSequence - active.openAtSequence))) : 0;

  // Leaderboard OF THE LOOP: the rows of the server as soon as a player has answered. My points are those of my row.
  const { isSpotUnknown, arePicksUnknown } = room;
  const board = { cycle, seq, scores, roster, me, choices, isSpotUnknown, arePicksUnknown };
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

  const isCorrect = presented !== undefined
    && outcomeOf(choices[presented.id] ?? null, winnersOf(presented), arePicksUnknown) === "correct";
  const activation = activationOf(CAMPAIGN, { seq, loopStartedAt, isCorrect });

  return (
    <>
      <Header me={isLoading ? null : { name: me, rank, points }} notice={notice} />
      <main data-loop={isLoading ? undefined : cycle} data-clock={clock}>
        {isLoading ? <><LoadingScore /><LoadingLine /></> : <>
          {/* The key: another loop, or the shared clock taking over, is a new score and a new line, not a basket. */}
          <Score key={`score:${clock}:${cycle}`} score={score} period={match.period} gameClock={match.gameClock} isBreak={paused}
                 lastPlay={plays[0]} seq={seq} />
          <Line key={`line:${clock}:${cycle}`} seq={seq} isBreak={paused} choices={choices} arePicksUnknown={arePicksUnknown}
                playing={isRosterLive(view) && roster.length > 0 ? roster.length : null} />
        </>}
        <div className="below">
          <Prediction isLoading={isLoading} seq={seq} active={active} phase={phase} choices={choices} arePicksUnknown={arePicksUnknown}
                      entry={(active && room.picks.get(active.id)) ?? {}} mode={room.mode}
                      secondsToLock={secondsToLock} lockFraction={lockFraction}
                      breakLeft={paused ? { seconds: secondsLeft, share: breakShare } : null} finalRank={finalRank}
                      activation={activation} presentedId={presented?.id ?? null}
                      room={{ view, hasOthers: roster.some((name) => name !== me) }} onPick={room.click} onShown={room.showPanel} />
          <Leaderboard isLoading={isLoading} rows={standings} me={me} titleRef={boardTitleRef} marksOf={(row) => marksOf(row, board)}
                       pickOf={(row) => (active && !paused ? chipOf(row, active, board) : null)}
                       isUpdating={isRejoinSlow || (room.isOpen && scores.isUpdating)} isStale={room.isOpen && scores.isStale}
                       isAlone={room.isAlone && standings.every((row) => row.isBot || isMine(row, me))}>
            <JoinForm view={view} name={room.name} setName={room.setName} refusal={room.refusal} join={room.join} exitRef={boardTitleRef} />
          </Leaderboard>
          <Plays isLoading={isLoading} plays={plays} seq={seq} />
        </div>
      </main>
      <Footer page="game" />
    </>
  );
}
