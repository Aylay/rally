// texts.ts — every text of the interface, read from texts.json.
import TEXTS from "./texts.json";

export type TextId = keyof typeof TEXTS;
export type TextValues = Record<string, string | number>;

/**
 * The text in one or two parts: "|" separates a first sentence, shown in bold, from the rest.
 * A missing value is an error, so that a text never shows a gap.
 */
export function partsOf(id: TextId, values: TextValues = {}): string[] {
  return TEXTS[id].split("|").map((part) => part.replace(/\{(\w+)\}/g, (_, name: string) => {
    if (!Object.hasOwn(values, name)) throw new Error(`Text "${id}": no value for "${name}"`);
    return String(values[name]);
  }));
}

export const text = (id: TextId, values?: TextValues) => partsOf(id, values).join(" ");

/** The text around one of its values, which gets a style of its own: before, the value, after. */
export function aroundOf(id: TextId, name: string, values: TextValues): [before: string, value: string, after: string] {
  const mark = `{${name}}`;
  const [before, after] = text(id, { ...values, [name]: mark }).split(mark);
  return [before, String(values[name]), after];
}
