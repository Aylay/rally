"use client";
// useMatchClock — the position of the match. Derived from the shared anchor as soon as it is there.
// Nothing is known before the first answer; if it is a failure, a local replay starts at the first loop.
import { useEffect, useState } from "react";
import { SEED_EVENTS, deriveClock, loopStartOf, sequenceStartOf, type ClockTiming } from "@rally/engine";
import { watchAnchor } from "./anchor";

// Public endpoint of the anchor. Missing → the app is in local replay at once, without any request.
const STATE_URL = process.env.NEXT_PUBLIC_RALLY_STATE_URL;

const REPAINT_MS = 200;
// Local replay only: the shared timing comes from the anchor.
const LOCAL_TIMING: ClockTiming = {
  lastSequence: SEED_EVENTS[SEED_EVENTS.length - 1].sequence, tickMs: 1500, pauseMs: 15_000,
};

/** What is left of the break: in seconds, rounded up, and as a share of the whole break. Both 0 outside. */
type Break = { secondsLeft: number; breakShare: number };
const NO_BREAK: Break = { secondsLeft: 0, breakShare: 0 };

/** "loading": the first request for the anchor has no answer yet, and the position means nothing. */
export type Clock = "loading" | "shared" | "local";

// `clock` changes together with the position: no render mixes the local replay and the shared clock.
// `loopStartedAt`: start of the loop in ms, on the clock of the server. Null without the shared clock.
// `timing`: the durations of the loop, those of the anchor or of the local replay.
type Position = { clock: Clock; timing: ClockTiming; seq: number; cycle: number; paused: boolean; loopStartedAt: number | null } & Break;
const START = { timing: LOCAL_TIMING, seq: 1, cycle: 1, paused: false, loopStartedAt: null, ...NO_BREAK };

function breakOf(msLeft: number, pauseMs: number): Break {
  const secondsLeft = Math.max(1, Math.ceil(msLeft / 1000)); // never 0:00: the break is over then
  return { secondsLeft, breakShare: Math.min(1, (secondsLeft * 1000) / pauseMs) };
}

const isSame = (a: Position, b: Position) =>
  a.seq === b.seq && a.cycle === b.cycle && a.paused === b.paused && a.clock === b.clock && a.secondsLeft === b.secondsLeft;

export default function useMatchClock() {
  const [position, setPosition] = useState<Position>({ clock: STATE_URL ? "loading" : "local", ...START });

  // Shared clock: does not OWN the position, it repaints from the time of the server.
  useEffect(() => {
    if (!STATE_URL) return;
    let repaint: ReturnType<typeof setInterval> | undefined;
    const stop = watchAnchor(STATE_URL, {
      onFailure: () => setPosition((previous) => (previous.clock === "loading" ? { clock: "local", ...START } : previous)),
      onAnchor: (anchor) => {
        const offset = anchor.serverNow - Date.now();
        const tick = () => {
          const now = Date.now() + offset;
          const { seq, cycleIndex, paused } = deriveClock(anchor, now);
          const left = paused ? breakOf(loopStartOf(anchor, cycleIndex + 1) - now, anchor.pauseMs) : NO_BREAK;
          const next: Position = {
            clock: "shared", timing: anchor, seq, cycle: cycleIndex, paused, loopStartedAt: loopStartOf(anchor, cycleIndex), ...left,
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
    const durationMs = paused ? pauseMs : sequenceStartOf(LOCAL_TIMING, seq + 1) - sequenceStartOf(LOCAL_TIMING, seq);
    const timer = setTimeout(() => setPosition({ clock, timing: LOCAL_TIMING, loopStartedAt: null, ...next, ...left }), durationMs);
    if (!paused) return () => clearTimeout(timer);

    const end = performance.now() + durationMs;
    const countdown = setInterval(() => setPosition((previous) => {
      const counted = { ...previous, ...breakOf(end - performance.now(), pauseMs) };
      return previous.clock !== clock || isSame(previous, counted) ? previous : counted;
    }), REPAINT_MS);
    return () => { clearTimeout(timer); clearInterval(countdown); };
  }, [clock, seq, cycle, paused]);

  return position;
}
