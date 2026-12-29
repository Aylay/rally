// football.ts — a football match read from its live source. The source sends a clock and a total,
// never the list of the points: each point and its moment are worked out from the totals.
// The total received is the truth: the plays kept always add up to it. A moment is never made up:
// when it is unknown, the play keeps an interval that contains the true one.

export type Side = "home" | "away";
export type PlayKind = "goal" | "behind";
export type FootballTotals = Record<Side, Record<PlayKind, number>>;
export type FootballPhase = "before" | "playing" | "break" | "extra" | "full";

// `clock`: seconds since the start of the quarter. `null`: after its last known second.
// Quarter 5 is extra time, always with a `null` clock.
export interface MatchTime { quarter: number; clock: number | null }

// `n` starts at 1 and is never used again, even once the play is removed.
export interface Play { n: number; side: Side; kind: PlayKind; from: MatchTime; to: MatchTime; receivedAt: number }

// `clock` is 0 when the current quarter was never followed, and in extra time.
// `lengths`: last known second of each quarter left, `null` when it was not followed.
// `gapFrom`: last known moment before messages were lost, until the next total.
// `isTimeLost`: messages were lost and nothing has told the current quarter since. A total closes
// the gap but may not say it. `hasExtraTime`: false once the source says the match is not a final.
export interface FootballState {
  phase: FootballPhase; quarter: number; clock: number; lengths: (number | null)[];
  totals: FootballTotals; plays: Play[]; nextN: number;
  gapFrom: MatchTime | null; correctedAt: number | null; isConfirmed: boolean;
  isTimeLost: boolean; hasExtraTime: boolean;
}

export type FootballLabel =
  | { kind: "clock"; quarter: number; clock: number }
  | { kind: "break"; quarter: number }
  | { kind: "full" }
  | { kind: "unknown" };

// `label`: `null` when the message says nothing about the clock.
// `totals`: `null` when the message has none, `"refused"` when they cannot be trusted.
// `scored`: the kind of point announced by a `score`.
// `isNotFinal`: the source says that this match is not a final, so it has no extra time.
export interface FootballMessage {
  event: "game" | "score" | "timestr";
  label: FootballLabel | null;
  totals: FootballTotals | "refused" | null;
  scored: PlayKind | null;
  isComplete: boolean;
  isNotFinal: boolean;
}

// The play after the change, or as it was when it is removed.
export interface PlayChange { change: "added" | "corrected" | "removed"; play: Play }
export type FootballNote = "unknown-label" | "inconsistent-total" | "type-mismatch";
export interface FootballUpdate { state: FootballState; changes: PlayChange[]; notes: FootballNote[] }

const SIDES: readonly Side[] = ["home", "away"];
const KINDS: readonly PlayKind[] = ["goal", "behind"];

const LAST_QUARTER = 4;
const EXTRA_TIME = 5;
const MAX_OF_A_KIND = 200; // per side: more than that is not a match, and would create as many plays

const MATCH_START: MatchTime = { quarter: 1, clock: 0 };

const pointsOf = ({ goal, behind }: Record<PlayKind, number>) => 6 * goal + behind;

/** Order of two moments: negative when `a` comes first. `null` is after any second of its quarter. */
export function compareTimes(a: MatchTime, b: MatchTime): number {
  if (a.quarter !== b.quarter) return a.quarter - b.quarter;
  if (a.clock === b.clock) return 0;
  if (a.clock === null) return 1;
  if (b.clock === null) return -1;
  return a.clock - b.clock;
}

const latest = (a: MatchTime, b: MatchTime) => (compareTimes(a, b) >= 0 ? a : b);

/** An empty match. Nothing was followed yet, so a gap is already open from the first second. */
export function createFootballMatch(): FootballState {
  return {
    phase: "before", quarter: 0, clock: 0, lengths: [null, null, null, null],
    totals: { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } },
    plays: [], nextN: 1, gapFrom: MATCH_START, correctedAt: null, isConfirmed: false,
    isTimeLost: true, hasExtraTime: true,
  };
}

// --- Raw messages: `data` comes from outside, nothing in it is taken for granted. ---

const fieldsOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

function readLabel(value: unknown): FootballLabel | null {
  const text = typeof value === "string" ? value.trim() : "";
  if (text === "") return null;
  const clock = /^Q([1-4])\s+(\d{1,2}):(\d{2})$/.exec(text);
  if (clock) return { kind: "clock", quarter: Number(clock[1]), clock: Number(clock[2]) * 60 + Number(clock[3]) };
  switch (text.toLowerCase()) {
    case "quarter time":
    case "1/4 time": return { kind: "break", quarter: 1 };
    case "half time": return { kind: "break", quarter: 2 };
    case "3/4 time": return { kind: "break", quarter: 3 };
    case "full time": return { kind: "full" };
    default: return { kind: "unknown" };
  }
}

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_OF_A_KIND;

