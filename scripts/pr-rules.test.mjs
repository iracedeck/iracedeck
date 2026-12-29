import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";

import {
  isExempt,
  prFiles,
  prMessages,
  prProblems,
  releaseMergeProblems,
  specProblem,
  versionProblem,
  versionsIn,
} from "./pr-rules.mjs";

const HOME = { full_name: "iracedeck/iracedeck" };
const pr = (over = {}) => ({
  user: { login: "someone" },
  head: { ref: "feature/1-x", repo: HOME },
  base: { ref: "master", repo: HOME },
  ...over,
});

const SPEC = "docs/superpowers/specs/2026-01-01-issue-1-x.md";
const judge = (title, files, over = {}) => prProblems({ title, files, base: "master", ...over });

describe("prProblems", () => {
  it("passes a title in form on a PR without a spec", () => {
    expect(judge("feat(actions): add a thing (#12)", ["scripts/x.mjs", "docs/x.md"])).toEqual([]);
  });

  it.each(["add a thing (#12)", "feat(actions): add a thing", "Feat: add a thing (#12)", "", undefined])(
    "refuses the title %j",
    (title) => expect(judge(title, [])).toEqual([expect.stringMatching(/^PR title/)]),
  );

  it("names every spec the PR carries, beside a bad title", () => {
    const problems = judge("wip", [SPEC, "a.ts"]);
    expect(problems).toHaveLength(2);
    expect(problems[1]).toMatch(/2026-01-01-issue-1-x\.md$/);
  });

  describe("a spec pull request (#2011)", () => {
    const TITLE = "docs(specs): decide x (#1)";
    const WHOLE = [
      "# X",
      "> **Issue:** #1 · **Supersedes:** _none_ · **Superseded by:** _none_",
      "## Out of scope",
      "## Testing",
      "## Sim boundary",
    ].join("\n\n");

    it("passes specs alone, a new one with its sections and an amended one unread", () => {
      const other = SPEC.replace("issue-1", "issue-2");
      const textOf = (f) => (f === SPEC ? WHOLE : "never read");
      expect(judge(TITLE, [SPEC, other], { added: [SPEC], textOf })).toEqual([]);
    });

    it("names what a new spec lacks", () => {
      expect(judge(TITLE, [SPEC], { added: [SPEC], textOf: () => "# X" })).toEqual([
        expect.stringMatching(/2026-01-01-issue-1-x\.md is missing .*Out of scope.*Testing.*Sim boundary/),
      ]);
    });

    it("asks a new spec for its Sim boundary section (#2077)", () => {
      const textOf = () => WHOLE.replace("## Sim boundary", "## Simulators");
      expect(judge(TITLE, [SPEC], { added: [SPEC], textOf })).toEqual([
        expect.stringMatching(/issue-1-x\.md is missing a Sim boundary section/),
      ]);
      expect(judge(TITLE, [SPEC], { textOf })).toEqual([]);
    });

    it.each([
      "Fixes #1",
      "closes: #1",
      "Resolved iracedeck/iracedeck#1",
      "fix https://github.com/iracedeck/iracedeck/issues/1",
    ])("refuses the closing keyword in %j", (body) =>
      expect(judge(TITLE, [SPEC], { body })).toEqual([expect.stringMatching(/before its work begins/)]),
    );

    it("refuses one in a commit message or the title, which the squash commit carries", () => {
      const problem = [expect.stringMatching(/before its work begins/)];
      expect(judge(TITLE, [SPEC], { messages: ["docs(specs): x", "y\n\nFixes #1"] })).toEqual(problem);
      expect(judge("docs(specs): how we fix #1 (#1)", [SPEC])).toEqual(problem);
    });

    it("refuses the docs(specs) text in the title of a PR without a spec, which CodeRabbit would skip", () => {
      for (const title of [TITLE, "fix(hooks): handle docs(specs): titles (#1)"])
        expect(judge(title, [".claude/rules/specs-and-plans.md"]), title).toEqual([
          expect.stringMatching(/changes no spec/),
        ]);
    });

    it("leaves a mention, and any other PR's keyword, alone", () => {
      expect(judge(TITLE, [SPEC], { body: "Related to #1. This fixes nothing yet." })).toEqual([]);
      expect(judge("feat(actions): x (#1)", ["a.ts"], { body: "Fixes #1" })).toEqual([]);
    });

    it("wants the docs(specs) subject", () => {
      expect(judge("feat(actions): x (#1)", [SPEC])).toEqual([expect.stringMatching(/docs\(specs\)/)]);
    });

    it.each([
      ["another file beside it", [SPEC, "README.md"], {}],
      ["a file in the folder that is no Markdown", ["docs/superpowers/specs/x.mjs"], {}],
      ["a folder below", ["docs/superpowers/specs/a/x.md"], {}],
      ["a release branch", [SPEC], { base: "release/3.12" }],
    ])("refuses %s", (_, files, over) =>
      expect(judge(TITLE, files, over)).toEqual([expect.stringMatching(/on its own/)]),
    );
  });
});

