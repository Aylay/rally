"use client";
// useMatchClock — the position of the match. Derived from the shared anchor as soon as it is
// there; until then, a local replay that starts at the first loop.
import { useEffect, useState } from "react";
import { SEED_EVENTS, deriveClock } from "@rally/engine";
import { watchAnchor } from "./anchor";

// Public endpoint of the anchor. Missing → the app stays in local replay, without any request.
const STATE_URL = process.env.NEXT_PUBLIC_RALLY_STATE_URL;

export const TICK_MS = 1500;
const PAUSE_MS = 15_000; // local replay only: the shared break comes from the anchor
const REPAINT_MS = 200;
const LAST_SEQUENCE = SEED_EVENTS[SEED_EVENTS.length - 1].sequence;

// `synced` changes together with the position: no render mixes the local replay and the shared clock.
type Position = { seq: number; cycle: number; paused: boolean; synced: boolean };

const isSame = (a: Position, b: Position) =>
  a.seq === b.seq && a.cycle === b.cycle && a.paused === b.paused && a.synced === b.synced;

export default function useMatchClock() {
  const [position, setPosition] = useState<Position>({ seq: 0, cycle: 1, paused: false, synced: false });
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
          const { seq, cycleIndex, paused } = deriveClock(anchor, Date.now() + offset);
          const next = { seq, cycle: cycleIndex, paused, synced: true };
          setPosition((previous) => (isSame(previous, next) ? previous : next));
        };
        tick();
        repaint = setInterval(tick, REPAINT_MS);
      },
    });
    return () => { stop(); clearInterval(repaint); };
  }, []);

  // Local replay: each position arms the next one, until the anchor takes over.
  useEffect(() => {
    if (position.synced) return;
    const { seq, cycle, paused } = position;
    const next = paused ? { seq: 0, cycle: cycle + 1, paused: false, synced: false }
      : seq >= LAST_SEQUENCE ? { ...position, paused: true }
      : { ...position, seq: seq + 1 };
    const timer = setTimeout(() => setPosition(next), paused ? PAUSE_MS : TICK_MS);
    return () => clearTimeout(timer);
  }, [position]);

  return { ...position, isLocalReplay: anchorMissing && !position.synced };
}
