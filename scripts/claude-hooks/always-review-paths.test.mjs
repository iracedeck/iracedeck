import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { ALWAYS_REVIEW_PATHS, isAlwaysReviewPath } from "./always-review-paths.mjs";

describe("isAlwaysReviewPath", () => {
  it("takes the gate, the guards and what stores settings", () => {
    for (const file of [
      "scripts/claude-hooks/merge-gate.mjs",
      "scripts/claude-hooks/__fixtures__/x.json",
      "scripts/fix-evidence.mjs",
      "packages/persisted-file/src/index.ts",
      "packages/settings/src/settings-store.ts",
      undefined,
    ])
      expect(isAlwaysReviewPath(file), String(file)).toBe(true);
  });

  it("leaves out tests and everything else", () => {
    for (const file of [
      "scripts/claude-hooks/merge-gate.test.mjs",
      "packages/persisted-file/src/x.test-support.ts",
      "packages/settings/src/index.ts",
      "packages/persisted-file/package.json",
      "scripts/claude-hooksx/a.mjs",
      "x/scripts/merge-pr.mjs",
    ])
      expect(isAlwaysReviewPath(file), file).toBe(false);
  });
});

it("keeps a file on the list whatever its name holds", () =>
  expect(isAlwaysReviewPath("scripts/claude-hooks/a\nb.mjs")).toBe(true));

describe("the list", () => {
  const root = path.join(import.meta.dirname, "../..");

  it("names only what exists, so a file that moves takes its entry along", () => {
    for (const glob of ALWAYS_REVIEW_PATHS)
      expect(existsSync(path.join(root, glob.replace(/\/\*\*$/, ""))), glob).toBe(true);
  });

  it("is the one the review-process skill states", () => {
    const skill = readFileSync(path.join(root, ".claude/skills/review-process/SKILL.md"), "utf8").split(/\r?\n/);
    const start = skill.indexOf("## Small fixes skip the second PR review (#2213)");
    expect(start).toBeGreaterThan(-1);
    const section = skill.slice(
      start + 1,
      skill.findIndex((l, i) => i > start && /^## /.test(l)),
    );
    const first = section.findIndex((l) => l.startsWith("- `"));
    const items = section.slice(
      first,
      section.findIndex((l, i) => i > first && !l.startsWith("- ")),
    );
    const stated = items.flatMap((l) => [...l.matchAll(/`([^`]+)`/g)].map((m) => m[1]));
    expect(stated.sort()).toEqual([...ALWAYS_REVIEW_PATHS].sort());
  });
});
