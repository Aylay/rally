// football-script.ts — a made-up football match that sends the same messages as the live source.
// Everything is drawn from the seed: same seed → same match.
import { makeRng } from "./bots";
import type { FootballTotals, MatchTime, PlayKind, Side } from "./football";

interface SourceTotals {
  hscore: number; hgoals: number; hbehinds: number;
  ascore: number; agoals: number; abehinds: number;
}

// `at`: in ms since the start of the match.
export type ScriptMessage =
  | { at: number; event: "game"; data: SourceTotals & { complete: number; is_final: 0; timestr: string | null } }
  | { at: number; event: "timestr"; data: { gameid: number; timestr: string } }
  | { at: number; event: "score"; data: { gameid: number; type: PlayKind; side: "hteam" | "ateam"; timestr: string; score: SourceTotals } };

export interface ScriptPlay { side: Side; kind: PlayKind; time: MatchTime }

const GAME_ID = 1;

// In seconds, both bounds included. Only literals here: a bundle that does not call scriptMatch
// would keep a computed value.
const QUARTER_LENGTH = [1560, 2040] as const; // 26 to 34 minutes
const TICK_GAP = [8, 15] as const;
const CORRECTION_DELAY = [3, 15] as const;
// Longer than a correction delay: a correction is always about the last point.
const POINT_GAP = [20, 280] as const;
const BREAKS = [390, 1200, 390];
const CONFIRMATION_DELAY = 60;

const GOAL_SHARE = 0.54;
const END_LABELS = ["Quarter Time", "Half Time", "3/4 Time", "Full Time"];

const labelOf = (quarter: number, clock: number) =>
  `Q${quarter} ${String(Math.floor(clock / 60)).padStart(2)}:${String(clock % 60).padStart(2, "0")}`;

const sourceTotalsOf = ({ home, away }: FootballTotals): SourceTotals => ({
  hscore: 6 * home.goal + home.behind, hgoals: home.goal, hbehinds: home.behind,
  ascore: 6 * away.goal + away.behind, agoals: away.goal, abehinds: away.behind,
});

/**
 * A whole match. `messages`: what the source would send. `plays`: the truth, every point that
 * stands at the end with its exact moment. `corrections`: share of the points corrected.
 */
export function scriptMatch(seed: string, { corrections = 0 }: { corrections?: number } = {}): {
  messages: ScriptMessage[]; plays: ScriptPlay[];
} {
  const rng = makeRng(seed);
  const between = ([min, max]: readonly [number, number]) => min + Math.floor(rng() * (max - min + 1));

  const totals: FootballTotals = { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } };
  const plays: ScriptPlay[] = [];
  const messages: ScriptMessage[] = [
    { at: 0, event: "game", data: { ...sourceTotalsOf(totals), complete: 0, is_final: 0, timestr: null } },
  ];

  let start = 0; // of the quarter, in seconds since the start of the match
  END_LABELS.forEach((endLabel, i) => {
    const quarter = i + 1;
    const length = between(QUARTER_LENGTH);
    const sent: ScriptMessage[] = [];
    const atOf = (clock: number) => (start + clock) * 1000;

    for (let clock = between(TICK_GAP); clock < length; clock += between(TICK_GAP)) {
      sent.push({ at: atOf(clock), event: "timestr", data: { gameid: GAME_ID, timestr: labelOf(quarter, clock) } });
    }
    sent.push({ at: atOf(length), event: "timestr", data: { gameid: GAME_ID, timestr: endLabel } });

    for (let clock = between(POINT_GAP); clock < length; clock += between(POINT_GAP)) {
      const side: Side = rng() < 0.5 ? "home" : "away";
      const kind: PlayKind = rng() < GOAL_SHARE ? "goal" : "behind";
      const sendScore = (at: number) => sent.push({
        at: atOf(at),
        event: "score",
        data: {
          gameid: GAME_ID, type: kind, side: side === "home" ? "hteam" : "ateam",
          timestr: at < length ? labelOf(quarter, at) : endLabel,
          score: sourceTotalsOf(totals),
        },
      });
      const time: MatchTime = { quarter, clock };

      totals[side][kind]++;
      sendScore(clock);
      if (rng() >= corrections) {
        plays.push({ side, kind, time });
        continue;
      }
      const correctedAt = clock + between(CORRECTION_DELAY);
      totals[side][kind]--;
      if (rng() < 0.5) {
        const other = kind === "goal" ? "behind" : "goal";
        totals[side][other]++;
        plays.push({ side, kind: other, time });
      }
      sendScore(correctedAt);
    }

    messages.push(...sent.sort((a, b) => a.at - b.at));
    start += length + (BREAKS[i] ?? CONFIRMATION_DELAY);
  });

  messages.push({
    at: start * 1000,
    event: "game",
    data: { ...sourceTotalsOf(totals), complete: 100, is_final: 0, timestr: "Full Time" },
  });
  return { messages, plays };
}

/** Rough progress of the match in percent. Only the last `game` of the source says 100. */
function progressOf(label: string | null): number {
  if (label === null) return 0;
  const ended = END_LABELS.indexOf(label);
  if (ended >= 0) return Math.min(99, 25 * (ended + 1));
  const [, quarter, minutes] = /^Q(\d) +(\d+):/.exec(label) ?? [];
  return 25 * (Number(quarter) - 1) + Math.min(24, Math.floor((25 * Number(minutes)) / 34));
}

/**
 * The same messages with a lost connection: `count` messages from index `first` are replaced by a
 * single `null`, then by the `game` sent on reconnection, with the total and the clock of that
 * moment. The `null` is where to call openGap. `messages` is left untouched.
 */
export function cutScript(messages: readonly ScriptMessage[], first: number, count: number): (ScriptMessage | null)[] {
  const sent = messages.slice(0, first + count);
  let totals = sourceTotalsOf({ home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } });
  let isComplete = false;
  for (const message of sent) {
    if (message.event === "timestr") continue;
    const { hscore, hgoals, hbehinds, ascore, agoals, abehinds } = message.event === "game" ? message.data : message.data.score;
    totals = { hscore, hgoals, hbehinds, ascore, agoals, abehinds };
    isComplete = message.event === "game" && message.data.complete === 100;
  }
  const last = sent.at(-1);
  const timestr = last?.data.timestr ?? null;
  const game: ScriptMessage = {
    at: last?.at ?? 0,
    event: "game",
    data: { ...totals, complete: isComplete ? 100 : progressOf(timestr), is_final: 0, timestr },
  };
  return [...messages.slice(0, first), null, game, ...messages.slice(first + count)];
}
