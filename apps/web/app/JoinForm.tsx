import { useEffect, useId, useRef, type RefObject } from "react";
import ErrorMark from "./ErrorMark";
import { text, type TextId } from "./texts";
import type { Refusal, RoomView } from "./useRallyRoom";
import styles from "./JoinForm.module.css";

const REFUSALS: Record<Refusal["reason"], TextId> = {
  taken: "join.taken",
  length: "join.length",
  charset: "join.charset",
  reserved: "join.reserved",
};

type Props = {
  view: RoomView;
  name: string;
  setName: (name: string) => void;
  refusal: Refusal | null;
  join: () => void;
  exitRef: RefObject<HTMLElement | null>; // takes the focus when the form goes away with it
};

export default function JoinForm({ view, name, setName, refusal, join, exitRef }: Props) {
  const fieldId = useId(), errorId = useId();
  const zoneRef = useRef<HTMLDivElement>(null), fieldRef = useRef<HTMLInputElement>(null), buttonRef = useRef<HTMLButtonElement>(null);
  const isSubmitted = useRef(false); // until the player gets in, or is refused
  const isShown = view === "form" || view === "joining" || view === "waiting";
  const error = view === "form" ? refusal : null;

  /** The focus is in the form, or nowhere: a field that is disabled or removed loses it. */
  function hasFocus() {
    const { activeElement } = document;
    return !activeElement || activeElement === document.body || zoneRef.current?.contains(activeElement) === true;
  }

  function submit() {
    // A press leaves the focus where it was. From here on, a focus outside the form is a choice of the player.
    if (!zoneRef.current?.contains(document.activeElement)) buttonRef.current?.focus({ preventScroll: true });
    isSubmitted.current = true;
    join();
  }

  useEffect(() => {
    if (!refusal) return;
    isSubmitted.current = false;
    if (refusal.isAnswer && hasFocus()) fieldRef.current?.focus();
  }, [refusal]);

  useEffect(() => {
    if (view !== "joined" || !isSubmitted.current) return;
    isSubmitted.current = false;
    if (hasFocus()) exitRef.current?.focus({ preventScroll: true });
  }, [view, exitRef]);

  return (
    <div ref={zoneRef} className={isShown ? styles.join : undefined}>
      {isShown && <>
        {view !== "waiting" && <p className={styles.invite}>{text("join.invite")}</p>}
        <form className={styles.form} onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <label className="sr" htmlFor={fieldId}>{text("join.label")}</label>
          <input ref={fieldRef} id={fieldId} className={styles.field} value={name} onChange={(event) => setName(event.target.value)}
                 placeholder={text("join.label")} autoComplete="off" disabled={view !== "form"}
                 aria-invalid={error !== null} aria-describedby={errorId} />
          {/* The press keeps the focus in the field: on a phone, the prediction would come back over the button before the click. */}
          <button ref={buttonRef} type="submit" className={styles.button} disabled={view !== "form"}
                  onMouseDown={(event) => event.preventDefault()}>
            {text(view === "joining" ? "join.pending" : "join.button")}
          </button>
        </form>
      </>}
      {/* Always rendered, so that a change is announced. */}
      <p role="alert" id={errorId} data-status="join" className={styles.error}>
        {error && <><ErrorMark /><span>{text(REFUSALS[error.reason])}</span></>}
      </p>
    </div>
  );
}
