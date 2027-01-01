import { CAMPAIGN_PATH, GAME_PATH, HOME_PATH } from "./paths";
import { aroundOf, text } from "./texts";
import styles from "./Footer.module.css";

const AUTHOR_URL = "https://lucas-attali.me/en";
const WRITE_UP_URL = "https://lucas-attali.me/en/projets/rally/write-up";

/** A link to the site of the author: a screen reader says where it goes, an arrow shows it. */
const ElsewhereLink = ({ href, children }: { href: string; children: string }) => (
  <a className={styles.link} href={href}>
    {children}
    <span className="sr"> ({text("footer.elsewhere")})</span>
    <svg className={styles.arrow} viewBox="0 0 12 12" aria-hidden="true"><path d="M3 9l6-6M4.2 3H9v4.8" /></svg>
  </a>
);

/** A link to another page of Rally. */
const InsideLink = ({ href, children }: { href: string; children: string }) =>
  <a className={`${styles.link} ${styles.inside}`} href={href}>{children}</a>;

/** The other pages of Rally, then who built it and how it works. The same in every state of the page. */
export default function Footer({ page }: { page: "home" | "game" | "football" | "campaign" }) {
  const [before, author, after] = aroundOf("footer.credit", "author", { author: text("footer.author") });
  return (
    <footer className={styles.footer}>
      <p className={styles.pages}>
        {page !== "home" && <InsideLink href={HOME_PATH}>{text("footer.sports")}</InsideLink>}
        {page === "campaign" ? <InsideLink href={GAME_PATH}>{text("campaign.back")}</InsideLink>
          : <InsideLink href={CAMPAIGN_PATH}>{text("campaign.link")}</InsideLink>}
      </p>
      <p className={styles.credit}>
        {before}<ElsewhereLink href={AUTHOR_URL}>{author}</ElsewhereLink>{after}
        <span aria-hidden="true"> · </span>
        <ElsewhereLink href={WRITE_UP_URL}>{text("footer.writeUp")}</ElsewhereLink>
      </p>
    </footer>
  );
}
