import type { TeamId } from "./teams";
import styles from "./TeamMark.module.css";

/** A circle for France, a square for Australia. The name of the team or of the player is always next to it. */
export default function TeamMark({ team }: { team: TeamId | null }) {
  return team && <span className={`${styles.mark} ${styles[team]}`} aria-hidden="true" />;
}
