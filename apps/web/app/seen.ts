// seen.ts — tells the server that the prediction of the sponsor has been seen, once per loop.
//
// Seen: the panel is on screen for one second without a break, on an open connection, from the opening
// of the prediction to its result. The message leaves after a random delay: every page counts together.
// Someone who has sent it without a nickname sends it again after joining: the server then knows who.
import type { MatchPrediction } from "@rally/engine";
import type { Connection } from "./connection";
import type { Moment } from "./store";

const VIEW_MS = 1_000, SPREAD_MS = 1_500;

type Timer = ReturnType<typeof setTimeout>;

export function createSeen() {
  let moment: Moment = { round: "", cycle: 0, seq: 0 };
  let presented: MatchPrediction | null = null;
  let link: Pick<Connection, "send"> | null = null;
  let isShown = false;
  let isOpen = false;
  let player: string | null = null; // the nickname that the server knows on this connection
  let isJoining = false;            // it has not answered yet: whose view it is, is not known

  // In this loop.
  let hasSentAsVisitor = false;
  let sentAs: string | null = null; // the nickname that the view was sent with

  // One view at a time: the second on screen, then the random delay, then maybe the answer to `join`.
  let viewTimer: Timer | undefined, delayTimer: Timer | undefined;
  let isDue = false;

  function stopViewing() {
    clearTimeout(viewTimer);
    viewTimer = undefined;
  }

  function reset() {
    stopViewing();
    clearTimeout(delayTimer);
    delayTimer = undefined;
    isDue = false;
  }

  const isPresented = () =>
    presented !== null && presented.openAtSequence <= moment.seq && moment.seq <= presented.resolveAtSequence;
  const isNeeded = () => sentAs === null && (!hasSentAsVisitor || player !== null);

  function send() {
    if (!link?.send({ action: "seen", cycleIndex: moment.cycle })) return;
    if (player === null) hasSentAsVisitor = true;
    else sentAs = player;
    reset();
  }

  /** To call after every change. */
  function update() {
    if (!isOpen || !isPresented() || !isNeeded()) return reset();
    if (isDue) {
      if (!isJoining) send();
      return;
    }
    if (delayTimer !== undefined) return; // already seen
    if (!isShown) return stopViewing();
    viewTimer ??= setTimeout(() => {
      stopViewing();
      delayTimer = setTimeout(() => {
        isDue = true;
        update();
      }, Math.round(Math.random() * SPREAD_MS));
    }, VIEW_MS);
  }

  return {
    attach(connection: Pick<Connection, "send">) { link = connection; },

    /** `shows`: the prediction that the sponsor presents in this loop, if any. */
    setMoment(to: Moment, shows: MatchPrediction | null) {
      if (to.round !== moment.round) {
        reset();
        hasSentAsVisitor = false;
        sentAs = null;
      }
      moment = to;
      presented = shows;
      update();
    },

    /** Whether at least half of the panel is on screen, in a visible tab. */
    show(shown: boolean) {
      isShown = shown;
      update();
    },

    opened() { isOpen = true; update(); },
    closed() { isOpen = false; player = null; isJoining = false; update(); },

    /** `join` has left. */
    joining() { isJoining = true; update(); },
    joined(name: string) { player = name; isJoining = false; update(); },
    /** Refused, or replaced by another tab: a visitor. */
    left() { player = null; isJoining = false; update(); },

    /** The server counts me in this loop, with this nickname. */
    isSentAs: (name: string | null) => name !== null && sentAs === name,
  };
}
