// Replaces `fetch` for a made-up match: the same stream as the source, without leaving the machine.
// The place in the match only depends on the time: two listeners see the same match.
import { cutScript } from "../../../../../packages/engine/src/index.ts";
import { messagesOf } from "../made-up.mjs";

const PING_MS = 10_000;
const encoder = new TextEncoder();

/** `id`: the identifier of the match that was started, which replaces the one of the script. */
export function createMadeUpSource({ id, startAt, script, now, wait }) {
  const messages = messagesOf(script);
  const dueAt = ({ at }) => startAt + at / script.speed;
  const [outageStart, outageLength] = script.outage ?? [0, 0]; // in real seconds
  const cutAt = startAt + outageStart * 1000;
  const backAt = cutAt + outageLength * 1000;

  const encode = ({ event, data }) => encoder.encode(
    `event: ${event}\ndata: ${JSON.stringify(event === "game" ? { id, ...data } : { ...data, gameid: id })}\n\n`,
  );

  async function* stream(openedAt, signal) {
    const sent = messages.filter((message) => dueAt(message) <= openedAt).length;
    const [, game, ...next] = cutScript(messages, 0, sent);
    yield encode(game);
    const endAt = openedAt < cutAt && cutAt < backAt ? cutAt : Infinity;
    let pingAt = openedAt + PING_MS;
    let i = 0;
    while (!signal.aborted) {
      const at = now();
      const nextAt = i < next.length ? dueAt(next[i]) : Infinity;
      if (at >= endAt) throw Object.assign(new TypeError("terminated"), { cause: { code: "UND_ERR_SOCKET" } });
      if (nextAt <= at) {
        yield encode(next[i]);
        i += 1;
      } else if (pingAt <= at) {
        yield encoder.encode(":\n");
        pingAt += PING_MS;
      } else await wait(Math.ceil(Math.min(nextAt, pingAt, endAt) - at), signal);
    }
  }

  return async function fetch(url, { signal }) {
    signal.throwIfAborted();
    const openedAt = now();
    if (openedAt >= cutAt && openedAt < backAt) return { ok: false, status: 503, body: null };
    return { ok: true, status: 200, body: stream(openedAt, signal) };
  };
}
