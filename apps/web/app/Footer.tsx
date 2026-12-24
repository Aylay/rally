import { aroundOf, text } from "./texts";
import styles from "./Footer.module.css";

const AUTHOR_URL = "https://lucas-attali.me/en";
const WRITE_UP_URL = "https://lucas-attali.me/en/projets/rally/write-up";

/** Who built Rally, and how it works. The same in every state of the page. */
export default function Footer() {
  const [before, author, after] = aroundOf("footer.credit", "author", { author: text("footer.author") });
  return (
    <footer className={styles.footer}>
      {before}<a className={styles.link} href={AUTHOR_URL}>{author}</a>{after}
      <span aria-hidden="true"> · </span>
      <a className={styles.link} href={WRITE_UP_URL}>{text("footer.writeUp")}</a>
    </footer>
  );
}
