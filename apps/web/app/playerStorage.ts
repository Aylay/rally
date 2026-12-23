// playerStorage.ts — remembers the player of this tab, so that a reload gives the nickname back.
// sessionStorage can be refused by the browser, or hold anything: the app works without it.
import { checkNickname } from "@rally/engine";

const KEY = "rally.player";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SavedPlayer = { name: string; token: string };

/** The saved player, or null if there is none or if the entry is not valid. */
function readPlayer(): SavedPlayer | null {
  try {
    const { name, token } = JSON.parse(sessionStorage.getItem(KEY) ?? "null") ?? {};
    if (typeof name !== "string" || typeof token !== "string" || !UUID.test(token)) return null;
    const nickname = checkNickname(name);
    return nickname.ok ? { name: nickname.name, token } : null;
  } catch {
    return null;
  }
}

let atLoad: SavedPlayer | null | undefined;

/** The player saved when the page was loaded, read once: later changes do not alter it. */
export const playerAtLoad = () => (atLoad === undefined ? (atLoad = readPlayer()) : atLoad);

export function savePlayer({ name, token }: SavedPlayer) {
  try { sessionStorage.setItem(KEY, JSON.stringify({ name, token })); } catch { /* the page still knows the player */ }
}

export function forgetPlayer() {
  try { sessionStorage.removeItem(KEY); } catch { /* nothing was saved */ }
}
