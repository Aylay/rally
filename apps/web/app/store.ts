// store.ts — a value outside React, that components read with useSyncExternalStore. The messages of
// the server can follow each other faster than the renders: each one must find the last value.
export function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

/** Tells apart two loops, and the local replay from the shared clock. */
export const roundOf = (clock: string, cycle: number) => `${clock}:${cycle}`;

/** Where the match is. `round`: see `roundOf`. */
export type Moment = { round: string; cycle: number; seq: number };