function readTotals(value: unknown): FootballTotals | "refused" {
  const fields = fieldsOf(value);
  const readSide = (initial: "h" | "a") => {
    const goal = fields[`${initial}goals`];
    const behind = fields[`${initial}behinds`];
    if (!isCount(goal) || !isCount(behind)) return null;
    return fields[`${initial}score`] === pointsOf({ goal, behind }) ? { goal, behind } : null;
  };
  const home = readSide("h");
  const away = readSide("a");
  return home && away ? { home, away } : "refused";
}

/** A message of the source in a clean form, or `null` for an event of no use. `data`: decoded JSON. */
export function readSourceMessage(event: string, data: unknown): FootballMessage | null {
  if (event !== "game" && event !== "score" && event !== "timestr") return null;
  const fields = fieldsOf(data);
  const isGame = event === "game";
  const { type } = fields;
  return {
    event,
    label: readLabel(fields.timestr),
    totals: event === "timestr" ? null : readTotals(isGame ? fields : fields.score),
    scored: event === "score" && (type === "goal" || type === "behind") ? type : null,
    isComplete: isGame && fields.complete === 100,
    isNotFinal: isGame && fields.is_final === 0,
  };
}

// --- The clock ---

function lastKnownTime({ phase, quarter, clock }: FootballState): MatchTime {
  if (phase === "before") return MATCH_START;
  return { quarter, clock: quarter === EXTRA_TIME ? null : clock };
}

/** A connection was just lost: points may be scored unseen from the last known moment. */
export function openGap(state: FootballState): FootballState {
  if (state.gapFrom && state.isTimeLost) return state;
  return { ...state, gapFrom: state.gapFrom ?? lastKnownTime(state), isTimeLost: true };
}

const withLength = (lengths: (number | null)[], quarter: number, length: number | null) =>
  lengths.map((known, i) => (i === quarter - 1 ? length : known));

/** Changes phase or quarter. The quarter left keeps its last second, the one played has none yet. */
function moveTo(state: FootballState, phase: FootballPhase, quarter: number, clock: number): FootballState {
  let { lengths } = state;
  if (state.phase === "playing") lengths = withLength(lengths, state.quarter, state.clock);
  if (phase === "playing") lengths = withLength(lengths, quarter, null);
  return { ...state, phase, quarter, clock, lengths };
}

/** Follows a label. `canGoBack`: the same message lowers the score, so the clock may go back. */
function followLabel(state: FootballState, label: FootballLabel | null, canGoBack: boolean): FootballState {
  const { phase, quarter, clock } = state;
  if (!label) return state;

  if (label.kind === "unknown") {
    if (phase === "before" || phase === "extra" || (phase === "full" && state.isConfirmed)) return state;
    if (quarter >= LAST_QUARTER && state.hasExtraTime) return moveTo(state, "extra", EXTRA_TIME, 0);
    return phase === "playing" ? moveTo(state, "break", quarter, clock) : state;
  }

  if (phase === "full") return state;
  if (label.kind === "full") {
    return moveTo(state, "full", Math.max(quarter, LAST_QUARTER), quarter === LAST_QUARTER ? clock : 0);
  }

  if (label.quarter < quarter) return state;
  if (label.kind === "break") {
    if (label.quarter > quarter) return moveTo(state, "break", label.quarter, 0);
    return phase === "playing" ? moveTo(state, "break", quarter, clock) : state;
  }

  if (label.quarter > quarter) return moveTo(state, "playing", label.quarter, label.clock);
  if (label.clock > clock) return moveTo(state, "playing", quarter, label.clock);
  return phase === "playing" && canGoBack ? { ...state, clock: label.clock } : state;
}

/**
 * The fourth quarter goes on although an unknown label had been taken for extra time: whatever was
 * placed in extra time goes back between the last second known before the stop and `label`.
 * Returns the state before that label is followed, and the plays repaired.
 */
function reopenLastQuarter(state: FootballState, label: FootballLabel | null): { state: FootballState; repaired: Play[] } {
  const last = state.lengths[LAST_QUARTER - 1] ?? 0;
  if (state.phase !== "extra" || label?.kind !== "clock" || label.quarter !== LAST_QUARTER || label.clock <= last) {
    return { state, repaired: [] };
  }
  const isExtra = (time: MatchTime) => time.quarter === EXTRA_TIME;
  const before: MatchTime = { quarter: LAST_QUARTER, clock: last };
  const after: MatchTime = { quarter: LAST_QUARTER, clock: label.clock };
  const repaired: Play[] = [];
  const plays = state.plays.map((play) => {
    if (!isExtra(play.from) && !isExtra(play.to)) return play;
    const fixed = { ...play, from: isExtra(play.from) ? before : play.from, to: isExtra(play.to) ? after : play.to };
    repaired.push(fixed);
    return fixed;
  });
  const gapFrom = state.gapFrom && isExtra(state.gapFrom) ? before : state.gapFrom;
  return { state: { ...moveTo(state, "playing", LAST_QUARTER, last), plays, gapFrom }, repaired };
}

