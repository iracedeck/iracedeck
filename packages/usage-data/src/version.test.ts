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

  // SemVer 2.0 §9 and §10: a numeric pre-release identifier has no leading
  // zero, and no identifier, pre-release or build, is empty. Such a string is
  // no version, so it counts as a development build.
  it.each([
    "3.11.0-01",
    "3.11.0-rc.01",
    "3.11.0-rc..1",
    "3.11.0-",
    "3.11.0+",
    "3.11.0+.",
    "3.11.0+a..b",
    "3.11.0+a.",
    "03.11.0",
  ])("%s is no version, so it counts as a development build", (version) => {
    expect(isDevVersion(version)).toBe(true);
  });

  it.each(["3.11.0+001", "3.11.0-0", "3.11.0-rc.0", "3.11.0-0a", "3.11.0-rc.1+build.001"])(
    "%s is a valid version, not a development build",
    (version) => {
      expect(isDevVersion(version)).toBe(false);
    },
  );
});
