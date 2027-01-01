import type { RefObject } from "react";
import { flushSync } from "react-dom";
import styles from "./ShowAll.module.css";

type Props = {
  listRef: RefObject<HTMLOListElement | null>;
  shown: number;      // the rows of the list before the button is used
  onShow: () => void; // renders the others. They must be able to take the focus
  className?: string; // its place
  children: string;
};

/** The button that shows the rest of a list, then goes away. The first row added takes the focus. */
export default function ShowAll({ listRef, shown, onShow, className = "", children }: Props) {
  function showAll() {
    flushSync(onShow);
    const added = listRef.current?.children[shown];
    if (!(added instanceof HTMLElement)) return;
    added.focus({ preventScroll: true });
    added.scrollIntoView({ block: "nearest" });
  }
  return <button type="button" className={`${styles.all} ${className}`} onClick={showAll}>{children}</button>;
}
