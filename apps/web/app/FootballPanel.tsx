import { useLayoutEffect, useRef, type FocusEvent } from "react";
import type { FootballAnswer, FootballQuestion } from "@rally/engine";
import ErrorMark from "./ErrorMark";
import { answerTextOf, isTeam, optionsOf, wordsOfQuestion, type Clubs } from "./footballQuestions";
import { choiceOf, isErrorText, pickTextOf, wordsOf, type PickEntry, type PlayMode } from "./pickText";
import PickMark from "./PickMark";
import { INK, Mark } from "./SportParts";
import { partsOf, text } from "./texts";
import type { RoomView } from "./useRallyRoom";
import styles from "./FootballPanel.module.css";

const LONG_NAME = 8; // characters: a longer one is written smaller

type OptionProps = { answer: FootballAnswer; clubs: Clubs; pick: string | null; isHeld: boolean; onClick: () => void };

/** An answer: full until I have picked, then mine alone is. While the score is on hold, it keeps the focus but does nothing. */
function Option({ answer, clubs, pick, isHeld, onClick }: OptionProps) {
  const isMine = answer === pick, isFull = isMine || pick === null, name = answerTextOf(answer, clubs);
  return (
    <button type="button" aria-pressed={isMine} aria-disabled={isHeld} onClick={isHeld ? undefined : onClick} data-option={answer}
            className={[styles.option, isFull && (isTeam(answer) ? styles[answer] : styles.plain), isMine && styles.mine, name.length > LONG_NAME && styles.long].filter(Boolean).join(" ")}>
      {isMine ? <PickMark mark="check" className={styles.check} /> : !isFull && isTeam(answer) && <Mark side={answer} />}
      <span>{name}</span>
    </button>
  );
}

const Tab = ({ question, isShown, hasPick, onClick }: { question: FootballQuestion; isShown: boolean; hasPick: boolean; onClick: () => void }) => (
  <button type="button" aria-pressed={isShown} onClick={onClick} className={styles.tab} data-tab={question.id}>
    <span>{wordsOfQuestion(question).tab}</span>
    {hasPick ? <><PickMark mark="check" className={styles.picked} /><span className="sr"> {text("board.picked")}</span></> : <span className={styles.dot} />}
  </button>
);

/** When the element that has the focus goes away with its question, the title of the next one takes it. */
function useKeptFocus() {
  const titleRef = useRef<HTMLHeadingElement>(null), focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    if (!document.activeElement || document.activeElement === document.body) titleRef.current?.focus({ preventScroll: true });
  });
  return {
    titleRef,
    zone: {
      onFocus: ({ target }: FocusEvent) => { focused.current = target; },
      // Removed from the page, an element may lose the focus first: it is only forgotten if it is still there afterwards.
      onBlur: ({ target }: FocusEvent) => queueMicrotask(() => { if (target.isConnected && focused.current === target) focused.current = null; }),
    },
  };
}

type Props = {
  questions: FootballQuestion[]; // open, in the order of the engine
  shown: FootballQuestion | undefined;
  entries: ReadonlyMap<string, PickEntry>;
  clubs: Clubs;
  mode: PlayMode;
  view: RoomView;
  isHeld: boolean; // the score is on hold: no pick is accepted
  onShow: (id: string) => void;
  onPick: (id: string, answer: string) => void;
};

/** The open predictions of a football match, one at a time. */
export default function FootballPanel({ questions, shown, entries, clubs, mode, view, isHeld, onShow, onPick }: Props) {
  const { titleRef, zone } = useKeptFocus();
  const entry = (shown && entries.get(shown.id)) ?? {}, pick = choiceOf(entry);
  const pickText = !shown ? null : isHeld ? "pick-hold" : pickTextOf(entry, "open", mode), isError = isErrorText(pickText);
  // The choices of the others are never sent: nothing tells whether someone has picked.
  const [first, rest] = pickText ? partsOf(wordsOf(pickText, { view, hasOthers: false })) : [];
  const words = shown && wordsOfQuestion(shown), options = shown ? optionsOf(shown) : [];
  const layout = [styles.options, options.length > 2 ? styles.three : styles.two, options.includes("level") && styles.level].filter(Boolean).join(" ");
  return (
    <section aria-label={text("a11y.panel")} className={`prediction ${INK} ${styles.panel}`} {...zone}>
      <div className={styles.content}>
        {shown && words && <>
          <div className={styles.top} data-panel-top=""><span>{words.where}</span>{" "}<span className={styles.closes}>{words.closes}</span></div>
          {/* Out of the keyboard order: it only takes the focus that a question loses when it closes. */}
          <h2 ref={titleRef} tabIndex={-1} className={styles.title}>{words.title}</h2>
          <div className={layout}>
            {options.map((answer) => <Option key={`${shown.id} ${answer}`} answer={answer} clubs={clubs} pick={pick} isHeld={isHeld} onClick={() => onPick(shown.id, answer)} />)}
          </div>
        </>}
        {/* Always rendered, so that a change is announced. */}
        <p role="status" className={`${styles.status} ${isError ? styles.error : ""}`}>
          {isError && <ErrorMark />}
          <span>{rest === undefined ? first : <><b>{first}</b> {rest}</>}</span>
        </p>
        {shown && (
          <div role="group" aria-label={text("tabs.label")} className={styles.tabs}>
            {questions.map((question) => (
              <Tab key={question.id} question={question} isShown={question === shown} hasPick={choiceOf(entries.get(question.id)) !== null} onClick={() => onShow(question.id)} />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
