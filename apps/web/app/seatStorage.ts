// seatStorage.ts — the spots of this browser in the football matches, for every tab. localStorage can be refused, full,
// or hold anything: the page then works without them, and the player does not come back on their own.
import { checkNickname } from "@rally/engine";
import { UUID } from "./playerStorage";

const KEY = "rally.live";
const MAX_SEATS = 5; // matches, the last one joined at the end

export type Seat = { match: string; name: string; token: string };

const isSeat = (value: unknown): value is Seat => {
  const { match, name, token } = (value ?? {}) as Partial<Record<keyof Seat, unknown>>;
  return typeof match === "string" && typeof name === "string" && checkNickname(name).ok && typeof token === "string" && UUID.test(token);
};

function readSeats(): Seat[] {
  try {
    const seats = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(seats) ? seats.filter(isSeat) : [];
  } catch {
    return [];
  }
}
function write(seats: Seat[]) {
  try { localStorage.setItem(KEY, JSON.stringify(seats.slice(-MAX_SEATS))); } catch { /* the page still knows the player */ }
}

export const seatOf = (match: string) => readSeats().find((seat) => seat.match === match) ?? null;
const othersThan = (match: string) => readSeats().filter((seat) => seat.match !== match);
export const saveSeat = ({ match, name, token }: Seat) => write([...othersThan(match), { match, name, token }]);
export const forgetSeat = (match: string) => write(othersThan(match));

/** Another tab has changed the spots. Gives the function that stops listening. */
export function watchSeats(onChange: () => void) {
  const onStorage = ({ key }: StorageEvent) => { if (key === KEY) onChange(); };
  addEventListener("storage", onStorage);
  return () => removeEventListener("storage", onStorage);
}
