"use client";
// Presence — DISPLAY only. The rules live in useRallyRoom; this component receives
// everything through its props.
import type { NameError, RoomView } from "./useRallyRoom";

const C = { panel: "#0e141d", line: "#202a38", ink: "#f1efe9", muted: "#828c9c", live: "#ff5640", win: "#34e29a" };

const VIEW_TEXTS: Partial<Record<RoomView, string>> = {
  "local-replay": "Playing a local replay. Not synced with other visitors.",
  "rejoining": "Getting your spot back…",
  "reconnecting": "Connection lost. Reconnecting…",
  "solo-offline": "Shared play is unavailable. You're playing solo against the CPUs.",
};
const NAME_ERROR_TEXTS: Record<NameError, string> = {
  taken: "that name is taken — try another.",
  length: "Use 2 to 20 characters.",
  charset: "Use letters and numbers, with single spaces or hyphens between them.",
  reserved: "That name is reserved. Try another.",
};
const REPLACED_TEXT = "You're now playing in another tab.";
const SOLO_PICK_TEXT = "Playing solo. Join to get on the shared board.";

type Props = {
  view: RoomView;
  roster: string[];
  name: string;
  setName: (n: string) => void;
  nameError: NameError | null;
  isReplaced: boolean;
  hasPick: boolean; // a choice in the current loop
  me: string | null;
  join: () => void;
};

const mono: React.CSSProperties = { fontFamily: "'IBM Plex Mono', monospace" };
const wrap: React.CSSProperties = {
  display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap",
  background: C.panel, border: `1px solid ${C.line}`, borderRadius: 12,
  padding: "10px 14px", marginBottom: 18, minHeight: 22,
};

export default function Presence({ view, roster, name, setName, nameError, isReplaced, hasPick, me, join }: Props) {
  const isForm = view === "form" || view === "joining" || view === "waiting";
  const canJoin = view === "form" && !!name.trim();
  const others = roster.filter((r) => r !== me);

  // Under the form, at most one text.
  const formText = view !== "form" ? ""
    : nameError ? NAME_ERROR_TEXTS[nameError]
    : isReplaced ? REPLACED_TEXT
    : hasPick ? SOLO_PICK_TEXT
    : "";
  const text = VIEW_TEXTS[view] ?? formText;

  return (
    <div style={view === "hidden" ? undefined : wrap}>
      {view === "joined" && <>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 7, ...mono, fontSize: 12, letterSpacing: "0.1em", color: C.win }}>
          <span style={{ width: 8, height: 8, borderRadius: 99, background: C.win }} />
          {roster.length} WATCHING
        </span>
        <span style={{ color: C.muted, fontSize: 13 }}>
          <b style={{ color: C.ink }}>{me}</b><span style={{ color: C.muted }}> (you)</span>
          {others.length > 0 && <> · {others.join(" · ")}</>}
        </span>
      </>}

      {isForm && <>
        <span style={{ color: C.muted, fontSize: 13, ...mono, letterSpacing: "0.06em" }}>
          {view === "waiting" ? "CONNECTING…" : "JOIN THE GAME"}
        </span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && join()}
          placeholder="your name"
          disabled={view !== "form"}
          style={{ background: "#0a0d12", border: `1px solid ${C.line}`, borderRadius: 8, color: C.ink,
                   padding: "6px 10px", fontSize: 13, outline: "none", width: 140 }}
        />
        <button
          onClick={join}
          disabled={!canJoin}
          style={{ background: canJoin ? C.ink : "#1b222c", color: canJoin ? "#0a0d12" : C.muted,
                   border: "none", borderRadius: 8, padding: "6px 14px", fontSize: 13, fontWeight: 700,
                   cursor: canJoin ? "pointer" : "default" }}
        >
          {view === "joining" ? "Joining…" : "Join"}
        </button>
      </>}

      {/* Always rendered, so that a change is announced. Empty, it leaves the layout untouched. */}
      <span role="status" style={{ position: text ? "static" : "absolute", flexBasis: isForm ? "100%" : "auto",
                                   fontSize: isForm ? 12 : 13, color: formText && nameError ? C.live : C.muted }}>
        {text}
      </span>
    </div>
  );
}
