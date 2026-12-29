import { describe, expect, it } from "vitest";

import { type AutocompleteItem, bestMatchIndex, filterGroups, foldForSearch } from "./autocomplete-match.js";

const items = (...labels: string[]): AutocompleteItem[] =>
  labels.map((label) => ({ value: label.toLowerCase(), label }));

const GROUPS = [
  { label: "Generic callouts", items: items("Champ", "Driver") },
  { label: "Names", items: items("Marcus", "Rich", "Rickybobby") },
];

const shown = (query: string): Record<string, string[]> =>
  Object.fromEntries(filterGroups(GROUPS, query).map((g) => [g.label, g.items.map((i) => i.label)]));

describe("foldForSearch", () => {
  it.each([
    ["Jürgen", "jurgen"],
    ["Zoltán", "zoltan"],
    ["Jørgen", "jorgen"],
    ["Łukasz", "lukasz"],
    ["ĐORĐE", "dorde"],
    ["Weiß", "weiss"],
    ["Æsir", "aesir"],
    ["  Niklas ", "niklas"],
  ])("folds %s to %s", (text, folded) => {
    expect(foldForSearch(text)).toBe(folded);
  });
});

describe("filterGroups", () => {
  it("keeps every row for an empty query", () => {
    expect(filterGroups(GROUPS, "  ")).toEqual(GROUPS);
  });

  it("matches anywhere in the text, in the order given", () => {
    expect(shown("ri")).toEqual({ "Generic callouts": ["Driver"], Names: ["Rich", "Rickybobby"] });
  });

  it("drops a group with no match", () => {
    expect(shown("bobby")).toEqual({ Names: ["Rickybobby"] });
    expect(shown("xyz")).toEqual({});
  });
});

describe("bestMatchIndex", () => {
  it("prefers the first row that starts with the text", () => {
    expect(bestMatchIndex(items("Driver", "Rich", "Rickybobby"), "ri")).toBe(1);
  });

  it("falls back to the first row", () => {
    expect(bestMatchIndex(items("Marcus", "Champ"), "a")).toBe(0);
  });

  it("is -1 for no rows", () => {
    expect(bestMatchIndex([], "a")).toBe(-1);
  });
});
