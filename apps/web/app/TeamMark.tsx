import { labelOf, type TeamId } from "./teams";
import styles from "./TeamMark.module.css";

type Props = { team: TeamId | null; isNamed?: boolean; isPlain?: boolean };

/**
 * A circle for France, a square for Australia. `isNamed`: it carries the name of the team, for a
 * screen reader. Otherwise, the name of the team or of the player is always next to it.
 * `isPlain`: in the colour of the text, on a background that already has the one of the team.
 */
export default function TeamMark({ team, isNamed = false, isPlain = false }: Props) {
  return team && (
    <span className={`${styles.mark} ${styles[team]} ${isPlain ? styles.plain : ""}`} aria-hidden={isNamed ? undefined : true}>
      {isNamed && <span className="sr">{labelOf(team)}</span>}
    </span>
  );
}
