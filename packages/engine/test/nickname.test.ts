import { describe, expect, test } from "vitest";
import { canonicalNickname, checkNickname, normalizeNickname } from "../src/index";

describe("nickname", () => {
  test.each([
    { raw: "Chloé", canonical: "chloé" },
    { raw: "a b", canonical: "a b" },
    { raw: "constructor", canonical: "constructor" },
    { raw: "Jean-Luc 2", canonical: "jean-luc 2" },
    { raw: "x".repeat(20), canonical: "xxxxxxxxxxxxxxxxxxxx" },
    { raw: "cpux", canonical: "cpux" },
  ])("accepts $raw", ({ raw, canonical }) => {
    expect(checkNickname(raw)).toEqual({ ok: true, name: raw, canonical });
  });

  test("treats a combining accent like the composed letter", () => {
    expect(checkNickname("Chloe\u0301")).toEqual({ ok: true, name: "Chlo\u00e9", canonical: "chlo\u00e9" });
  });

  test("trims the outer spaces and reduces the inner ones", () => {
    expect(normalizeNickname("  a   b ")).toBe("a b");
    expect(checkNickname("  a   b ")).toEqual({ ok: true, name: "a b", canonical: "a b" });
  });

  test("ignores case for uniqueness, and keeps the case that was typed", () => {
    expect(canonicalNickname("Cobra")).toBe("cobra");
    expect(canonicalNickname("cobra")).toBe("cobra");
    expect(checkNickname("Cobra")).toEqual({ ok: true, name: "Cobra", canonical: "cobra" });
  });

  test.each([
    { reason: "length", raws: ["", "a", "x".repeat(21)] },
    { reason: "charset", raws: ["-a", "a--b", "a_b", "Иван", "🏀🏀", "cha\u200blk"] },
    { reason: "reserved", raws: ["Chalk", "FLIP", "You", "cpu", "CPU 1", "cpu-x"] },
  ])("refuses for its $reason", ({ reason, raws }) => {
    for (const raw of raws) expect({ raw, ...checkNickname(raw) }).toEqual({ raw, ok: false, reason });
  });

  test("ignores the width of the letters for uniqueness, and keeps the letters that were typed", () => {
    expect(checkNickname("Ｃｏｂｒａ")).toEqual({ ok: true, name: "Ｃｏｂｒａ", canonical: "cobra" });
    expect(checkNickname("Ｃｈａｌｋ")).toEqual({ ok: false, reason: "reserved" });
  });

  test("counts code points, not UTF-16 units", () => {
    // 11 emojis are 22 UTF-16 units: the length is valid, the characters are not.
    expect(checkNickname("🏀".repeat(11))).toEqual({ ok: false, reason: "charset" });
    expect(checkNickname("🏀")).toEqual({ ok: false, reason: "length" });
  });
});
