import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { countsTextOf, fatesTextOf, linesOf, timesTextOf, type LogLine } from "./log";
import TeamMark from "./TeamMark";
import { text } from "./texts";
import styles from "./FeedLog.module.css";

const LOG_ID = "feed-log";
const MAX_LINES = 20; // before the button that shows them all

/** Opened before the browser follows the link, so that it finds the log at its full height. */
function openLog() {
  const log = document.getElementById(LOG_ID);
  if (log instanceof HTMLDetailsElement) log.open = true;
}

/** The mention of the simulated feed: a link to its log. */
export const FeedMention = ({ className }: { className: string }) =>
  <a className={className} href={`#${LOG_ID}`} onClick={openLog}>{text("feed.mention")}</a>;

/** `isAlone`: nothing was received, so a message that the page has completed is nothing special. */
function Row({ line, isAlone, isAdded }: { line: LogLine; isAlone: boolean; isAdded: boolean }) {
  const fateStyle = line.fates.length === 0 ? styles.plain : line.fates[0] === "filled" && isAlone ? "" : styles.odd;
  return (
    <li className={styles.row} tabIndex={isAdded ? -1 : undefined}>
      <span className={styles.time}>{line.time && text("plays.time", line.time)}</span>
      {line.team ? <TeamMark team={line.team} isNamed /> : <span />}
      <span>{line.isReplaced ? <s className={styles.old}>{line.text}</s> : line.text}</span>
      <span className={styles.when}>{timesTextOf(line)}</span>
      <span className={`${styles.fate} ${fateStyle}`}>{fatesTextOf(line)}</span>
    </li>
  );
}

type Props = { isShown: boolean } & Parameters<typeof linesOf>[0];

/** Every message of the loop, the latest first. Always rendered: what the visitor has opened stays open, even after a loop without the feed. */
export default function FeedLog({ isShown, ...source }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [isWhole, setIsWhole] = useState(false);
  const headRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const hasFocus = useRef(false); // something under the title has it, even if the window does not

  // A new loop has removed what had the focus: the title takes it.
  useLayoutEffect(() => {
    if (!hasFocus.current || document.activeElement !== document.body) return;
    hasFocus.current = false;
    headRef.current?.focus({ preventScroll: true });
  });

  if (!isShown) return null;
  const lines = linesOf(source);
  const isAlone = lines.every((line) => line.at === null);

  function showAll() {
    flushSync(() => setIsWhole(true));
    const added = listRef.current?.children[MAX_LINES];
    if (!(added instanceof HTMLElement)) return;
    added.focus({ preventScroll: true });
    added.scrollIntoView({ block: "nearest" });
  }

  return (
    <details id={LOG_ID} className={styles.log} open={isOpen} onToggle={(e) => setIsOpen(e.currentTarget.open)}>
      <summary ref={headRef} className={styles.head}>
        <svg className={styles.arrow} viewBox="0 0 12 12" aria-hidden="true"><path d="M3.5 1.5L8 6l-4.5 4.5" /></svg>
        <h2 className={styles.title}>{text("log.title")}</h2>
        <span className={styles.counts}>{countsTextOf(lines)}</span>
      </summary>
      <div onFocus={() => { hasFocus.current = true; }} onBlur={(e) => { hasFocus.current = document.activeElement === e.target; }}>
        <p className={styles.note}>{text("log.about")}</p>
        <ol ref={listRef} className={styles.list}>
          {(isWhole ? lines : lines.slice(0, MAX_LINES)).map((line, i) =>
            <Row key={line.id} line={line} isAlone={isAlone} isAdded={i >= MAX_LINES} />)}
        </ol>
        {!isWhole && lines.length > MAX_LINES && (
          <button type="button" className={styles.all} onClick={showAll}>{text("log.all", { count: lines.length })}</button>
        )}
      </div>
    </details>
  );
}
