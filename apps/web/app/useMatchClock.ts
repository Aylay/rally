"use client";
// useMatchClock — the position of the match. Derived from the shared anchor as soon as it is there.
// Nothing is known before the first answer; if it is a failure, a local replay starts at the first loop.
import { useEffect, useState } from "react";
import { END_OF_Q2, SEED_EVENTS, START_OF_Q3, deriveClock, loopStartOf, sequenceStartOf, type ClockTiming } from "@rally/engine";
import { watchAnchor } from "./anchor";

// Public endpoint of the anchor. Missing → the app is in local replay at once, without any request.
const STATE_URL = process.env.NEXT_PUBLIC_RALLY_STATE_URL;

const REPAINT_MS = 200;
const STEP_MS = 500; // every countdown of the half-time changes on a multiple of it
// Local replay only: the shared timing comes from the anchor.
const LOCAL_TIMING: ClockTiming = {
  lastSequence: SEED_EVENTS[SEED_EVENTS.length - 1].sequence, tickMs: 1500, pauseMs: 15_000, halfTimeMs: 15_000,
};

/** What is left of the break: in seconds, rounded up, and as a share of the whole break. Both 0 outside. */
type Break = { secondsLeft: number; breakShare: number };
const NO_BREAK: Break = { secondsLeft: 0, breakShare: 0 };

/** "loading": the first request for the anchor has no answer yet, and the position means nothing. */
export type Clock = "loading" | "shared" | "local";

// `clock` changes together with the position: no render mixes the local replay and the shared clock.
// `loopStartedAt`: start of the loop in ms, on the clock of the server. Null without the shared clock.
// `timing`: the durations of the loop, those of the anchor or of the local replay.
// `atMs`: the time since the start of the loop, see `atMsOf`.
// `elapsedMs`: the same to the millisecond, as it was at `readAt` on the clock of the page. A null `readAt` means
// when the position is on screen: the next beat of the local replay is counted from there too.
// `isFeedOn`: the match follows the feed. The local replay knows no switch, and plays the script of the feed.
export type Position = {
  clock: Clock; timing: ClockTiming; seq: number; atMs: number; cycle: number; paused: boolean; loopStartedAt: number | null;
  elapsedMs: number; readAt: number | null; isFeedOn: boolean;
} & Break;
const START = { timing: LOCAL_TIMING, seq: 1, atMs: 0, cycle: 1, paused: false, loopStartedAt: null, elapsedMs: 0, readAt: null, ...NO_BREAK };
const LOCAL_START: Position = { clock: "local", ...START, isFeedOn: true };

function breakOf(msLeft: number, pauseMs: number): Break {
  const secondsLeft = Math.max(1, Math.ceil(msLeft / 1000)); // never 0:00: the break is over then
  return { secondsLeft, breakShare: Math.min(1, (secondsLeft * 1000) / pauseMs) };
}

/** The two sequences that the half-time makes longer. */
const isAroundHalfTime = ({ halfTimeMs = 0 }: ClockTiming, seq: number) =>
  halfTimeMs > 0 && (seq === END_OF_Q2 || seq === START_OF_Q3);

/** The start of the sequence. Around the half-time, it goes on by steps, `elapsed` ms after the start of the loop. */
function atMsOf(timing: ClockTiming, seq: number, elapsed: number): number {
  const start = sequenceStartOf(timing, seq);
  return isAroundHalfTime(timing, seq) ? start + Math.floor((elapsed - start) / STEP_MS) * STEP_MS : start;
}

const isSame = (a: Position, b: Position) =>
  a.seq === b.seq && a.atMs === b.atMs && a.cycle === b.cycle && a.paused === b.paused && a.clock === b.clock && a.secondsLeft === b.secondsLeft;

export default function useMatchClock() {
  const [position, setPosition] = useState<Position>(STATE_URL ? { clock: "loading", ...START, isFeedOn: false } : LOCAL_START);

  // Shared clock: does not OWN the position, it repaints from the time of the server.
  useEffect(() => {
    if (!STATE_URL) return;
    let repaint: ReturnType<typeof setInterval> | undefined;
    const stop = watchAnchor(STATE_URL, {
      onFailure: () => setPosition((previous) => (previous.clock === "loading" ? LOCAL_START : previous)),
      onAnchor: (anchor) => {
        const offset = anchor.serverNow - Date.now();
        const tick = () => {
          const readAt = Date.now(), now = readAt + offset;
          const { seq, cycleIndex, paused } = deriveClock(anchor, now);
          const left = paused ? breakOf(loopStartOf(anchor, cycleIndex + 1) - now, anchor.pauseMs) : NO_BREAK;
          const loopStartedAt = loopStartOf(anchor, cycleIndex);
          const next: Position = {
            clock: "shared", timing: anchor, seq, atMs: atMsOf(anchor, seq, now - loopStartedAt), cycle: cycleIndex, paused, loopStartedAt,
            elapsedMs: now - loopStartedAt, readAt, isFeedOn: anchor.isFeedOn, ...left,
          };
          setPosition((previous) => (isSame(previous, next) ? previous : next));
        };
        tick();
        repaint = setInterval(tick, REPAINT_MS);
      },
    });
    return () => { stop(); clearInterval(repaint); };
  }, []);

  // Local replay: each position arms the next one, until the anchor takes over.
  const { clock, seq, cycle, paused } = position;
  useEffect(() => {
    if (clock !== "local") return;
    const next = paused ? { seq: START.seq, cycle: cycle + 1, paused: false }
      : seq >= LOCAL_TIMING.lastSequence ? { seq, cycle, paused: true }
      : { seq: seq + 1, cycle, paused };
    const { pauseMs } = LOCAL_TIMING;
    const left = next.paused ? breakOf(pauseMs, pauseMs) : NO_BREAK;
    const startMs = sequenceStartOf(LOCAL_TIMING, seq);
    const durationMs = paused ? pauseMs : sequenceStartOf(LOCAL_TIMING, seq + 1) - startMs;
    const atMs = sequenceStartOf(LOCAL_TIMING, next.seq);
    const elapsedMs = next.paused ? sequenceStartOf(LOCAL_TIMING, LOCAL_TIMING.lastSequence + 1) : atMs;
    const timer = setTimeout(() => setPosition({ ...LOCAL_START, atMs, elapsedMs, ...next, ...left }), durationMs);
    if (!paused && !isAroundHalfTime(LOCAL_TIMING, seq)) return () => clearTimeout(timer);

    const end = performance.now() + durationMs;
    const countdown = setInterval(() => setPosition((previous) => {
      const msLeft = Math.max(1, end - performance.now()); // a late timer never goes past the end
      const counted = paused ? { ...previous, ...breakOf(msLeft, pauseMs) }
        : { ...previous, atMs: atMsOf(LOCAL_TIMING, seq, startMs + durationMs - msLeft) };
      return previous.clock !== clock || isSame(previous, counted) ? previous : counted;
    }), REPAINT_MS);
    return () => { clearTimeout(timer); clearInterval(countdown); };
  }, [clock, seq, cycle, paused]);

  return position;
}
