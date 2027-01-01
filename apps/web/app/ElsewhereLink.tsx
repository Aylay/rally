import styles from "./Footer.module.css";

/** A link to another site: a screen reader says where it goes, an arrow shows it. */
export default function ElsewhereLink({ href, where, children }: { href: string; where: string; children: string }) {
  return (
    <a className={styles.link} href={href}>
      {children}
      <span className="sr"> ({where})</span>
      <svg className={styles.arrow} viewBox="0 0 12 12" aria-hidden="true"><path d="M3 9l6-6M4.2 3H9v4.8" /></svg>
    </a>
  );
}
