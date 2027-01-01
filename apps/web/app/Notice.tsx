import { useState } from "react";
import { text, type TextId } from "./texts";
import type { RoomView } from "./useRallyRoom";
import styles from "./Notice.module.css";

const NOTICES: Partial<Record<RoomView, TextId>> = {
  "local-replay": "notice.localReplay",
  "rejoining": "notice.rejoining",
  "reconnecting": "notice.reconnecting",
  "solo-offline": "notice.soloOffline",
};

/** `next`, or what was there before while `isQuick`: a quick return leaves it on screen. */
export function useCalmNotice(next: TextId | null, isQuick: boolean): TextId | null {
  const [shown, setShown] = useState<TextId | null>(null);
  const id = isQuick ? shown : next;
  if (id !== shown) setShown(id);
  return id;
}

/** The message about the connection, or null. `isRejoinSlow`: until then, the return is a quick one. */
export const useNotice = (view: RoomView, isReplaced: boolean, isRejoinSlow: boolean) =>
  useCalmNotice(NOTICES[view] ?? (view === "form" && isReplaced ? "notice.replaced" : null), view === "rejoining" && !isRejoinSlow);

/** The state of the connection. Always rendered, so that a change is announced. Empty, it takes no room. `isBelow`: under the header on a wide screen too. */
export default function Notice({ id, isBelow = false }: { id: TextId | null; isBelow?: boolean }) {
  const isAlert = id === "notice.reconnecting";
  return (
    <p role="status" className={`${styles.notice} ${isBelow ? styles.below : ""}`}>
      {id && <>
        <svg className={styles.mark} viewBox="0 0 18 18" aria-hidden="true" data-mark={isAlert ? "alert" : "info"}>
          <circle cx="9" cy="9" r="8" /><path d={isAlert ? "M9 4.6v5.2m0 1.9v2" : "M9 4.3v2m0 1.9v5.2"} />
        </svg>
        <span>{text(id)}</span>
      </>}
    </p>
  );
}
