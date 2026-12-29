// scores.ts — the standings computed by the server, and when to ask for them.
//
// Nothing runs continuously. The page knows the clock, so it knows when the standings change: it
// asks when the connection opens, when picks close and when a prediction resolves, and only if a
// player has answered. For the prediction of the sponsor, it also asks when the server knows that I have
// seen it: the loop is counted by a request that follows its result. The last two are spread at random: every page crosses them together.
//
// With the feed, a result comes with a message, and may be corrected: the page asks each time the right answers
// change, and when the result of the sponsor's prediction becomes official, instead of when the clock says "resolved".
import { PREDICTIONS, type Standing } from "@rally/engine";
import type { Connection } from "./connection";
import { botChoiceOf, botOf, winnersOf, type Match } from "./match";
import type { ServerMessage } from "./messages";
import { createStore, type Moment } from "./store";

const MIN_DELAY_MS = 400, SPREAD_MS = 1_500;
export const SLOW_MS = 400;
export const WIN_POINTS = 10;
const ANSWER_MS = 4_000, TOO_EARLY_MS = 1_500, MAX_RETRIES = 2;

type StandingsMessage = Extract<ServerMessage, { type: "standings" }>;
type Timer = ReturnType<typeof setTimeout>;

export type Scores = {
  round: string;
  /** The rows of the server, once it knows an answer. Before that, the page computes the same ones. */
  rows: Standing[] | null;
  /** With the feed, what the page knew when these rows came: their points were counted on these results. */
  counted: Match | null;
  /** nickname → { predictionId → choice }, for the closed predictions. */
  choices: ReadonlyMap<string, Record<string, string>>;
  /** predictionId → nicknames of the players who have answered. */
  answered: ReadonlyMap<string, ReadonlySet<string>>;
  isUpdating: boolean;
  isStale: boolean;
  /**
   * The sequence up to which the standings on screen count every result. Infinity: the page computes them, and
   * nobody has answered, or I play alone. 0: the server has not told yet who has answered.
   */
  countsTo: number;
};

export const blankScores = (round: string): Scores =>
  ({ round, rows: null, counted: null, choices: new Map(), answered: new Map(), isUpdating: false, isStale: false, countsTo: 0 });

/** The results that the clock lets the page show: the right answers in one text, null while they are missing. */
const resultsOf = (match: Match, seq: number) => PREDICTIONS.map((p) => {
  const result = seq < p.resolveAtSequence ? null : match.results.get(p.id);
  return { id: p.id, bound: p.resolveAtSequence, winners: result?.winners.join() ?? null, isOfficial: result?.isOfficial ?? false };
});

/**
 * Whether the rows of the server have the points that these results give. If not, one of the two sides has a message
 * that the other does not have yet: a row would show a mark without its points.
 */
function isAgreed({ cycleIndex, seq, rows, picks }: StandingsMessage, match: Match): boolean {
  return rows.every((row) => {
    const bot = botOf(row);
    const hits = PREDICTIONS.filter((p) => {
      const pick = bot ? botChoiceOf(bot, p, cycleIndex, match) : picks.get(row.name)?.[p.id];
      return seq >= p.resolveAtSequence && pick != null && winnersOf(match, p)?.includes(pick);
    });
    return row.points === hits.length * WIN_POINTS;
  });
}

