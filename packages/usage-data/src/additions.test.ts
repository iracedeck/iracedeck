import { describe, expect, it } from "vitest";

import { additionsSince, type UsageDataAddition } from "./additions.js";

const ADDITIONS: readonly UsageDataAddition[] = [
  { version: "3.13.0", text: "Newer.", fields: ["b"] },
  { version: "3.12.0", text: "Older.", fields: ["a"] },
];

const versionsSince = (asked: unknown): string[] => additionsSince(ADDITIONS, asked).map(({ version }) => version);

describe("additionsSince", () => {
  it.each([
    ["3.11.0", ["3.13.0", "3.12.0"]],
    ["3.12.0", ["3.13.0"]],
    ["3.12.4", ["3.13.0"]],
    ["3.13.0", []],
    ["4.0.0", []],
    // A yes given in a pre-release came before the release was complete.
    ["3.12.0-rc.1", ["3.13.0", "3.12.0"]],
  ])("a yes given in %s leaves %j to tell", (asked, expected) => {
    expect(versionsSince(asked)).toEqual(expected);
  });

  it.each([undefined, null, "", "weird", true])("tells all of them when the stored version is %j", (asked) => {
    expect(versionsSince(asked)).toEqual(["3.13.0", "3.12.0"]);
  });

  it("answers the version and the sentence alone, in the list's order", () => {
    expect(additionsSince(ADDITIONS, "3.12.0")).toEqual([{ version: "3.13.0", text: "Newer." }]);
  });
});
