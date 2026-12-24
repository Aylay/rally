import styles from "./ErrorMark.module.css";

/** Next to the text of an error, in its colour. */
export default function ErrorMark() {
  return (
    <svg className={styles.mark} viewBox="0 0 18 18" aria-hidden="true" data-mark="error">
      <circle cx="9" cy="9" r="8" /><path d="M9 4.6v5.2m0 1.9v2" />
    </svg>
  );
}
