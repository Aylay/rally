// The room, the guard, the listeners and the public address with a source of real matches that the test controls: its
// calendar, its stream and the address of a single match. Each match follows a script of the engine.
import { scriptMatch } from "../../../packages/engine/src/index.ts";
import { gameOf } from "../src/live/made-up.mjs";
import { createMadeUpSource } from "../src/live/listen/made-up-source.mjs";
import { createRoomWorld } from "./live-room-world.mjs";
import { SEASON, entry } from "./live-world.mjs";

const encoder = new TextEncoder();
const NO_SCORE = { hscore: 0, hgoals: 0, hbehinds: 0, ascore: 0, agoals: 0, abehinds: 0 };

/**
 * `matches`: `[{ id, startAt, script }]`. The test changes `startAt`, when the source says that the match starts. With
 * `stopsAt`, the source says nothing more of the match from that time on, and never confirms it. With `isHeld`, it does
 * not start, even after its time.
 */
export function createSourceWorld({ matches, ...options }) {
  const world = createRoomWorld(options);
  const calls = []; // { at, kind, id }: `kind` is "calendar", "game" or "stream"
  world.calls = calls;
  world.matches = matches;
  const process = { timers: 0 };
  const wait = world.waitFor(process);

  const isWaiting = ({ startAt, isHeld }) => isHeld || world.now < startAt;
  const gameNow = (match) => {
    const { id, startAt, script, stopsAt = Infinity } = match;
    const at = Math.min(world.now, stopsAt);
    return isWaiting(match) ? { ...entry(id, startAt), ...NO_SCORE } : { ...entry(id, startAt), ...gameOf({ script, speed: 1, corrections: 0 }, startAt, at) };
  };
  /** Before its start, a match only has its lines. It is opened again when the source changes its time. */
  async function* streamOf(match, signal) {
    const { startAt, script, id } = match;
    if (isWaiting(match)) {
      yield encoder.encode(`event: game\ndata: ${JSON.stringify(gameNow(match))}\n\n`);
      while (!signal.aborted && match.startAt === startAt && isWaiting(match)) {
        await wait(match.isHeld ? 10_000 : Math.min(10_000, startAt - world.now), signal);
        yield encoder.encode(":\n");
      }
      if (signal.aborted) return;
      if (match.startAt !== startAt) return yield* streamOf(match, signal);
    }
    const { body } = await createMadeUpSource({ id, startAt, script: { script, speed: 1, corrections: 0 }, now: () => world.now, wait })("", { signal });
    for await (const chunk of body) yield world.now >= (match.stopsAt ?? Infinity) ? encoder.encode(":\n") : chunk;
  }
  world.fetch = async (url, { signal }) => {
    const id = Number(/(\d+)$/.exec(url)?.[1]);
    const kind = url.includes("calendar") ? "calendar" : url.includes("game=") ? "game" : "stream";
    calls.push({ at: world.now, kind, ...(kind !== "calendar" && { id }) });
    if (kind === "calendar") return Response.json({ games: matches.map(gameNow).filter(({ complete }) => complete < 100) });
    const match = matches.find((one) => one.id === id);
    if (kind === "game") return Response.json({ games: [gameNow(match)] });
    return { ok: true, status: 200, body: streamOf(match, signal) };
  };
  world.live = (id) => world.item(SEASON, `live#${id}`);
  world.match = (id) => world.item(SEASON, `match#${id}`);
  world.callsOf = (kind, id) => calls.filter((call) => call.kind === kind && call.id === id).map(({ at }) => at);
  /** Reads the calendar until its matches are known, then starts the guard every minute. */
  world.begin = async () => {
    await world.finish(world.guard());
    world.at(world.now + 60_000, world.startGuards);
  };
  return world;
}

/** The totals of a script at its end. */
export function totalsOfScript(script) {
  const totals = { home: { goal: 0, behind: 0 }, away: { goal: 0, behind: 0 } };
  for (const { side, kind } of scriptMatch(String(script)).plays) totals[side][kind] += 1;
  return totals;
}
/** How long the match of a script lasts, in ms. */
export const lengthOf = (script) => scriptMatch(String(script)).messages.at(-1).at;
