import { expect, test } from "@playwright/test";
import { wordsOf } from "../app/pickText";
import { playTextOf } from "../app/playText";
import { aroundOf, ordinalOf, partsOf, text } from "../app/texts";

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

test("the text around a value", () => {
  expect(aroundOf("header.points", "points", { points: 10 })).toEqual(["", "10", " pts"]);
  expect(aroundOf("score.lastPlay", "player", { points: 1, player: "De Colo" })).toEqual(["+1 ", "De Colo", ""]);
});

test("the dash of a basket is displayed as a comma, and nothing else changes", () => {
  for (const shown of ["Kay, 2 pts", "Mills, 3 pts", "Mills, free throw", "Labeyrie, dunk", "Kay, 2 pts (and-one)",
    "Ingles, layup", "Fournier, floater", "Kay, tip-in", "Mills, three from the corner"]) {
    expect(playTextOf(shown.replace(", ", " \u2014 "))).toBe(shown);
  }
  for (const same of ["a\u2014b", "a \u2013 b", "a - b", "M'Baye"]) expect(playTextOf(same)).toBe(same);
});

test("the ordinals", () => {
  expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinalOf))
    .toEqual(["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th"]);
});
