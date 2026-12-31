import { describe, expect, it } from "vitest";

import { firstNameSlug, otherDriverNameRef } from "./other-driver.js";

describe("firstNameSlug", () => {
  it.each([
    ["André", "andre"],
    ["ADAM", "adam"],
    ["Jørgen", "jorgen"],
    ["Łukasz", "lukasz"],
    ["ĐORĐE", "dorde"],
    ["Weiß", "weiss"],
    ["Bjærke", "bjaerke"],
    ["Jean-Luc", null],
    ["", null],
    [null, null],
  ])("files %j as %j", (name, slug) => {
    expect(firstNameSlug(name)).toBe(slug);
  });
});

describe("otherDriverNameRef", () => {
  const engine = { recordedBases: () => new Set(["mate", "matt"]) };

  it("never calls a driver by a word the user is addressed with", () => {
    expect(otherDriverNameRef(engine, "Matt")).toBe("pool:names/matt");
    expect(otherDriverNameRef(engine, "Máté")).toBeNull();
    expect(otherDriverNameRef(engine, "Mate")).toBeNull();
  });
});
