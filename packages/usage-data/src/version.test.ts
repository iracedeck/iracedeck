import { describe, expect, it } from "vitest";

import { isDevVersion, isNewerVersion } from "./version.js";

describe("isNewerVersion", () => {
  // The precedence example of the SemVer 2.0 specification, §11.
  const ladder = [
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-alpha.beta",
    "1.0.0-beta",
    "1.0.0-beta.2",
    "1.0.0-beta.11",
    "1.0.0-rc.1",
    "1.0.0",
    "1.0.1",
    "1.1.0",
    "2.0.0",
  ];

  it.each(ladder.slice(1).map((version, i) => [version, ladder[i]]))("%s is newer than %s", (newer, older) => {
    expect(isNewerVersion(newer, older)).toBe(true);
    expect(isNewerVersion(older, newer)).toBe(false);
  });

  it("is not newer than itself, build metadata ignored", () => {
    expect(isNewerVersion("3.11.0", "3.11.0")).toBe(false);
    expect(isNewerVersion("3.11.0+abc", "3.11.0")).toBe(false);
  });

  it("orders the plugin's own versions", () => {
    expect(isNewerVersion("3.11.0", "3.11.0-rc.2")).toBe(true);
    expect(isNewerVersion("3.11.0-rc.10", "3.11.0-rc.9")).toBe(true);
    expect(isNewerVersion("3.10.4", "3.11.0-dev.0")).toBe(false);
  });

  it("counts any difference as newer when a version does not parse", () => {
    expect(isNewerVersion("weird", "3.11.0")).toBe(true);
    expect(isNewerVersion("weird", "weird")).toBe(false);
  });
});

describe("isDevVersion", () => {
  it.each([
    ["3.11.0-dev.0", true],
    ["3.11.0-dev", true],
    ["3.11.0", false],
    ["3.11.0-rc.1", false],
    ["3.11.0-devel", false],
    ["not a version", true],
  ])("%s is %s", (version, expected) => {
    expect(isDevVersion(version)).toBe(expected);
  });
});
