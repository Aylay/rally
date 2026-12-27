/** On my choice: a check, or a cross once it is known to be wrong. The text next to it says the same. */
export default function PickMark({ mark, className }: { mark: "check" | "cross"; className: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" data-mark={mark}>
      <path d={mark === "check" ? "M4 13l5.5 5.5L20 6" : "M5 5l14 14M19 5L5 19"} />
    </svg>
  );
}
