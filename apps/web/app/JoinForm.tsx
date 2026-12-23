import { useId } from "react";
import { text, type TextId } from "./texts";
import type { NameError, RoomView } from "./useRallyRoom";
import styles from "./JoinForm.module.css";

const NAME_ERRORS: Record<NameError, TextId> = {
  taken: "join.taken",
  length: "join.length",
  charset: "join.charset",
  reserved: "join.reserved",
};

type Props = {
  view: RoomView;
  name: string;
  setName: (name: string) => void;
  nameError: NameError | null;
  join: () => void;
};

export default function JoinForm({ view, name, setName, nameError, join }: Props) {
  const fieldId = useId(), errorId = useId();
  const isShown = view === "form" || view === "joining" || view === "waiting";
  const error = view === "form" ? nameError : null;
  return (
    <div className={isShown ? styles.join : undefined}>
      {isShown && <>
        {view !== "waiting" && <p className={styles.invite}>{text("join.invite")}</p>}
        <form className={styles.form} onSubmit={(event) => { event.preventDefault(); join(); }}>
          <label className="sr" htmlFor={fieldId}>{text("join.label")}</label>
          <input id={fieldId} className={styles.field} value={name} onChange={(event) => setName(event.target.value)}
                 placeholder={text("join.label")} autoComplete="off" disabled={view !== "form"}
                 aria-invalid={error !== null} aria-describedby={errorId} />
          {/* The press keeps the focus in the field: on a phone, the prediction would come back over the button before the click. */}
          <button type="submit" className={styles.button} disabled={view !== "form" || !name.trim()}
                  onMouseDown={(event) => event.preventDefault()}>
            {text(view === "joining" ? "join.pending" : "join.button")}
          </button>
        </form>
      </>}
      {/* Always rendered, so that a change is announced. */}
      <p role="status" id={errorId} data-status="join" className={styles.error}>{error && text(NAME_ERRORS[error])}</p>
    </div>
  );
}
