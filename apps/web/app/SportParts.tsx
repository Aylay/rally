// What the home page and the page of football have in common.
import type { ReactNode } from "react";
import { HOME_PATH } from "./paths";
import { text, type TextId } from "./texts";
import styles from "./SportParts.module.css";

/** The colours of what can be played now. */
export const INK = styles.ink;

/** The state of a match, or the replay. */
export const Chip = ({ id }: { id: TextId }) =>
  <span className={`${styles.chip} ${id === "state.live" ? styles.live : ""}`} data-chip="">{text(id)}</span>;

/** The word "Rally", a link to every sport, then what the page adds. `className`: how it is laid out, if not in a row. */
export const SportHeader = ({ isCurrent, className = "", children }: { isCurrent?: boolean; className?: string; children?: ReactNode }) => (
  <header className={`${styles.header} ${className}`}>
    <a className={styles.word} href={HOME_PATH} aria-label={text("site.home")} aria-current={isCurrent ? "page" : undefined}>{text("header.name")}</a>
    {children}
  </header>
);

/** A link that looks like a button: full, or an outline. Under the mouse, one becomes the other. `className`: its place. */
export const ButtonLink = ({ href, label, isFull, className = "" }: { href: string; label: TextId; isFull: boolean; className?: string }) =>
  <a className={`${styles.button} ${isFull ? styles.full : styles.outline} ${className}`} href={href} data-button={isFull ? "full" : "outline"}>{text(label)}</a>;

/** A circle for the first team, a square for the second one. The name is always next to it. */
export const Mark = ({ side }: { side: "home" | "away" }) =>
  <span className={`${styles.mark} ${side === "home" ? styles.circle : styles.square}`} data-mark="" aria-hidden="true" />;
