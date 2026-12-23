// picks.ts — my picks in the current loop, as the server knows them. The server is the referee: it
// confirms or refuses each pick, and the choice it keeps replaces the one on screen.
//
// One pick at a time waits for an answer, per prediction. Of the clicks made meanwhile, only the
// last one counts: it leaves after the answer. A visitor plays alone: nothing is sent.
import { PREDICTIONS, lifecycle, type Phase } from "@rally/engine";
import type { Connection } from "./connection";
import type { PickRefusal } from "./messages";
import { isRefusalText, pickTextOf, type PickEntry, type PlayMode } from "./pickText";
import { createStore, type Moment } from "./store";

const SLOW_MS = 400, ANSWER_MS = 4_000;

// Refusals whose `kept` is the choice that the server has. The others say nothing about it.
const TELLS_KEPT: PickRefusal[] = ["unknown_choice", "not_open", "locked", "rate_limited"];

type Link = Pick<Connection, "send" | "giveUp">;
type State = {
  round: string;
  entries: ReadonlyMap<string, PickEntry>;
  /** The page knows every pick that I have in this loop. After a reload, only once the server has given them back. */
  isComplete: boolean;
};

const clockOf = ({ round }: Moment) => round.split(":")[0];

export function createPicks() {
  const store = createStore<State>({ round: "", entries: new Map(), isComplete: false });
  const timers = new Map<string, ReturnType<typeof setTimeout>[]>();
  let moment: Moment = { round: "", cycle: 0, seq: 0 };
  let link: Link | null = null;
  let isJoined = false;

  const entryOf = (id: string): PickEntry => store.get().entries.get(id) ?? {};
  const setEntry = (id: string, entry: PickEntry) =>
    store.set({ ...store.get(), entries: new Map(store.get().entries).set(id, entry) });

  function phaseOf(id: string): Phase {
    const prediction = PREDICTIONS.find((p) => p.id === id);
    return prediction ? lifecycle(prediction, moment.seq) : "hidden";
  }

  function stopWaiting(id: string) {
    timers.get(id)?.forEach(clearTimeout);
    timers.delete(id);
  }

  function clear() {
    [...timers.keys()].forEach(stopWaiting);
    store.set({ ...store.get(), round: moment.round, entries: new Map() });
  }

  /** Sends `choice`. The text on screen until now, in `mode`, stays while the answer is quick. */
  function send(id: string, choice: string, confirmed: string | undefined, mode: PlayMode) {
    const held = pickTextOf(entryOf(id), phaseOf(id), mode) ?? undefined;
    const message = { action: "pick", predictionId: id, choice, cycleIndex: moment.cycle };
    stopWaiting(id);
    setEntry(id, { confirmed, wanted: choice, sent: choice, held });
    timers.set(id, [
      setTimeout(() => setEntry(id, { ...entryOf(id), isSlow: true }), SLOW_MS),
      setTimeout(() => {
        link?.send(message);
        timers.get(id)?.push(setTimeout(() => link?.giveUp(), ANSWER_MS));
      }, ANSWER_MS),
    ]);
    link?.send(message);
  }

  return {
    get: store.get,
    subscribe: store.subscribe,
    clear,
    isConfirmed: (id: string) => entryOf(id).confirmed !== undefined,

    attach(connection: Link) { link = connection; },

    setMoment(next: Moment) {
      const previous = moment;
      moment = next;
      if (next.round === previous.round) return;
      clear();
      // A new loop starts without any pick. The shared clock taking over the local replay is not one.
      store.set({ ...store.get(), isComplete: clockOf(next) === clockOf(previous) });
    },

    click(id: string, choice: string) {
      if (phaseOf(id) !== "open") return;
      const entry = entryOf(id);
      if (entry.sent) setEntry(id, { ...entry, wanted: choice }); // leaves after the answer, or after the return
      else if (choice === entry.confirmed) setEntry(id, { confirmed: choice }); // the server already has it
      else if (isJoined) send(id, choice, entry.confirmed, "joined");
      else setEntry(id, { confirmed: entry.confirmed, wanted: choice });
    },

    accepted({ predictionId: id, choice, cycleIndex }: { predictionId: string; choice: string; cycleIndex: number }) {
      const { sent, wanted, held } = entryOf(id);
      if (cycleIndex !== moment.cycle || sent !== choice) return; // not `sent`: the answer to a pick sent twice
      if (wanted && wanted !== choice && phaseOf(id) === "open") {
        if (isRefusalText(held)) setEntry(id, { confirmed: choice }); // this answer ends the text of an old refusal
        return send(id, wanted, choice, "joined");
      }
      stopWaiting(id);
      setEntry(id, { confirmed: choice });
    },

    refused({ predictionId: id, cycleIndex, reason, kept }:
      { predictionId: string; cycleIndex: number; reason: PickRefusal; kept: string | null }) {
      const { sent, confirmed } = entryOf(id);
      if (cycleIndex !== moment.cycle || !sent) return;
      stopWaiting(id);
      setEntry(id, { confirmed: TELLS_KEPT.includes(reason) ? kept ?? undefined : confirmed, refusal: { reason, kept } });
    },

    /** I have my spot. `saved`: the picks that the server has for me in this loop. */
    joined(saved: Record<string, string>, wasPlayer: boolean) {
      isJoined = true;
      store.set({ ...store.get(), isComplete: true });
      for (const { id } of PREDICTIONS) {
        const { wanted, refusal } = entryOf(id);
        const confirmed = saved[id];
        // Only an open prediction can still be sent. The server cannot check any other choice: it goes.
        if (wanted && wanted !== confirmed && phaseOf(id) === "open") {
          send(id, wanted, confirmed, wasPlayer ? "offline" : "visitor");
        } else {
          setEntry(id, { confirmed, refusal });
        }
      }
    },

    /** The connection or the spot is gone. The choices stay on screen, and `joined` settles them. */
    left() {
      isJoined = false;
      [...timers.keys()].forEach(stopWaiting);
    },
  };
}
