// stats.ts — the daily numbers of the campaign: how they are read, checked and added up.
import { useEffect, useState } from "react";

// Public endpoint of the numbers. Only the page of the campaign calls it.
const STATS_URL = process.env.NEXT_PUBLIC_RALLY_STATS_URL;
const TIMEOUT_MS = 8_000;
const COUNTS = ["views", "players", "entries", "correct"] as const;
const DAYS_SHOWN = 30;

type Counts = Record<(typeof COUNTS)[number], number>;
export type Day = Counts & { day: string }; // in UTC, such as "2027-01-07"
export type Stats = { total: Counts; days: Day[] }; // the latest day first
/** Null: no day has any number yet. */
export type StatsState = "loading" | "error" | Stats | null;

export const isDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value); // 30 February would become 2 March
};
const isDay = (value: Partial<Day> | null): value is Day =>
  isDate(value?.day) && COUNTS.every((name) => Number.isSafeInteger(value[name]) && value[name]! >= 0);

/** The numbers to show. The totals cover every day, the list only the latest ones. An unreadable answer is an error. */
export function statsOf(body: unknown): Stats | null {
  const received = (body as { days?: unknown } | null)?.days;
  if (!Array.isArray(received) || !received.every(isDay)) throw new Error("Stats: unreadable answer");
  const days = received.filter((day) => COUNTS.some((name) => day[name] > 0)).sort((a, b) => (a.day < b.day ? 1 : -1));
  if (days.length === 0) return null;
  const sumOf = (name: keyof Counts) => days.reduce((sum, day) => sum + day[name], 0);
  return {
    total: { views: sumOf("views"), players: sumOf("players"), entries: sumOf("entries"), correct: sumOf("correct") },
    days: days.slice(0, DAYS_SHOWN),
  };
}

/** `part` out of `whole`, rounded to a whole percentage. Null when there is nothing to divide by. */
export const rateOf = (part: number, whole: number) => (whole === 0 ? null : `${Math.round((part * 100) / whole)}%`);

/** 1,234 */
export const numberOf = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ",");

// Not the short names of the browsers: they differ from one to another, such as "Sep" and "Sept".
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Thu 7 Jan 2027 */
export function dateOf(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** Reads the numbers once, when the page loads. */
export function useStats(): StatsState {
  const [state, setState] = useState<StatsState>(STATS_URL ? "loading" : "error");
  useEffect(() => {
    if (!STATS_URL) return;
    let isStopped = false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS); // covers the body as well as the headers
    async function read(url: string) {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) throw new Error(`Stats: status ${response.status}`);
      return statsOf(await response.json());
    }
    read(STATS_URL).catch(() => "error" as const).then((next) => {
      clearTimeout(timeout);
      if (!isStopped) setState(next);
    });
    return () => {
      isStopped = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  return state;
}
