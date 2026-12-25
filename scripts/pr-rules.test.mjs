import { describe, expect, it } from "vitest";

import { isExempt, prFiles, prProblems } from "./pr-rules.mjs";

const HOME = { full_name: "iracedeck/iracedeck" };
const pr = (over = {}) => ({
  user: { login: "someone" },
  head: { ref: "feature/1-x", repo: HOME },
  base: { ref: "master", repo: HOME },
  ...over,
});

describe("prProblems", () => {
  it("passes a title in form on a PR without a spec", () => {
    expect(prProblems("feat(actions): add a thing (#12)", ["scripts/x.mjs", "docs/x.md"])).toEqual([]);
  });

  it.each(["add a thing (#12)", "feat(actions): add a thing", "Feat: add a thing (#12)", "", undefined])(
    "refuses the title %j",
    (title) => expect(prProblems(title, [])).toEqual([expect.stringMatching(/^PR title/)]),
  );

  it("names every spec the PR carries, beside a bad title", () => {
    const problems = prProblems("wip", ["docs/superpowers/specs/2026-01-01-issue-1-x.md", "a.ts"]);
    expect(problems).toHaveLength(2);
    expect(problems[1]).toMatch(/2026-01-01-issue-1-x\.md$/);
  });
});

describe("isExempt", () => {
  it("leaves Dependabot and this repository's release merges alone, and nothing else", () => {
    expect(isExempt(pr())).toBe(false);
    expect(isExempt(pr({ user: { login: "dependabot[bot]" } }))).toBe(true);
    expect(isExempt(pr({ head: { ref: "release/3.12", repo: HOME } }))).toBe(true);
    expect(isExempt(pr({ head: { ref: "release/3.12", repo: HOME }, base: { ref: "feature/1-x", repo: HOME } }))).toBe(
      false,
    );
    const toRelease = { base: { ref: "release/3.12", repo: HOME } };
    expect(isExempt(pr({ ...toRelease, head: { ref: "master", repo: HOME } }))).toBe(true);
    expect(isExempt(pr({ ...toRelease, head: { ref: "master", repo: { full_name: "fork/iracedeck" } } }))).toBe(false);
    expect(isExempt(pr(toRelease))).toBe(false);
    expect(isExempt(pr({ head: { ref: "release/3.12", repo: { full_name: "fork/iracedeck" } } }))).toBe(false);
    expect(isExempt(pr({ head: { ref: "release/3.12", repo: null } }))).toBe(false);
  });
});

describe("prFiles", () => {
  it("reads every page, with a renamed file's old path", () => {
    const pages = [
      Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}` })),
      [{ filename: "b", previous_filename: "a" }],
    ];
    const files = prFiles((at) => pages[Number(/&page=(\d+)$/.exec(at)[1]) - 1], "o/r", 7, 101);
    expect(files).toHaveLength(102);
    expect(files.slice(-2)).toEqual(["b", "a"]);
  });

  it("throws rather than judge a list it could not read", () => {
    expect(() => prFiles(() => undefined, "o/r", 7, 1)).toThrow(/could not read page 1/);
  });

  it("throws when GitHub lists fewer files than the PR changes", () => {
    const full = Array.from({ length: 100 }, () => ({ filename: "f" }));
    expect(() => prFiles(() => full, "o/r", 7, 3001)).toThrow(/lists 3000 of the 3001 files/);
    expect(() => prFiles(() => [], "o/r", 7, undefined)).toThrow(/lists 0/);
  });
});
