// The match as its listener wrote it, for everyone who reads it: the public address and the room.
import { estimateTime } from "../../../../packages/engine/src/index.ts";
import { read } from "../ws/store.mjs";
import { keyOf, liveKey, readPlays } from "./matches.mjs";

const MAX_TRIES = 3;
const SILENCE_MS = 120_000; // without a message during play
const DEAF_MS = 60_000;     // without anything from the source, which sends a line every 10 seconds even in a break

/**
 * Whether nobody knows any more where the match is: the score is on hold, and no pick is accepted. `sourceAt`: the
 * last message of the match. `heardAt`: the last sign of the source, whatever it is, missing until the first one.
 */
export function isOnHold({ phase, startAt, sourceAt, heardAt }, now) {
  if (phase === "full" || (phase === "before" && now <= startAt)) return false;
  if (phase === "playing" && now - sourceAt > SILENCE_MS) return true;
  return typeof heardAt !== "number" || now - heardAt > DEAF_MS;
}

/** The moment that the match has reached at `now`. During play, the time that has passed since the last clock counts. */
export const momentAt = (state, clockAt, now, speed) => estimateTime(state, Math.max(0, now - clockAt) * speed);

/** The live item of a match as it is now, or undefined. Its fields are those of the table. */
export async function readLive(send, matchesTable, matchId) {
  const [season, id] = matchId.split("-");
  const { Item } = await send("GetItem", { TableName: matchesTable, Key: keyOf(season, liveKey(id)), ConsistentRead: true });
  return read(Item);
}

/**
 * The score and its plays, which must go together: both are read again if the match was written in the meantime.
 * Undefined until a listener has written it. Without `needsPlays(live)`, the plays are not read. `isAbandoned`: the
 * source never gave its end.
 */
export async function readPlayed({ send, matchesTable, playsTable, matchId, needsPlays = () => true }) {
  const getLive = async () => {
    const live = await readLive(send, matchesTable, matchId);
    if (!live?.state) return undefined;
    const { rev, state, closed, sourceAt, heardAt, abandonedAt } = live;
    return { rev, state: JSON.parse(state), closed: JSON.parse(closed), sourceAt, heardAt, isAbandoned: abandonedAt !== undefined };
  };
  let live = await getLive();
  if (!live || !needsPlays(live)) return live;
  for (let i = 0; i < MAX_TRIES; i++) {
    const plays = await readPlays(send, playsTable, matchId);
    const before = live;
    live = await getLive();
    if (live.rev === before.rev) return { ...live, plays };
  }
  throw new Error("match-changing");
}
