// picks.ts — my picks in the current loop, as the server knows them. How they are sent is in pickQueue.ts.
import { PREDICTIONS, lifecycle, type Phase } from "@rally/engine";
import type { PickRefusal } from "./messages";
import { createPickQueue } from "./pickQueue";
import type { PickEntry } from "./pickText";
import { createStore, type Moment } from "./store";

// Refusals whose `kept` is the choice that the server has. The others say nothing about it.
const TELLS_KEPT: PickRefusal[] = ["unknown_choice", "not_open", "locked", "rate_limited"];

type State = {
  round: string;
  entries: ReadonlyMap<string, PickEntry>;
  /** The page knows every pick that I have in this loop. After a reload, only once the server has given them back. */
  isComplete: boolean;
};

const clockOf = ({ round }: Moment) => round.split(":")[0];

export function createPicks() {
  const store = createStore<State>({ round: "", entries: new Map(), isComplete: false });
  let moment: Moment = { round: "", cycle: 0, seq: 0 };

  function phaseOf(id: string): Phase {
    const prediction = PREDICTIONS.find((p) => p.id === id);
    return prediction ? lifecycle(prediction, moment.seq) : "hidden";
  }

  const queue = createPickQueue(store, {
    ids: PREDICTIONS.map(({ id }) => id),
    phaseOf,
    messageOf: (predictionId, choice) => ({ action: "pick", predictionId, choice, cycleIndex: moment.cycle }),
    tellsKept: TELLS_KEPT,
  });

  return {
    get: store.get,
    subscribe: store.subscribe,
    clear: queue.clear,
    isConfirmed: queue.isConfirmed,
    attach: queue.attach,
    click: queue.click,
    left: queue.left,

    setMoment(next: Moment) {
      const previous = moment;
      moment = next;
      if (next.round === previous.round) return;
      queue.clear();
      // A new loop starts without any pick. The shared clock taking over the local replay is not one.
      store.set({ ...store.get(), round: next.round, isComplete: clockOf(next) === clockOf(previous) });
    },

    accepted({ predictionId, choice, cycleIndex }: { predictionId: string; choice: string; cycleIndex: number }) {
      if (cycleIndex === moment.cycle) queue.accepted(predictionId, choice);
    },

    refused({ predictionId, cycleIndex, reason, kept }:
      { predictionId: string; cycleIndex: number; reason: PickRefusal; kept: string | null }) {
      if (cycleIndex === moment.cycle) queue.refused(predictionId, reason, kept);
    },

    /** I have my spot. `saved`: the picks that the server has for me in this loop. */
    joined(saved: Record<string, string>, wasPlayer: boolean) {
      store.set({ ...store.get(), isComplete: true });
      queue.joined(saved, wasPlayer);
    },
  };
}