// --- The total ---

/** Moment of a message, once its label is followed. Without a clock, the latest it can be. */
function momentOf({ label }: FootballMessage, { phase, quarter, isTimeLost, hasExtraTime }: FootballState): MatchTime {
  if (label?.kind === "clock") return { quarter: label.quarter, clock: label.clock };
  // The current quarter may be over without a word: only the end of the match is certain.
  if (!label || phase === "before" || isTimeLost) {
    return { quarter: Math.max(quarter, hasExtraTime ? EXTRA_TIME : LAST_QUARTER), clock: null };
  }
  return { quarter, clock: null };
}

/** Applies a message. `receivedAt` is only copied, never compared. `state` is left untouched. */
export function applyMessage(state: FootballState, message: FootballMessage, receivedAt: number): FootballUpdate {
  const { label, totals } = message;
  // The whole message is ignored, but a point may have been scored there.
  if (totals === "refused") return { state: openGap(state), changes: [], notes: ["inconsistent-total"] };

  const notes: FootballNote[] = label?.kind === "unknown" ? ["unknown-label"] : [];
  const { state: before, repaired } = reopenLastQuarter(
    message.isNotFinal && state.hasExtraTime ? { ...state, hasExtraTime: false } : state,
    label,
  );
  // By number: one entry per play, even when it is repaired then corrected by the same message.
  const changes = new Map(repaired.map((play): [number, PlayChange] => [play.n, { change: "corrected", play }]));

  const isLowered = totals !== null && SIDES.some((side) => pointsOf(totals[side]) < pointsOf(before.totals[side]));
  let next = followLabel(before, label, isLowered);
  if (next.isTimeLost && (label?.kind === "clock" || label?.kind === "break")) next = { ...next, isTimeLost: false };
  if (message.isComplete) next = { ...followLabel(next, { kind: "full" }, false), isConfirmed: true };
  if (!totals) return { state: next, changes: [...changes.values()], notes };

  const { gapFrom } = before;
  const moment = momentOf(message, next);
  const plays = [...before.plays];
  const added: { side: Side; kind: PlayKind }[] = [];
  let lostCount = 0;

  const lastIndexOf = (side: Side, kind: PlayKind) => {
    let index = plays.length - 1;
    while (plays[index].side !== side || plays[index].kind !== kind) index--;
    return index;
  };

  for (const side of SIDES) {
    const delta = {
      goal: totals[side].goal - before.totals[side].goal,
      behind: totals[side].behind - before.totals[side].behind,
    };
    for (const kind of KINDS) {
      const other = kind === "goal" ? "behind" : "goal";
      for (; delta[kind] < 0; delta[kind]++) {
        lostCount++;
        const index = lastIndexOf(side, kind);
        const play = plays[index];
        if (delta[other] > 0) {
          delta[other]--;
          // During a gap, the play may also have been removed, then followed by another one.
          const to = gapFrom ? latest(play.to, moment) : play.to;
          plays[index] = { ...play, kind: other, to };
          changes.set(play.n, { change: "corrected", play: plays[index] });
        } else {
          plays.splice(index, 1);
          changes.set(play.n, { change: "removed", play });
        }
      }
    }
    for (const kind of KINDS) for (let i = 0; i < delta[kind]; i++) added.push({ side, kind });
  }

  const isSinglePoint = added.length === 1 && lostCount === 0;
  const isExact = isSinglePoint && !gapFrom && label?.kind === "clock";
  const known = isExact ? moment : gapFrom ?? lastKnownTime(before);
  const [from, to] = compareTimes(known, moment) <= 0 ? [known, moment] : [moment, known];
  let { nextN } = before;
  for (const { side, kind } of added) {
    const play: Play = { n: nextN++, side, kind, from, to, receivedAt };
    plays.push(play);
    changes.set(play.n, { change: "added", play });
  }

  const isChanged = added.length > 0 || lostCount > 0;
  if (message.event === "score" && isChanged && !(isSinglePoint && added[0].kind === message.scored)) {
    notes.push("type-mismatch");
  }

  return {
    state: {
      ...next, totals, plays, nextN, gapFrom: null,
      correctedAt: lostCount > 0 ? receivedAt : before.correctedAt,
    },
    changes: [...changes.values()],
    notes,
  };
}