describe("a merge into a release branch (#2113)", () => {
  const VERSIONS = [
    ["package.json", "3.12.0-dev.0"],
    ["packages/a/package.json", "3.12.0-dev.0"],
    ["packages/a/a.sdPlugin/manifest.json", "3.12.0.3338"],
    ["packages/b/b.ulanziPlugin/manifest.json", "3.12.0"],
  ];

  it("keeps the branch's version in every file that carries it", () => {
    const problem = (versions) => versionProblem("release/3.12", "3.12.0-dev.0", versions);
    expect(problem(VERSIONS)).toBeUndefined();
    for (const [i, is] of ["3.13.0-dev.0", "3.13.0-dev.0", "3.13.0.3426", "3.13.0"].entries())
      expect(problem(VERSIONS.map((v, j) => (i === j ? [v[0], is] : v)))).toMatch(
        new RegExp(`off its version 3\\.12\\.0-dev\\.0 in ${VERSIONS[i][0]} \\(${is}\\)\\..*sync/master-into-3\\.12`),
      );
    expect(problem([["packages/b/b.ulanziPlugin/manifest.json", "3.12.01"]])).toMatch(/3\.12\.01/);
    expect(problem(Array.from({ length: 7 }, () => ["package.json", "3.13.0"]))).toMatch(/ and 2 more/);
  });

  it("finds every version file of this repository", () => {
    const found = versionsIn(path.join(import.meta.dirname, ".."));
    const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(found.filter(([file]) => file.endsWith("manifest.json"))).toHaveLength(3);
    expect(versionProblem("release/x", version, found)).toBeUndefined();
  });

  it("brings no spec but as master has it", () => {
    const specs = (files) => new Map(Object.entries(files));
    const judged = (merged) => specProblem(specs(merged), specs({ "a.md": "1" }), specs({ "a.md": "2", "b.md": "3" }));
    // As the branch had it, or as master has it.
    expect(judged({ "a.md": "1", "b.md": "3", "x.png": "9" })).toBeUndefined();
    expect(judged({ "a.md": "2" })).toBeUndefined();
    expect(judged({ "a.md": "9" })).toMatch(/goes to master first.*specs\/a\.md/);
    expect(judged({ "b.md": "3", "c.md": "9" })).toMatch(/: docs\/superpowers\/specs\/c\.md$/);
  });

  describe("as the check reads it", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "pr-rules-"));
    afterAll(() => rmSync(root, { recursive: true, force: true }));
    const write = (file, text) => {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    };
    write("package.json", JSON.stringify({ version: "3.12.0-dev.0" }));
    write("packages/a/package.json", JSON.stringify({ name: "a", version: "3.12.0-dev.0" }));
    const specs = (ref) => `git/trees/${encodeURIComponent(`${ref}:docs/superpowers/specs`)}?recursive=1`;
    const answers = {
      "git/commits/merge": { parents: [{ sha: "before" }, { sha: "head" }] },
      "contents/package.json?ref=before": { content: btoa(JSON.stringify({ version: "3.12.0-dev.0" })) },
      [specs("merge")]: { tree: [{ path: "a.md", sha: "1" }] },
      [specs("before")]: { tree: [] },
      [specs("master")]: { tree: [{ path: "a.md", sha: "1" }] },
    };
    const problems = (over = {}) =>
      releaseMergeProblems({
        read: (at) => ({ ...answers, ...over })[at.replace("repos/o/r/", "")],
        repo: "o/r",
        branch: "release/3.12",
        root,
        mergeSha: "merge",
      });

    // Not as it is now: a run repeated after a release has the old merge checked out.
    it("compares it with the branch at the merge's first parent", () => {
      expect(problems()).toEqual([]);
      const released = { content: btoa(JSON.stringify({ version: "3.12.0" })) };
      expect(problems({ "contents/package.json?ref=before": released })).toEqual([
        expect.stringMatching(/3\.12\.0 in/),
      ]);
      expect(problems({ [specs("master")]: { tree: [] } })).toEqual([expect.stringMatching(/specs\/a\.md/)]);
    });

    it.each(Object.keys(answers))("throws when it cannot read %s", (at) =>
      expect(() => problems({ [at]: undefined })).toThrow(/could not read/),
    );

    it("sees a spec in a subfolder, and throws on a list GitHub cut short", () => {
      const nested = { tree: [...answers[specs("merge")].tree, { path: "nested/b.md", sha: "2" }] };
      expect(problems({ [specs("merge")]: nested })).toEqual([expect.stringMatching(/specs\/nested\/b\.md/)]);
      expect(() => problems({ [specs("merge")]: { ...nested, truncated: true } })).toThrow(/could not read the specs/);
    });

    it("throws on a commit that is no merge", () =>
      expect(() => problems({ "git/commits/merge": { parents: [{ sha: "before" }] } })).toThrow(
        /parents of the merge/,
      ));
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
    expect(isExempt(pr({ ...toRelease, head: { ref: "sync/master-into-3.12", repo: HOME } }))).toBe(true);
    expect(isExempt(pr({ ...toRelease, head: { ref: "sync/master-into-3.11", repo: HOME } }))).toBe(false);
    expect(isExempt(pr(toRelease))).toBe(false);
    expect(isExempt(pr({ head: { ref: "release/3.12", repo: { full_name: "fork/iracedeck" } } }))).toBe(false);
    expect(isExempt(pr({ head: { ref: "release/3.12", repo: null } }))).toBe(false);
  });
});

