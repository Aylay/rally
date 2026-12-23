import { expect, test } from "@playwright/test";
import { wordsOf } from "../app/pickText";
import { partsOf, text } from "../app/texts";

test("a text is filled with its values", () => {
  expect(text("score.lead", { team: "France", margin: 0 })).toBe("France by 0");
});

test("a missing value is an error", () => {
  expect(() => text("score.lead", { team: "France" })).toThrow('Text "score.lead": no value for "margin"');
  expect(() => text("header.points")).toThrow('no value for "points"');
});

test("the bar becomes a space, and splits the sentence in bold from the rest", () => {
  expect(text("pick.saved")).toBe("Pick saved. You can change it until picks close.");
  expect(partsOf("pick.miss", { answer: "Ingles", pick: "Mills" })).toEqual(["Ingles.", "You picked Mills."]);
});

test("a value is never read as a part of the text", () => {
  expect(partsOf("pick.miss", { answer: "a|b", pick: "$& {answer}" })).toEqual(["a|b.", "You picked $& {answer}."]);
});

test("a visitor who has picked is invited to join only when it is possible", () => {
  for (const view of ["hidden", "solo-offline", "local-replay"] as const) {
    expect(wordsOf("pick-solo", { view, hasOthers: false })).toBe("pick.soloOnly");
  }
  for (const view of ["form", "joining"] as const) {
    expect(wordsOf("pick-solo", { view, hasOthers: false })).toBe("pick.soloVisitor");
  }
});
