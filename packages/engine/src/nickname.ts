// nickname.ts — which nicknames are valid, and when two of them are the same.

const MIN_LENGTH = 2, MAX_LENGTH = 20;

// Latin letters (with their accents) and digits, separated by single spaces or hyphens.
const CHARSET = /^[\p{Script=Latin}\p{M}0-9]+(?:[ -][\p{Script=Latin}\p{M}0-9]+)*$/u;

// Names of the bots, and labels that the interface uses.
const RESERVED = new Set(["chalk", "flip", "rebel", "you", "cpu"]);
const isReserved = (canonical: string) => RESERVED.has(canonical) || /^cpu[ -]/.test(canonical);

export type NicknameCheck =
  | { ok: true; name: string; canonical: string }
  | { ok: false; reason: "length" | "charset" | "reserved" };

/** The nickname as displayed: composed accents, no outer spaces, single inner spaces. */
export const normalizeNickname = (raw: string): string =>
  raw.normalize("NFC").trim().replace(/\s+/g, " ");

/** The key for uniqueness: two nicknames that differ only by case, or by the width of their letters, are the same. */
export const canonicalNickname = (name: string): string =>
  normalizeNickname(name).normalize("NFKC").toLowerCase(); // not toLocaleLowerCase: the result must not depend on the machine

/** Validates a raw input. Stops at the first defect: length, then charset, then reserved. */
export function checkNickname(raw: string): NicknameCheck {
  const name = normalizeNickname(raw);
  const length = [...name].length; // code points, not UTF-16 units
  if (length < MIN_LENGTH || length > MAX_LENGTH) return { ok: false, reason: "length" };
  if (!CHARSET.test(name)) return { ok: false, reason: "charset" };
  const canonical = canonicalNickname(name);
  if (isReserved(canonical)) return { ok: false, reason: "reserved" };
  return { ok: true, name, canonical };
}
