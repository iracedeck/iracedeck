import { describe, expect, it } from "vitest";

import { firstNameSlug } from "./other-driver.js";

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
