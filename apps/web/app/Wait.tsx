import { GAME_PATH } from "./paths";
import { ButtonLink, INK } from "./SportParts";
import { text } from "./texts";
import styles from "./Wait.module.css";

/** Something to play until the match. `className`: its place. */
const Wait = ({ className = "" }: { className?: string }) => (
  <section className={`${styles.wait} ${INK} ${className}`} data-block="wait">
    <p>{text("football.wait")}</p>
    <h2>{text("football.wait.title")}</h2>
    <p>{text("football.wait.text")}</p>
    <ButtonLink isFull href={GAME_PATH} label="home.replay.cta" />
  </section>
);
export default Wait;
