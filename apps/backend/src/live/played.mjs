// The match as its listener wrote it, for everyone who reads it: the public address and the room.
import { estimateTime } from "../../../../packages/engine/src/index.ts";
import { read } from "../ws/store.mjs";
import { keyOf, liveKey, readPlays } from "./matches.mjs";

const MAX_TRIES = 3;
const SILENCE_MS = 120_000; // without a word of the source, the score is on hold

/** Whether nothing says any more where the match is. A break may be silent. */
export const isOnHold = ({ phase }, sourceAt, now) => phase === "playing" && now - sourceAt > SILENCE_MS;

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
 * Undefined until a listener has written it. Without `needsPlays(live)`, the plays are not read.
 */
export async function readPlayed({ send, matchesTable, playsTable, matchId, needsPlays = () => true }) {
  const getLive = async () => {
    const live = await readLive(send, matchesTable, matchId);
    return live?.state && { rev: live.rev, state: JSON.parse(live.state), closed: JSON.parse(live.closed), sourceAt: live.sourceAt };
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
