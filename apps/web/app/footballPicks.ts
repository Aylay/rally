// footballPicks.ts — my picks in a football match. How they are sent is in pickQueue.ts.
import { FOOTBALL_QUESTIONS } from "@rally/engine";
import type { FootballPickRefusal } from "./pickText";
import { createPickQueue } from "./pickQueue";
import type { PickEntry } from "./pickText";
import { createStore } from "./store";

const IDS = FOOTBALL_QUESTIONS.map(({ id }) => id);
const TELLS_KEPT: FootballPickRefusal[] = ["unknown_choice", "not_open", "locked", "on_hold", "rate_limited"];

export function createFootballPicks() {
  const store = createStore<{ entries: ReadonlyMap<string, PickEntry> }>({ entries: new Map() });
  let open: readonly string[] = [];
  let isHeld = false;
  let accepted: Record<string, string> = {}; // since the last `join` has left
  const queue = createPickQueue(store, {
    ids: IDS,
    phaseOf: (id) => (open.includes(id) ? "open" : "locked"),
    messageOf: (questionId, choice) => ({ action: "pick", questionId, choice }),
    tellsKept: TELLS_KEPT,
    isPaused: () => isHeld,
  });

  return {
    ...queue,
    get: store.get,
    subscribe: store.subscribe,

    setOpen(ids: readonly string[]) { open = ids; },

    /** To call at each public answer. While the score is on hold, the server takes no pick. */
    setHeld(held: boolean) {
      isHeld = held;
      if (held) return;
      queue.forgetRefusal("on_hold");
      queue.resume();
    },

    /** `join` has left: what it gives back may be older than a pick confirmed in the meantime. */
    joining() { accepted = {}; },

    accepted(id: string, choice: string) {
      accepted[id] = choice;
      queue.accepted(id, choice);
    },

    joined(saved: Record<string, string>, wasPlayer: boolean) {
      const known = FOOTBALL_QUESTIONS.filter(({ id, options }) => Object.hasOwn(saved, id) && options.some((option) => option === saved[id]));
      queue.joined({ ...Object.fromEntries(known.map(({ id }) => [id, saved[id]])), ...accepted }, wasPlayer);
    },
  };
}
