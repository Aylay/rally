"use client";
// useMatchClock — the position of the match. Derived from the shared anchor as soon as it is
// there; until then, a local replay that starts at the first loop.
import { useEffect, useState } from "react";
import { SEED_EVENTS, deriveClock, type ClockAnchor } from "@rally/engine";
import { watchAnchor } from "./anchor";

// Public endpoint of the anchor. Missing → the app stays in local replay, without any request.
const STATE_URL = process.env.NEXT_PUBLIC_RALLY_STATE_URL;

export const TICK_MS = 1500;
const PAUSE_MS = 15_000; // local replay only: the shared break comes from the anchor
const REPAINT_MS = 200;
const LAST_SEQUENCE = SEED_EVENTS[SEED_EVENTS.length - 1].sequence;

/** What is left of the break: in seconds, rounded up, and as a share of the whole break. Both 0 outside. */
type Break = { secondsLeft: number; breakShare: number };
const NO_BREAK: Break = { secondsLeft: 0, breakShare: 0 };

// `synced` changes together with the position: no render mixes the local replay and the shared clock.
type Position = { seq: number; cycle: number; paused: boolean; synced: boolean } & Break;

function breakOf(msLeft: number, pauseMs: number): Break {
  const secondsLeft = Math.max(1, Math.ceil(msLeft / 1000)); // never 0:00: the break is over then
  return { secondsLeft, breakShare: Math.min(1, (secondsLeft * 1000) / pauseMs) };
}

/** The time left before loop `cycleIndex + 1`. */
const msToNextLoop = ({ baseStartedAt, lastSequence, tickMs, pauseMs }: ClockAnchor, cycleIndex: number, nowMs: number) =>
  baseStartedAt + cycleIndex * (lastSequence * tickMs + pauseMs) - nowMs;

const isSame = (a: Position, b: Position) =>
  a.seq === b.seq && a.cycle === b.cycle && a.paused === b.paused && a.synced === b.synced && a.secondsLeft === b.secondsLeft;

export default function useMatchClock() {
  const [position, setPosition] = useState<Position>({ seq: 0, cycle: 1, paused: false, synced: false, ...NO_BREAK });
  const [anchorMissing, setAnchorMissing] = useState(!STATE_URL); // no address, or at least one failure

  // Shared clock: does not OWN the position, it repaints from the time of the server.
  useEffect(() => {
    if (!STATE_URL) return;
    let repaint: ReturnType<typeof setInterval> | undefined;
    const stop = watchAnchor(STATE_URL, {
      onFailure: () => setAnchorMissing(true),
      onAnchor: (anchor) => {
        const offset = anchor.serverNow - Date.now();
        const tick = () => {
          const now = Date.now() + offset;
          const { seq, cycleIndex, paused } = deriveClock(anchor, now);
          const left = paused ? breakOf(msToNextLoop(anchor, cycleIndex, now), anchor.pauseMs) : NO_BREAK;
          const next = { seq, cycle: cycleIndex, paused, synced: true, ...left };
          setPosition((previous) => (isSame(previous, next) ? previous : next));
        };
        tick();
        repaint = setInterval(tick, REPAINT_MS);
      },
    });
    return () => { stop(); clearInterval(repaint); };
  }, []);

  // Local replay: each position arms the next one, until the anchor takes over.
  const { seq, cycle, paused, synced } = position;
  useEffect(() => {
    if (synced) return;
    const next = paused ? { seq: 0, cycle: cycle + 1, paused: false }
      : seq >= LAST_SEQUENCE ? { seq, cycle, paused: true }
      : { seq: seq + 1, cycle, paused };
    const left = next.paused ? breakOf(PAUSE_MS, PAUSE_MS) : NO_BREAK;
    const timer = setTimeout(() => setPosition({ ...next, synced: false, ...left }), paused ? PAUSE_MS : TICK_MS);
    if (!paused) return () => clearTimeout(timer);

    const end = performance.now() + PAUSE_MS;
    const countdown = setInterval(() => setPosition((previous) => {
      const counted = { ...previous, ...breakOf(end - performance.now(), PAUSE_MS) };
      return previous.synced || isSame(previous, counted) ? previous : counted;
    }), REPAINT_MS);
    return () => { clearTimeout(timer); clearInterval(countdown); };
  }, [seq, cycle, paused, synced]);

  return { ...position, isLocalReplay: anchorMissing && !synced };
}
