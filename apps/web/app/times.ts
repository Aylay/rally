// times.ts — the time of a football match, for the visitor and at the ground. The names of the days and of the
// months are ours: those of the browsers differ from one to another.
import { MONTHS, WEEKDAYS } from "./stats";
import { text } from "./texts";

/** A day, "Wed 17 Mar", and a time of that day, "9:30 am". */
type DayTime = { day: string; time: string };

const dayTimeOf = (weekday: number, date: number, month: number, hours: number, minutes: number): DayTime => ({
  day: `${WEEKDAYS[weekday]} ${date} ${MONTHS[month]}`,
  time: `${hours % 12 || 12}:${String(minutes).padStart(2, "0")} ${hours < 12 ? "am" : "pm"}`,
});

/** On the clock of the visitor. */
export function visitorTimeOf(ms: number): DayTime {
  const at = new Date(ms);
  return dayTimeOf(at.getDay(), at.getDate(), at.getMonth(), at.getHours(), at.getMinutes());
}

/** At the ground. Its day is only said when it is not the one of the visitor. */
export function groundTimeOf({ startAt, localTime }: { startAt: number; localTime: string }): string {
  const at = new Date(`${localTime}Z`); // its figures are read as they are, whatever the time zone
  const { day, time } = dayTimeOf(at.getUTCDay(), at.getUTCDate(), at.getUTCMonth(), at.getUTCHours(), at.getUTCMinutes());
  return text("time.ground", { time: day === visitorTimeOf(startAt).day ? time : `${day}, ${time}` });
}