export function createScores() {
  const store = createStore(blankScores(""));
  let moment: Moment = { round: "", cycle: 0, seq: 0 };
  let link: Pick<Connection, "send"> | null = null;
  let isOpen = false;
  let isAlone = true; // no connection yet, or not any more
  let latest: StandingsMessage | null = null;
  let results: ReturnType<typeof resultsOf> | null = null; // with the feed only
  let staleBound = 0; // the sequence that the last request without a valid answer had to reach

  // One request at a time. `bound`: the sequence that its answer must have reached.
  let current: { bound: number; retries: number; isPaused: boolean; timer?: Timer; slowTimer: Timer } | null = null;
  let next: { bound: number; isDue: boolean; timer?: Timer } | null = null;

  const update = (change: Partial<Scores>) => store.set({ ...store.get(), ...change });

  // ----- Requests -----

  /** Replaces the request that is planned, if any, without lowering what it had to reach. */
  function ask(bound: number, delay: number) {
    clearTimeout(next?.timer);
    next = { bound: Math.max(bound, next?.bound ?? 0), isDue: delay === 0 };
    if (delay > 0) next.timer = setTimeout(() => { if (next) next.isDue = true; startNext(); }, delay);
    startNext();
  }

  function startNext() {
    if (current || !next?.isDue) return;
    current = {
      bound: next.bound, retries: 0, isPaused: false,
      slowTimer: setTimeout(() => update({ isUpdating: true }), SLOW_MS),
    };
    next = null;
    send();
  }

  function send() {
    if (!current) return;
    current.isPaused = false;
    current.timer = setTimeout(() => retry(0), ANSWER_MS);
    link?.send({ action: "sync" });
  }

  function retry(delay: number) {
    if (!current) return;
    clearTimeout(current.timer);
    if (current.retries === MAX_RETRIES) {
      staleBound = current.bound;
      update({ isStale: true });
      return finish();
    }
    current.retries += 1;
    if (delay === 0) return send();
    current.isPaused = true;
    current.timer = setTimeout(send, delay);
  }

  function dropCurrent() {
    clearTimeout(current?.timer);
    clearTimeout(current?.slowTimer);
    current = null;
    if (store.get().isUpdating) update({ isUpdating: false });
  }

  function finish() {
    dropCurrent();
    startNext();
  }

  function cancelAll() {
    clearTimeout(next?.timer);
    next = null;
    dropCurrent();
  }

  // ----- What is known -----

  function forget() {
    cancelAll();
    latest = null;
    // Cut off when the loop starts, the page misses the answers of the others.
    store.set({ ...blankScores(moment.round), countsTo: isOpen || isAlone ? Infinity : 0 });
  }

  function addAnswers(answers: [predictionId: string, name: string][]) {
    const answered = new Map(store.get().answered);
    let { countsTo } = store.get();
    for (const [id, name] of answers) {
      answered.set(id, new Set(answered.get(id)).add(name));
      // The rows that the page computes count the results so far, but not the one of this prediction.
      const { resolveAtSequence } = PREDICTIONS.find((p) => p.id === id) ?? { resolveAtSequence: 1 };
      if (!store.get().rows) countsTo = Math.min(countsTo, moment.seq, resolveAtSequence - 1);
    }
    update({ answered, countsTo });
  }

  return {
    get: store.get,
    subscribe: store.subscribe,
    /** Playing alone: only me and the bots are left. */
    forget() {
      isAlone = true;
      forget();
    },

    attach(connection: Pick<Connection, "send">) { link = connection; },

    /** `hasMine`: my own confirmed picks count as answers too. `hasSeen`: the server counts me among those who have seen it. `match`: with the feed only. */
    setMoment(to: Moment, hasMine: (predictionId: string) => boolean, hasSeen: (predictionId: string) => boolean, match: Match | null) {
      const from = moment, known = results;
      moment = to;
      results = match && resultsOf(match, to.seq);
      if (to.round !== from.round) return forget();
      if (!isOpen) return;
      const isCrossed = (sequence: number) => from.seq < sequence && sequence <= to.seq;
      const isAnswered = ({ id }: { id: string }) => hasMine(id) || store.get().answered.has(id);
      const bounds = [
        ...PREDICTIONS.filter(isAnswered).map((p) => p.lockAtSequence),
        ...(results ? [] : PREDICTIONS.filter((p) => PREDICTIONS.some(isAnswered) || hasSeen(p.id)).map((p) => p.resolveAtSequence)),
      ].filter(isCrossed);
      for (const [i, { id, bound, winners, isOfficial }] of (results ?? []).entries()) {
        const before = known?.[i];
        const isNew = PREDICTIONS.some(isAnswered) && winners !== (before?.winners ?? null);
        if (isNew || (hasSeen(id) && isOfficial && !before?.isOfficial)) bounds.push(bound);
      }
      if (bounds.length > 0) ask(Math.max(...bounds), MIN_DELAY_MS + Math.round(Math.random() * SPREAD_MS));
    },

    opened() {
      isOpen = true;
      if (isAlone) update({ countsTo: 0 });
      isAlone = false;
      ask(0, 0);
    },

    closed() {
      if (isOpen && store.get().countsTo === Infinity) update({ countsTo: moment.seq }); // what comes next is missed
      isOpen = false;
      cancelAll();
    },

    /** The server gave me picks back: standings without my row were computed without them. */
    joined(name: string, hasPicks: boolean) {
      if (hasPicks && latest && !latest.rows.some((row) => !row.isBot && row.name === name)) ask(0, 0);
    },

    picked({ name, predictionId, cycleIndex }: { name: string; predictionId: string; cycleIndex: number }) {
      if (cycleIndex === moment.cycle) addAnswers([[predictionId, name]]);
    },

    /** `match`: with the feed only, what the page knows now. */
    received(message: StandingsMessage, match: Match | null) {
      if (message.cycleIndex !== moment.cycle || message.seq < (latest?.seq ?? 0)) return;
      if (match && !isAgreed(message, match)) {
        if (current && !current.isPaused) retry(TOO_EARLY_MS);
        return;
      }
      latest = message;
      const { rows, picks, picked, seq } = message;
      const answers = [...picks].flatMap(([name, choices]) => Object.keys(choices).map((id): [string, string] => [id, name]));
      for (const name of picked?.names ?? []) answers.push([picked!.predictionId, name]);
      addAnswers(answers);
      // Without any answer, these rows only have the points of the bots, as they were at `seq`:
      // nothing would refresh them, whereas the page computes them at any time.
      if (answers.length > 0 || store.get().rows) update({ rows, counted: match, choices: picks });
      update({ countsTo: store.get().answered.size > 0 ? seq : Infinity });

      if (seq >= staleBound && store.get().isStale) update({ isStale: false });
      if (!current) return;
      if (seq >= current.bound) finish();
      else if (!current.isPaused) retry(TOO_EARLY_MS);
    },
  };
}
