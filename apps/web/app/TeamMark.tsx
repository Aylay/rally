import { labelOf, type TeamId } from "./teams";
import styles from "./TeamMark.module.css";

type Props = { team: TeamId | null; isNamed?: boolean };

/**
 * A circle for France, a square for Australia. `isNamed`: it carries the name of the team, for a
 * screen reader. Otherwise, the name of the team or of the player is always next to it.
 */
export default function TeamMark({ team, isNamed = false }: Props) {
  return team && (
    <span className={`${styles.mark} ${styles[team]}`} aria-hidden={isNamed ? undefined : true}>
      {isNamed && <span className="sr">{labelOf(team)}</span>}
    </span>
  );
}
