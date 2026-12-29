// log.ts — the log of the feed: one line for each message that the page knows in this loop. Everything is DERIVED from
// the known messages and from those received. A message that the page has completed is never shown as received.
import { PREDICTIONS, feedIdOf, sequenceStartOf, type ClockTiming, type FeedMessage } from "@rally/engine";
import type { ReceivedMessage } from "./messages";
import { shortOf } from "./outcome";
import { playTextOf } from "./playText";
import { teamOf, type TeamId } from "./teams";
import { text } from "./texts";

const LATE_MS = 2_000; // from there on, a delay is worth a word

/** What happened to a message, in the order of the words. "filled": never received, and nothing else is said of it. */
export type Fate = "correction" | "late" | "caughtUp" | "repeated" | "corrected" | "filled";

export type LogLine = {
  id: string;
  /** The clock of the match. null for an official result, which has none. */
  time: { period: number; clock: string } | null;
  /** Of a basket only. */
  team: TeamId | null;
  text: string;
  /** In ms since the start of the loop. `at`: null if the message was never received. */
  due: number;
  at: number | null;
  /** How many times it was received. */
  count: number;
  /** None for a message received once, on time, and right. */
  fates: Fate[];
  /** A higher version of the same event is known. */
  isReplaced: boolean;
};

type Source = {
  messages: FeedMessage[];                        // known: received or completed, each one once
  received: ReadonlyMap<string, ReceivedMessage>; // by id
  timing: ClockTiming;
  startedAt: number;                              // the start of the loop, on the clock of the server
};

function wordsOf(message: FeedMessage): string {
  if (message.kind === "official") {
    const prediction = PREDICTIONS.find((p) => p.resolveAtSequence === message.through);
    return text("log.official", { short: prediction ? shortOf(prediction) : "" });
  }
  const { type, period, descriptionEn } = message.event;
  switch (type) {
    case "game_start": return text("log.tipOff");
    case "game_end": return text("log.fullTime");
    case "period_start": return text("log.start", { period });
    case "period_end": return text("log.end", { period });
    default: return playTextOf(descriptionEn ?? "");
  }
}

function lineOf(message: FeedMessage, { messages, received, timing, startedAt }: Source): LogLine {
  const id = feedIdOf(message), got = received.get(id);
  const event = message.kind === "event" ? message.event : null, rev = message.kind === "event" ? message.rev : 0;
  const due = event && rev === 1 ? sequenceStartOf(timing, event.sequence) : message.at;
  const at = got ? got.receivedAt - startedAt : null, count = got?.count ?? 0;
  const isReplaced = event !== null
    && messages.some((other) => other.kind === "event" && other.event.sequence === event.sequence && other.rev > rev);
  const fates: [Fate, boolean][] = [
    ["correction", rev > 1],
    ["late", rev === 1 && message.at - due >= LATE_MS],
    ["caughtUp", at !== null && at - message.at >= LATE_MS],
    ["repeated", count > 1],
    ["corrected", isReplaced],
  ];
  return {
    id, time: event && { period: event.period, clock: event.gameClock }, team: teamOf(event?.teamId), text: wordsOf(message), due, at, count,
    fates: at === null ? ["filled"] : fates.filter(([, isTrue]) => isTrue).map(([fate]) => fate), isReplaced,
  };
}

/** The latest first: by time of arrival, or planned time if the page has completed the message, then by id. */
export function linesOf(source: Source): LogLine[] {
  const lines = source.messages.map((message) => ({ line: lineOf(message, source), plannedAt: message.at }));
  const timeOf = ({ line, plannedAt }: (typeof lines)[number]) => line.at ?? plannedAt;
  return lines.sort((a, b) => timeOf(b) - timeOf(a) || (a.line.id < b.line.id ? 1 : -1)).map(({ line }) => line);
}

const fateText = (fate: Fate, count: number) => {
  switch (fate) {
    case "correction": return text("log.correction");
    case "late": return text("log.late");
    case "caughtUp": return text("log.caughtUp");
    case "repeated": return count === 2 ? text("log.twice") : text("log.times", { count });
    case "corrected": return text("log.corrected");
    case "filled": return text("log.filled");
  }
};

/** `Correction, received twice`: only the first one keeps its capital. */
export const fatesTextOf = ({ fates, count }: LogLine) => (fates.length === 0 ? text("log.received")
  : fates.map((fate) => fateText(fate, count)).map((words, i) => (i === 0 ? words : words[0].toLowerCase() + words.slice(1))).join(", "));

const secondsOf = (ms: number) => (ms / 1000).toFixed(1);

/** `Due 43.5, received 43.9`, in seconds since the start of the loop. */
export const timesTextOf = ({ due, at }: LogLine) =>
  [text("log.due", { time: secondsOf(due) }), ...(at === null ? [] : [text("log.at", { time: secondsOf(at) })])].join(", ");

/** What the title says of the loop. A counter at zero says nothing. */
export function countsTextOf(lines: LogLine[]): string {
  const received = lines.filter((line) => line.at !== null);
  if (received.length === 0) return text("log.none");
  const countOf = (fate: Fate) => lines.filter(({ fates }) => fates.includes(fate)).length;
  const duplicates = received.reduce((sum, { count }) => sum + count - 1, 0);
  return ([
    ["log.count.received", received.length],
    ["log.count.late", countOf("late")],
    [duplicates === 1 ? "log.count.duplicate" : "log.count.duplicates", duplicates],
    ["log.count.corrected", countOf("correction")],
    ["log.count.filled", countOf("filled")],
  ] as const).filter(([, count]) => count > 0).map(([id, count]) => text(id, { count })).join(", ");
}