describe("prMessages", () => {
  const page = (n, message) => Array.from({ length: n }, () => ({ commit: { message } }));

  it("reads every page, and throws on one it cannot read", () => {
    const pages = [page(100, "a"), page(1, "Fixes #1")];
    const read = (at) => pages[Number(/&page=(\d+)$/.exec(at)[1]) - 1];
    expect(prMessages(read, "o/r", 7, 101).at(-1)).toBe("Fixes #1");
    expect(() => prMessages(read, "o/r", 7, 102)).toThrow(/lists 101 of the 102 commits/);
    expect(() => prMessages(read, "o/r", 7, undefined)).toThrow(/lists 101/);
    pages.pop();
    expect(() => prMessages(read, "o/r", 7, 101)).toThrow(/could not read page 2 of the commits/);
  });
});

describe("prFiles", () => {
  it("reads every page, with a renamed file's old path", () => {
    const pages = [
      Array.from({ length: 100 }, (_, i) => ({ filename: `f${i}` })),
      [
        { filename: "b", previous_filename: "a", status: "renamed" },
        { filename: "c", status: "added" },
      ],
    ];
    const { files, added } = prFiles((at) => pages[Number(/&page=(\d+)$/.exec(at)[1]) - 1], "o/r", 7, 102);
    expect(files).toHaveLength(103);
    expect(files.slice(-3)).toEqual(["b", "a", "c"]);
    expect(added).toEqual(["b", "c"]);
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
