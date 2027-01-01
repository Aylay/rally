// useFootballLine.ts — the lead over time of the football match on the home page. Its points need a read of their
// own: on a wide screen only, once when the match appears, then only when its totals have changed.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { FootballTotals } from "@rally/engine";
import { footballLineOf, movedTo, type LeadLine } from "./footballLine";
import { readPlays } from "./live";
import type { LiveMatch } from "./liveAnswers";

const WIDE = "(min-width: 900px)"; // as in the stylesheet

const watchWidth = (onChange: () => void) => {
  const query = matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};

const totalsKeyOf = ({ home, away }: FootballTotals) => [home.goal, home.behind, away.goal, away.behind].join();

/** `match`: null when it has no line. Gives null, a flat line, until its points are known. */
export default function useFootballLine(match: LiveMatch | null): LeadLine | null {
  const isWide = useSyncExternalStore(watchWidth, () => matchMedia(WIDE).matches, () => false);
  const [known, setKnown] = useState<{ id: string } & Awaited<ReturnType<typeof readPlays>> | null>(null);
  const lastRead = useRef<string | null>(null);

  const score = match?.score ?? null, id = match?.id, slug = match?.slug;
  const key = score && `${id} ${totalsKeyOf(score.totals)}`;
  useEffect(() => {
    if (!isWide || !key || !id || !slug || lastRead.current === key) return;
    const controller = new AbortController();
    let isDone = false;
    lastRead.current = key;
    readPlays(slug, controller.signal).catch(() => null).then((plays) => {
      if (controller.signal.aborted) return;
      isDone = true;
      if (plays) setKnown({ id, ...plays }); // otherwise the last line stays
    });
    return () => {
      controller.abort();
      if (!isDone) lastRead.current = null;
    };
  }, [isWide, key, id, slug]);

  if (!score || !known || known.id !== id) return null;
  // The match goes on between two points. With other totals, a point is missing: the line stays where it is.
  const state = totalsKeyOf(known.state.totals) === totalsKeyOf(score.totals) ? movedTo(known.state, score) : known.state;
  if (state !== known.state) setKnown({ ...known, state });
  return footballLineOf(state, known.plays);
}
