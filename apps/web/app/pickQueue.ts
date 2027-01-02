// pickQueue.ts — sends the picks of a player, and keeps what the server says of them. The server is the referee: it
// confirms or refuses each pick, and the choice it keeps replaces the one on screen. Basketball and football share it.
//
// One pick at a time waits for an answer, per question. Of the clicks made meanwhile, only the last one counts: it
// leaves after the answer. A visitor plays alone: nothing is sent.
import type { Phase } from "@rally/engine";
import type { Connection } from "./connection";
import { isRefusalText, pickTextOf, type AnyPickRefusal, type PickEntry, type PlayMode } from "./pickText";

const SLOW_MS = 400, ANSWER_MS = 4_000;

export type Link = Pick<Connection, "send" | "giveUp">;
type Entries = { entries: ReadonlyMap<string, PickEntry> };

type Rules = {
  ids: readonly string[]; // of every question
  phaseOf: (id: string) => Phase;
  messageOf: (id: string, choice: string) => object;
  /** Refusals whose `kept` is the choice that the server has. The others say nothing about it. */
  tellsKept: readonly AnyPickRefusal[];
  /** No pick is accepted for now: nothing leaves until `resume`, and the choices stay on screen. */
  isPaused?: () => boolean;
};

/** `store` may hold more than the entries: the rest is left alone. */
export function createPickQueue<T extends Entries>(
  store: { get: () => T; set: (next: T) => void }, { ids, phaseOf, messageOf, tellsKept, isPaused = () => false }: Rules,
) {
  const timers = new Map<string, ReturnType<typeof setTimeout>[]>();
  let link: Link | null = null;
  let isJoined = false;

  const entryOf = (id: string): PickEntry => store.get().entries.get(id) ?? {};
  const setEntry = (id: string, entry: PickEntry) =>
    store.set({ ...store.get(), entries: new Map(store.get().entries).set(id, entry) });

  function stopWaiting(id: string) {
    timers.get(id)?.forEach(clearTimeout);
    timers.delete(id);
  }
  const stopAll = () => [...timers.keys()].forEach(stopWaiting);

  /** Sends `choice`. The text on screen until now, in `mode`, stays while the answer is quick. */
  function send(id: string, choice: string, confirmed: string | undefined, mode: PlayMode) {
    const held = pickTextOf(entryOf(id), phaseOf(id), mode) ?? undefined;
    const message = messageOf(id, choice);
    stopWaiting(id);
    setEntry(id, { confirmed, wanted: choice, sent: choice, held });
    timers.set(id, [
      setTimeout(() => setEntry(id, { ...entryOf(id), isSlow: true }), SLOW_MS),
      setTimeout(() => {
        if (isPaused()) { // it leaves again after the pause
          stopWaiting(id);
          const { confirmed, wanted } = entryOf(id);
          return setEntry(id, { confirmed, wanted });
        }
        link?.send(message);
        timers.get(id)?.push(setTimeout(() => link?.giveUp(), ANSWER_MS));
      }, ANSWER_MS),
    ]);
    link?.send(message);
  }

  return {
    isConfirmed: (id: string) => entryOf(id).confirmed !== undefined,

    attach(connection: Link) { link = connection; },

    clear() {
      stopAll();
      store.set({ ...store.get(), entries: new Map() });
    },

    click(id: string, choice: string) {
      if (phaseOf(id) !== "open" || isPaused()) return;
      const entry = entryOf(id);
      if (entry.sent) setEntry(id, { ...entry, wanted: choice }); // leaves after the answer, or after the return
      else if (choice === entry.confirmed) setEntry(id, { confirmed: choice }); // the server already has it
      else if (isJoined) send(id, choice, entry.confirmed, "joined");
      else setEntry(id, { confirmed: entry.confirmed, wanted: choice });
    },

    accepted(id: string, choice: string) {
      const { sent, wanted, held } = entryOf(id);
      if (sent !== choice) return; // the answer to a pick sent twice
      if (wanted && wanted !== choice && phaseOf(id) === "open") {
        if (isPaused()) {
          stopWaiting(id);
          return setEntry(id, { confirmed: choice, wanted });
        }
        if (isRefusalText(held)) setEntry(id, { confirmed: choice }); // this answer ends the text of an old refusal
        return send(id, wanted, choice, "joined");
      }
      stopWaiting(id);
      setEntry(id, { confirmed: choice });
    },

    refused(id: string, reason: AnyPickRefusal, kept: string | null) {
      const { sent, confirmed } = entryOf(id);
      if (!sent) return;
      stopWaiting(id);
      setEntry(id, { confirmed: tellsKept.includes(reason) ? kept ?? undefined : confirmed, refusal: { reason, kept } });
    },

    /** I have my spot. `saved`: the picks that the server has for me. */
    joined(saved: Record<string, string>, wasPlayer: boolean) {
      isJoined = true;
      for (const id of ids) {
        const entry = entryOf(id), { wanted, refusal } = entry;
        const confirmed = saved[id];
        if (timers.has(id)) setEntry(id, { ...entry, confirmed }); // on its way: its own answer settles it
        // Only an open prediction can still be sent. The server cannot check any other choice: it goes.
        else if (wanted && wanted !== confirmed && phaseOf(id) === "open") {
          if (isPaused()) setEntry(id, { confirmed, wanted });
          else send(id, wanted, confirmed, wasPlayer ? "offline" : "visitor");
        } else {
          setEntry(id, { confirmed, refusal });
        }
      }
    },

    /** The pause is over: what was chosen before it and never confirmed leaves now. */
    resume() {
      if (!isJoined) return;
      for (const id of ids) {
        const { confirmed, wanted } = entryOf(id);
        if (!wanted || timers.has(id)) continue;
        if (wanted !== confirmed && phaseOf(id) === "open") send(id, wanted, confirmed, "joined");
        else setEntry(id, { confirmed });
      }
    },

    /** A refusal that is not true any more. */
    forgetRefusal(reason: AnyPickRefusal) {
      for (const [id, { refusal, ...entry }] of store.get().entries) if (refusal?.reason === reason) setEntry(id, entry);
    },

    /** The connection or the spot is gone. The choices stay on screen, and `joined` settles them. */
    left() {
      isJoined = false;
      stopAll();
    },
  };
}
