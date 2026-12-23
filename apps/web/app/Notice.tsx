import { text, type TextId } from "./texts";
import type { RoomView } from "./useRallyRoom";
import styles from "./Notice.module.css";

const NOTICES: Partial<Record<RoomView, TextId>> = {
  "local-replay": "notice.localReplay",
  "rejoining": "notice.rejoining",
  "reconnecting": "notice.reconnecting",
  "solo-offline": "notice.soloOffline",
};

/** The state of the connection. Always rendered, so that a change is announced. Empty, it takes no room. */
export default function Notice({ view, isReplaced }: { view: RoomView; isReplaced: boolean }) {
  const id = NOTICES[view] ?? (view === "form" && isReplaced ? "notice.replaced" : null);
  return <p role="status" className={styles.notice}>{id && text(id)}</p>;
}
