"use client";
// useMatchClock — the position of the match. Derived from the shared anchor as soon as it is there.
// Nothing is known before the first answer; if it is a failure, a local replay starts at the first loop.
import { useEffect, useState } from "react";
import { SEED_EVENTS, deriveClock, loopStartOf, type ClockAnchor } from "@rally/engine";
import { watchAnchor } from "./anchor";

// Public endpoint of the anchor. Missing → the app is in local replay at once, without any request.
const STATE_URL = process.env.NEXT_PUBLIC_RALLY_STATE_URL;

export const TICK_MS = 1500;
const PAUSE_MS = 15_000; // local replay only: the shared break comes from the anchor
const REPAINT_MS = 200;
const LAST_SEQUENCE = SEED_EVENTS[SEED_EVENTS.length - 1].sequence;

/** What is left of the break: in seconds, rounded up, and as a share of the whole break. Both 0 outside. */
type Break = { secondsLeft: number; breakShare: number };
const NO_BREAK: Break = { secondsLeft: 0, breakShare: 0 };

/** "loading": the first request for the anchor has no answer yet, and the position means nothing. */
export type Clock = "loading" | "shared" | "local";

// `clock` changes together with the position: no render mixes the local replay and the shared clock.
// `loopStartedAt`: start of the loop in ms, on the clock of the server. Null without the shared clock.
type Position = { clock: Clock; seq: number; cycle: number; paused: boolean; loopStartedAt: number | null } & Break;
const START = { seq: 1, cycle: 1, paused: false, loopStartedAt: null, ...NO_BREAK };

function breakOf(msLeft: number, pauseMs: number): Break {
  const secondsLeft = Math.max(1, Math.ceil(msLeft / 1000)); // never 0:00: the break is over then
  return { secondsLeft, breakShare: Math.min(1, (secondsLeft * 1000) / pauseMs) };
}

/** The time left before loop `cycleIndex + 1`. */
const msToNextLoop = ({ baseStartedAt, lastSequence, tickMs, pauseMs }: ClockAnchor, cycleIndex: number, nowMs: number) =>
  baseStartedAt + cycleIndex * (lastSequence * tickMs + pauseMs) - nowMs;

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
          const left = paused ? breakOf(msToNextLoop(anchor, cycleIndex, now), anchor.pauseMs) : NO_BREAK;
          const next: Position = { clock: "shared", seq, cycle: cycleIndex, paused, loopStartedAt: loopStartOf(anchor, cycleIndex), ...left };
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
      : seq >= LAST_SEQUENCE ? { seq, cycle, paused: true }
      : { seq: seq + 1, cycle, paused };
    const left = next.paused ? breakOf(PAUSE_MS, PAUSE_MS) : NO_BREAK;
    const timer = setTimeout(() => setPosition({ clock, loopStartedAt: null, ...next, ...left }), paused ? PAUSE_MS : TICK_MS);
    if (!paused) return () => clearTimeout(timer);

    const end = performance.now() + PAUSE_MS;
    const countdown = setInterval(() => setPosition((previous) => {
      const counted = { ...previous, ...breakOf(end - performance.now(), PAUSE_MS) };
      return previous.clock !== clock || isSame(previous, counted) ? previous : counted;
    }), REPAINT_MS);
    return () => { clearTimeout(timer); clearInterval(countdown); };
  }, [clock, seq, cycle, paused]);

  return position;
}
