"use client";
// useFeed — the match on screen, from the messages that the page knows (feed.ts) and the clock.
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createFeed, firstFeedOf } from "./feed";
import { changesScore, matchOf } from "./match";
import { roundOf } from "./store";
import type { Position } from "./useMatchClock";

// What a visitor does. Not "scroll": the browser also scrolls on its own, when something changes above.
const GESTURES = ["click", "pointerdown", "pointermove", "keydown", "wheel", "touchmove"] as const;

export type FeedStore = ReturnType<typeof createFeed>;

export default function useFeed({ clock, cycle, seq, paused, timing, elapsedMs, readAt, isFeedOn }: Position) {
  const [feed] = useState(createFeed);
  const state = useSyncExternalStore(feed.subscribe, feed.get, feed.get);
  const round = roundOf(clock, cycle);

  useEffect(() => {
    feed.setPosition({ round, cycle, timing, elapsedMs, readAt, isFeedOn });
  }, [feed, round, cycle, seq, paused, timing, elapsedMs, readAt, isFeedOn]);

  useEffect(() => () => feed.stop(), [feed]);

  useEffect(() => {
    if (clock !== "shared" || !isFeedOn) return;
    const onReturn = () => { if (!document.hidden) feed.touched(); };
    for (const gesture of GESTURES) document.addEventListener(gesture, feed.touched, { passive: true, capture: true });
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      for (const gesture of GESTURES) document.removeEventListener(gesture, feed.touched, { capture: true });
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [feed, clock, isFeedOn]);

  // The first render of a loop already has the right messages: the store only knows of it afterwards.
  const { isOn, messages, received, recent } = state.round === round ? state
    : firstFeedOf({ round, cycle, timing, elapsedMs, readAt, isFeedOn }, state.isOff);
  const match = useMemo(() => matchOf(messages, seq, timing, isOn), [messages, seq, timing, isOn]);
  return { feed, messages, received, match, isOn, isScoreCorrected: changesScore(recent, messages, seq) };
}
