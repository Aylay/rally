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

/** The message about the connection, or null. `isRejoinSlow`: until then, a quick return leaves on screen what was there. */
export function useNotice(view: RoomView, isReplaced: boolean, isRejoinSlow: boolean): TextId | null {
  const [shown, setShown] = useState<TextId | null>(null);
  const id = view === "rejoining" && !isRejoinSlow ? shown
    : NOTICES[view] ?? (view === "form" && isReplaced ? "notice.replaced" : null);
  if (id !== shown) setShown(id);
  return id;
}

/** The state of the connection. Always rendered, so that a change is announced. Empty, it takes no room. */
export default function Notice({ id }: { id: TextId | null }) {
  const isAlert = id === "notice.reconnecting";
  return (
    <p role="status" className={styles.notice}>
      {id && <>
        <svg className={styles.mark} viewBox="0 0 18 18" aria-hidden="true" data-mark={isAlert ? "alert" : "info"}>
          <circle cx="9" cy="9" r="8" /><path d={isAlert ? "M9 4.6v5.2m0 1.9v2" : "M9 4.3v2m0 1.9v5.2"} />
        </svg>
        <span>{text(id)}</span>
      </>}
    </p>
  );
}
