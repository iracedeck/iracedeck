import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { copyRepo, createGitFixture, FIXTURE_IDENTITY, setGitConfig } from "../lib/git-fixture.mjs";
import { SUMMARY_OPENER } from "./coderabbit-summary.mjs";
import { setHookDeadline } from "./lib.mjs";
import {
  baseChangedSince,
  fixSize,
  headCheckRuns,
  MAX_CONFLICTED_LINE_CHECKS,
  prChangedFiles,
  prComments,
  pullRequestTestRuns,
  replayRebase,
  requiredStatusChecks,
} from "./merge-gate-reads.mjs";

// `run()` routes between the two spawns. `spawnSync` stays real — the code
// under test and the git fixture both reach git through it — except where the
// gh tests stub it.
vi.mock("node:child_process", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, spawnSync: vi.fn(actual.spawnSync) };
});
vi.mock("../lib/spawn-shim.mjs", () => ({ spawnSyncShim: vi.fn() }));

// #1818: each describe builds its fixture histories once, as templates, and every
// test copies one; 60 s covers that build's git processes under full-suite load.
const TEMPLATE_TIMEOUT_MS = 60_000;

/** The file's temporary root: the fixture context, the templates, and one directory per test. */
let work;
let fx;
let cases = 0;
/** The test's own directory, and the repository it copied into it. */
let dir;
let root;

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "ird-merge-gate-reads-"));
  fx = createGitFixture(join(work, "fixture"));
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

let emptyTemplate;
/** A repository with no commits, made on first use; `master` is unborn. */
const empty = () => (emptyTemplate ??= fx.init(join(work, "tpl-empty")));

/** Gives the test a directory of its own; a describe whose tests use a repository runs it before each. */
const newCase = () => {
  dir = join(work, `case-${++cases}`);
  root = undefined;
};
/** Copies `template` into the test's directory as its repository, `root`; `config` is set in the copy. */
const useRepo = (template, config) => (root = copyRepo(template, join(dir, "repo"), config));
/** The test's repository with no commits. */
const start = () => useRepo(empty());
/**
 * Writes `commits` into the test's repository in one fast-import and returns
 * their shas by name. Nothing is checked out: the reads under test take shas
 * and read objects only, never the index or the work tree.
 */
const write = (commits, history = {}) => fx.writeHistory(root, { commits, ...history }, { checkout: false });
/** A test's `origin`: a copy of the bare `template`, and the config that names it in the test's repository. */
const useOrigin = (template) => {
  const origin = copyRepo(template, join(dir, "origin"));
  return { "remote.origin.url": origin, "remote.origin.fetch": "+refs/heads/*:refs/remotes/origin/*" };
};

// #1307: the merge gate's pure-rebase check, in real repositories. Each case
// builds M0, a reviewed branch off it, a moved base M1, and a head on M1.
// 20 s per case: real git subprocesses ran past the 5 s default under full-suite load (2026-10-10).
describe("replayRebase", { timeout: 20_000 }, () => {
  const lines = (edits = {}, n = 10) =>
    Array.from({ length: n }, (_, i) => edits[i + 1] ?? `line ${i + 1}`).join("\n") + "\n";
  const replay = (reviewed, head, base) => replayRebase({ reviewed, head, base, dir: root });
  /** The files of `reviewed` replayed onto M1 without a conflict, as a clean rebase writes them. */
  const REBASED_FILES = { "a.txt": lines({ 2: "feature", 9: "master moved" }), "c.txt": "new\n" };

  let tpl;
  beforeAll(() => {
    /** M0 → reviewed (line 2 of a.txt, a new c.txt) on feature; M0 → M1 (line 9 of a.txt) on master. */
    const arranged = fx.init(join(work, "tpl-replay"));
    const shas = fx.writeHistory(arranged, {
      commits: [
        { name: "m0", files: { "a.txt": lines() } },
        {
          name: "reviewed",
          branch: "feature",
          parent: "m0",
          files: { "a.txt": lines({ 2: "feature" }), "c.txt": "new\n" },
        },
        { name: "m1", files: { "a.txt": lines({ 9: "master moved" }) } },
      ],
    });
    // origin: the arranged repository, plus a reviewed commit on M0 that only it has.
    const origin = fx.clone(arranged, join(work, "tpl-replay-origin"), { bare: true });
    const { "reviewed elsewhere": elsewhere } = fx.writeHistory(origin, {
      commits: [
        { name: "reviewed elsewhere", branch: "pushed", parent: shas.m0, files: { "e.txt": "from elsewhere\n" } },
      ],
    });
    // The tree git itself writes for reviewed and M1 put together, which a clean rebase of reviewed onto
    // M1 and an Update-branch merge of M1 both have: the hand-written heads below are held to it, so they
    // stay what git produces rather than what the fixture believes it produces.
    const gitsTree = fx.git(arranged, "merge-tree", "--write-tree", shas.reviewed, shas.m1);
    tpl = { arranged, shas, origin, elsewhere, gitsTree };
  }, TEMPLATE_TIMEOUT_MS);
  beforeEach(newCase);

  /** The test's repository holding M0, reviewed and M1; returns their shas. */
  const arrange = (config) => {
    useRepo(tpl.arranged, config);
    return tpl.shas;
  };
  const treeOf = (commit) => fx.git(root, "rev-parse", `${commit}^{tree}`);

  it("passes a clean rebase onto a moved base", () => {
    const { reviewed, m1 } = arrange();
    const { rebased } = write([
      { name: "rebased", message: "reviewed", branch: "rebased", parent: m1, files: REBASED_FILES },
    ]);
    expect(treeOf(rebased)).toBe(tpl.gitsTree);
    expect(replay(reviewed, rebased, m1)).toEqual({
      ok: true,
      differing: [],
      conflicted: [],
      lineMismatch: [],
    });
  });

  // #2213: what the head has beyond the reviewed change.
  describe("fixSize", () => {
    const size = (reviewed, head, base) => fixSize({ reviewed, head, base, dir: root });
    const FIXED = { "c.txt": "new\nfixed\n" };

    it("counts a fix alone, one rebased with the change, and one beside a merge of the base alike", () => {
      const { reviewed, m1 } = arrange();
      const heads = write([
        { name: "fixed", branch: "fixed", parent: reviewed, files: FIXED },
        { name: "rebased", branch: "rebased", parent: m1, files: { ...REBASED_FILES, ...FIXED } },
      ]);
      const { merged } = write([
        { name: "merged", branch: "merged", parents: [heads.fixed, m1], files: { ...REBASED_FILES, ...FIXED } },
      ]);
      for (const head of [heads.fixed, heads.rebased, merged])
        expect(size(reviewed, head, m1)).toEqual({
          ok: true,
          files: [expect.any(String)],
          lines: 1,
          binary: [],
          conflicted: [],
        });
    });

    it("counts added and removed lines over every file, and nothing for commits that cancel out", () => {
      const { reviewed, m1 } = arrange();
      const { replaced, back } = write([
        { name: "replaced", branch: "r", parent: reviewed, files: { "c.txt": "other\n", "d.txt": lines({}, 98) } },
        { name: "back", branch: "b", parent: reviewed, files: { "c.txt": "other\n" } },
      ]);
      expect(size(reviewed, replaced, m1)).toMatchObject({ lines: 100 });
      const { undone } = write([{ name: "undone", branch: "b2", parent: back, files: { "c.txt": "new\n" } }]);
      expect(size(reviewed, undone, m1)).toMatchObject({ lines: 0 });
    });

    it("names a binary file, and the files where the reviewed change conflicts with the base", () => {
      const { reviewed, m1 } = arrange();
      const { binary, m2, resolved } = write([
        { name: "binary", branch: "bin", parent: reviewed, files: { "b.bin": "a\0b" } },
        { name: "m2", branch: "m2", parent: m1, files: { "a.txt": lines({ 2: "master too", 9: "master moved" }) } },
        { name: "resolved", branch: "res", parent: "m2", files: REBASED_FILES },
      ]);
      expect(size(reviewed, binary, m1)).toMatchObject({ binary: ["b.bin"], lines: 0 });
      expect(size(reviewed, resolved, m2)).toMatchObject({ ok: true, conflicted: ["a.txt"] });
    });

    it("says why where it cannot tell", () => {
      const { reviewed, m1 } = arrange();
      expect(size("abc", reviewed, m1)).toMatchObject({ ok: false });
      expect(size(reviewed, "9".repeat(40), m1)).toMatchObject({ ok: false });
    });
  });

  it("refuses a head that moves the reviewed line elsewhere — what the withdrawn line test accepted", () => {
    const { reviewed, m1 } = arrange();
    const { moved: head } = write([
      {
        name: "moved",
        branch: "moved",
        parent: m1,
        files: { "a.txt": lines({ 7: "feature", 9: "master moved" }), "c.txt": "new\n" },
      },
    ]);
    expect(replay(reviewed, head, m1)).toMatchObject({ ok: true, differing: ["a.txt"], conflicted: [] });
  });

  it("refuses a changed byte that a textconv driver would hide — trees compare by id", () => {
    start();
    setGitConfig(root, { "diff.same.textconv": "echo same" });
    const { reviewed, m1, head } = write([
      { name: "m0", files: { ".gitattributes": "*.pdf diff=same\n", "a.txt": lines() } },
      { name: "reviewed", branch: "feature", parent: "m0", files: { "doc.pdf": "bytes A\n" } },
      { name: "m1", files: { "a.txt": lines({ 9: "x" }) } },
      { name: "head", branch: "other", parent: "m1", files: { "doc.pdf": "bytes B\n" } },
    ]);
    expect(replay(reviewed, head, m1)).toMatchObject({ ok: true, differing: ["doc.pdf"] });
  });

  /**
   * M0 → reviewed inserts X after line 5; M0 → M1 inserts Y there: the rebase
   * conflicts in a.txt. The head on M1 resolves it with `resolution` as lines 5 on.
   */
  const arrangeConflict = (resolution) => {
    start();
    return write([
      { name: "m0", files: { "a.txt": lines() } },
      { name: "reviewed", branch: "feature", parent: "m0", files: { "a.txt": lines({ 5: "line 5\nX" }) } },
      { name: "m1", files: { "a.txt": lines({ 5: "line 5\nY" }) } },
      { name: "resolved", branch: "resolved", parent: "m1", files: { "a.txt": lines({ 5: resolution }) } },
    ]);
  };

  it("reports a conflicted file whose resolution keeps the reviewed lines, for the gate to ask about", () => {
    const { reviewed, m1, resolved: head } = arrangeConflict("line 5\nY\nX");
    expect(replay(reviewed, head, m1)).toEqual({
      ok: true,
      differing: ["a.txt"],
      conflicted: ["a.txt"],
      lineMismatch: [],
    });
  });

  it("marks a conflicted file whose resolution changed the reviewed lines", () => {
    const { reviewed, m1, resolved: head } = arrangeConflict("line 5\nY\nX2");
    expect(replay(reviewed, head, m1)).toMatchObject({ conflicted: ["a.txt"], lineMismatch: ["a.txt"] });
  });

  it("refuses a follow-up commit on top of the reviewed one before any replay", () => {
    const { reviewed, m1 } = arrange();
    const { "follow-up": head } = write([{ name: "follow-up", branch: "feature", files: { "c.txt": "changed\n" } }]);
    expect(replay(reviewed, head, m1)).toMatchObject({ ok: true, followUp: 1 });
  });

  it("passes the base merged into the branch — an 'Update branch' merge is a rebase by other means", () => {
    const { reviewed, m1 } = arrange();
    // M1 merged into the reviewed branch, with the tree `git merge` writes for it: both edits to a.txt.
    const { merge } = write([
      { name: "merge", branch: "feature", parents: [reviewed, m1], files: { "a.txt": REBASED_FILES["a.txt"] } },
    ]);
    expect(treeOf(merge)).toBe(tpl.gitsTree);
    // toEqual: a `followUp` the base's own commit put there must not hide behind a partial match.
    expect(replay(reviewed, merge, m1)).toEqual({
      ok: true,
      differing: [],
      conflicted: [],
      lineMismatch: [],
    });
  });

  it("passes a clean rebase of a multi-commit branch, compared against its tip", () => {
    const { m1 } = arrange();
    const { second: tip, "rebased second": head } = write([
      { name: "second", branch: "feature", files: { "d.txt": "second\n" } },
      { name: "rebased", message: "reviewed", branch: "rebased", parent: m1, files: REBASED_FILES },
      { name: "rebased second", message: "second", branch: "rebased", files: { "d.txt": "second\n" } },
    ]);
    expect(replay(tip, head, m1)).toMatchObject({ ok: true, differing: [] });
  });

  it("is not fooled by a replace ref in the checkout", () => {
    const { reviewed, m1 } = arrange();
    const { clean, bad } = write([
      { name: "clean", message: "reviewed", branch: "rebased", parent: m1, files: REBASED_FILES },
      {
        name: "bad",
        branch: "moved",
        parent: m1,
        files: { "a.txt": lines({ 7: "feature", 9: "master moved" }), "c.txt": "new\n" },
      },
    ]);
    // The ref `git replace <bad> <clean>` writes; a read that honours it sees the clean head's tree.
    mkdirSync(join(root, ".git", "refs", "replace"), { recursive: true });
    writeFileSync(join(root, ".git", "refs", "replace", bad), `${clean}\n`);
    const [badTree, cleanTree] = fx.git(root, "rev-parse", `${bad}^{tree}`, `${clean}^{tree}`).split(/\r?\n/);
    expect(badTree).toBe(cleanTree);
    expect(replay(reviewed, bad, m1)).toMatchObject({ differing: ["a.txt"] });
  });

  it("fetches a reviewed commit that only origin has", () => {
    const { m1 } = arrange(useOrigin(tpl.origin));
    const reviewed = tpl.elsewhere;
    expect(() => fx.git(root, "cat-file", "-e", `${reviewed}^{commit}`)).toThrow();
    const { rebased: head } = write([
      { name: "rebased", branch: "rebased", parent: m1, files: { "e.txt": "from elsewhere\n" } },
    ]);
    expect(replay(reviewed, head, m1)).toMatchObject({ ok: true, differing: [] });
    expect(() => fx.git(root, "rev-parse", "-q", "--verify", "FETCH_HEAD")).toThrow();
  });

  it("fails, never passes, for a commit git cannot find or fetch, a non-sha, or a spent deadline", () => {
    const { reviewed, m1 } = arrange();
    expect(replay("f".repeat(40), reviewed, m1)).toMatchObject({ ok: false });
    expect(replay("HEAD", reviewed, m1)).toMatchObject({ ok: false });
    setHookDeadline(Date.now() - 1);
    try {
      expect(replay(reviewed, reviewed, m1)).toEqual({ ok: false, reason: "the hook ran out of time" });
    } finally {
      setHookDeadline(Infinity);
    }
  });

  it("reports a modify/delete conflict kept as the reviewed file, which no tree difference shows", () => {
    start();
    const {
      reviewed,
      "m1 deletes old.sh": m1,
      kept: head,
    } = write([
      { name: "m0", files: { "old.sh": lines(), "a.txt": "a\n" } },
      { name: "reviewed", branch: "feature", parent: "m0", files: { "old.sh": lines({ 3: "reviewed edit" }) } },
      { name: "m1 deletes old.sh", files: { "old.sh": null } },
      { name: "kept", branch: "kept", parent: "m1 deletes old.sh", files: { "old.sh": lines({ 3: "reviewed edit" }) } },
    ]);
    expect(replay(reviewed, head, m1)).toEqual({
      ok: true,
      differing: [],
      conflicted: ["old.sh"],
      lineMismatch: ["old.sh"],
    });
  });

  it("compares a rename's source, so a base fix to it cannot vanish into the target", () => {
    start();
    const {
      rename: reviewed,
      "m1 fixes f": m1,
      "rebased, fix dropped": head,
    } = write([
      { name: "m0", files: { "f.txt": lines() } },
      { name: "rename", branch: "feature", parent: "m0", files: { "f.txt": null, "g.txt": lines({ 10: "edited" }) } },
      { name: "m1 fixes f", files: { "f.txt": lines({ 3: "security fix" }) } },
      {
        name: "rebased, fix dropped",
        branch: "theirs",
        parent: "m1 fixes f",
        files: { "f.txt": null, "g.txt": lines({ 10: "edited" }) },
      },
    ]);
    const v = replay(reviewed, head, m1);
    expect(v.ok).toBe(true);
    expect(v.conflicted).toContain("f.txt");
    expect(v.lineMismatch).toContain("f.txt");
  });

  it("completes a shallow clone, whose cut history has no merge-base (#2004)", () => {
    newCase();
    const { reviewed, m1 } = tpl.shas;
    // Depth 1 over file://, since git ignores --depth for a plain path.
    root = join(dir, "shallow");
    fx.git(work, "clone", "-q", "--depth", "1", "--no-single-branch", pathToFileURL(tpl.origin).href, root);
    expect(() => fx.git(root, "merge-base", reviewed, m1)).toThrow();
    expect(replay(reviewed, m1, m1)).toMatchObject({ ok: true, differing: ["a.txt", "c.txt"] });
    expect(() => fx.git(root, "rev-parse", "-q", "--verify", "FETCH_HEAD")).toThrow();
  });

  it("tries the git in a directory of its own, whatever GIT_DIR the hook inherits (#2004)", async () => {
    arrange();
    vi.resetModules();
    const fresh = await import("./merge-gate-reads.mjs");
    const refs = fx.git(root, "for-each-ref");
    vi.stubEnv("GIT_DIR", join(root, ".git"));
    try {
      expect(fresh.gitObeysNoRenames()).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(fx.git(root, "for-each-ref")).toBe(refs);
  });

  it("refuses to replay with a git that takes -X no-renames and detects renames anyway (#2004)", async () => {
    const { reviewed, m1 } = arrange();
    // A module of its own, since a process asks its git once; git 2.43.0 merges the probe's rename clean.
    vi.resetModules();
    const fresh = await import("./merge-gate-reads.mjs");
    const { spawnSync: real } = await vi.importActual("node:child_process");
    spawnSync.mockImplementation((cmd, args, opts) =>
      args.includes("--merge-base=base") ? { status: 0, stdout: "", stderr: "" } : real(cmd, args, opts),
    );
    try {
      expect(fresh.replayRebase({ reviewed, head: m1, base: m1, dir: root })).toEqual({
        ok: false,
        reason: expect.stringMatching(/does not obey `-X no-renames`/),
      });
    } finally {
      spawnSync.mockImplementation(real);
    }
  });

  it("refuses criss-cross history, where git would pick one of several merge-bases", () => {
    start();
    // master merges x1 and x merges y1: M0 → x1, M0 → y1, and two merges of the pair.
    const { base, reviewed } = write([
      { name: "m0", files: { "a.txt": lines() } },
      { name: "x1", branch: "x", parent: "m0", files: { "x.txt": "x\n" } },
      { name: "y1", files: { "y.txt": "y\n" } },
      { name: "base", parents: ["y1", "x1"], files: { "x.txt": "x\n" } },
      { name: "x merges y1", branch: "x", parents: ["x1", "y1"], files: { "y.txt": "y\n" } },
      { name: "reviewed", branch: "x", files: { "c.txt": "c\n" } },
    ]);
    expect(replay(reviewed, reviewed, base)).toEqual({
      ok: false,
      reason: "the history is criss-crossed (more than one merge-base)",
    });
  });

  it("runs from the repository root whatever directory the session is in", () => {
    start();
    mkdirSync(join(root, "sub"));
    const {
      reviewed,
      m1,
      resolved: head,
    } = write([
      { name: "m0", files: { "a.txt": lines(), "sub/keep.txt": "k\n" } },
      { name: "reviewed", branch: "feature", parent: "m0", files: { "a.txt": lines({ 5: "line 5\nX" }) } },
      { name: "m1", files: { "a.txt": lines({ 5: "line 5\nY" }) } },
      { name: "resolved", branch: "resolved", parent: "m1", files: { "a.txt": lines({ 5: "line 5\nY\nX" }) } },
    ]);
    expect(replayRebase({ reviewed, head, base: m1, dir: join(root, "sub") })).toEqual({
      ok: true,
      differing: ["a.txt"],
      conflicted: ["a.txt"],
      lineMismatch: [],
    });
  });

  it("refuses rather than line-check more conflicted files than the deadline allows", () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_CONFLICTED_LINE_CHECKS + 1 }, (_, i) => [`f${i}.txt`, lines()]),
    );
    const each = (edit) => Object.fromEntries(Object.keys(many).map((f) => [f, lines({ 2: edit })]));
    start();
    const { reviewed, m1 } = write([
      { name: "m0", files: many },
      { name: "reviewed", branch: "feature", parent: "m0", files: each("mine") },
      { name: "m1", files: each("theirs") },
    ]);
    expect(replay(reviewed, m1, m1)).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/more than the line check reads/),
    });
  });

  it("ignores grafts and replace refs, whatever the hook's environment holds", () => {
    const { reviewed, m1 } = arrange();
    // Written before the count starts: the fixture's own git processes are not the code under test's.
    const { rebased } = write([
      { name: "rebased", message: "reviewed", branch: "rebased", parent: m1, files: REBASED_FILES },
    ]);
    vi.mocked(spawnSync).mockClear();
    replay(reviewed, rebased, m1);
    const gitEnvs = vi
      .mocked(spawnSync)
      .mock.calls.filter(([c]) => c === "git")
      .map(([, , o]) => o.env);
    expect(gitEnvs.length).toBeGreaterThan(3);
    for (const env of gitEnvs) {
      expect(env.GIT_NO_REPLACE_OBJECTS).toBe("1");
      expect(env.GIT_GRAFT_FILE).toBeTruthy();
    }
  });
});

// #1648: the files a PR changes, which decide whether an unapproved --admin merge passes.
// 20 s per case, as for the replay: real git subprocesses.
describe("prChangedFiles", { timeout: 20_000 }, () => {
  const read = (head, base, at = root) => prChangedFiles({ head, base, dir: at });
  /** A commit by the fixtures' own identity, author and committer alike. */
  const ME = `${FIXTURE_IDENTITY.name} <${FIXTURE_IDENTITY.email}>`;
  const T = { author: ME, committer: ME };

  let tpl;
  beforeAll(() => {
    /** master: m0 → m1 (touches README.md); the PR's branch `pr` starts at m0. */
    const arranged = fx.init(join(work, "tpl-pr"));
    const shas = fx.writeHistory(arranged, {
      commits: [
        { name: "m0", files: { "README.md": "r\n", "scripts/x.mjs": "export {};\n", ".claude/rules/a.md": "a\n" } },
        { name: "m1", files: { "README.md": "r moved\n" } },
      ],
      branches: { pr: "m0" },
    });
    // origin: the arranged repository, plus a PR head on M1 that only it has.
    const origin = fx.clone(arranged, join(work, "tpl-pr-origin"), { bare: true });
    const { "pushed elsewhere": elsewhere } = fx.writeHistory(origin, {
      commits: [{ name: "pushed elsewhere", branch: "pushed", parent: shas.m1, files: { "CLAUDE.md": "root\n" } }],
    });
    tpl = { arranged, shas, origin, elsewhere };
  }, TEMPLATE_TIMEOUT_MS);
  beforeEach(newCase);

  /** The test's repository holding m0 and m1; returns their shas. */
  const arrange = (config) => {
    useRepo(tpl.arranged, config);
    return tpl.shas;
  };
  /** Writes `commits` onto the PR's branch. */
  const writePr = (commits) => write(commits, { branch: "pr" });

  it("lists the PR's own changes, never the base's after the branch point", () => {
    const { m1 } = arrange();
    const { prose: head } = writePr([
      { name: "prose", files: { ".claude/rules/a.md": "a edited\n", "packages/p/CLAUDE.md": "p\n" } },
    ]);
    expect(read(head, m1)).toEqual({
      ok: true,
      files: [".claude/rules/a.md", "packages/p/CLAUDE.md"],
      commits: [T],
      blobs: {},
    });
  });

  it("lists both sides of a rename, so a script moved into the rules shows as deleted", () => {
    const { m1 } = arrange();
    const { move: head } = writePr([
      { name: "move", files: { "scripts/x.mjs": null, ".claude/rules/x.md": "export {};\n" } },
    ]);
    expect(read(head, m1)).toEqual({
      ok: true,
      files: [".claude/rules/x.md", "scripts/x.mjs"],
      commits: [T],
      blobs: {},
    });
  });

  it("leaves out a base merged into the PR (GitHub's Update branch)", () => {
    const { m1 } = arrange();
    // The merge's tree is the one `git merge` writes: the PR's prose and m1's README.md.
    const { merge: head } = writePr([
      { name: "prose", files: { ".claude/rules/a.md": "a edited\n" } },
      { name: "merge", parents: ["prose", m1], files: { "README.md": "r moved\n" } },
    ]);
    // Held to the tree git itself writes for the two, so the hand-written merge stays a real one.
    const [mergeTree, gitsTree] = [
      fx.git(root, "rev-parse", `${head}^{tree}`),
      fx.git(root, "merge-tree", "--write-tree", `${head}^1`, m1),
    ];
    expect(mergeTree).toBe(gitsTree);
    // The merge commit is the PR's own, so it is listed; the base's m1 is not.
    expect(read(head, m1)).toEqual({ ok: true, files: [".claude/rules/a.md"], commits: [T, T], blobs: {} });
  });

  it("returns a path as it is, never quoted, and runs from the repository root", () => {
    const { m1 } = arrange();
    const { unicode: head } = writePr([{ name: "unicode", files: { ".claude/skills/ä x/SKILL.md": "s\n" } }]);
    expect(read(head, m1, join(root, "scripts"))).toEqual({
      ok: true,
      files: [".claude/skills/ä x/SKILL.md"],
      commits: [T],
      // Added: no merge-base side.
      blobs: { ".claude/skills/ä x/SKILL.md": { base: null, head: "s\n" } },
    });
  });

  it("lists every commit's raw author and committer lines, whatever a mailmap says", () => {
    const { m0, m1 } = arrange();
    const BOT = { name: "dependabot[bot]", email: "49699333+dependabot[bot]@users.noreply.github.com" };
    const DEPENDABOT = `${BOT.name} <${BOT.email}>`;
    const {
      bump,
      amended,
      "fix on top": head,
    } = writePr([
      // Dependabot's commits name GitHub as their committer.
      {
        name: "bump",
        author: BOT,
        committer: { name: "GitHub", email: "noreply@github.com" },
        files: { "package.json": "{}\n" },
      },
      // An amend keeps the author line and replaces the committer.
      { name: "amended", message: "bump", parent: m0, author: BOT, files: { "package.json": "{ }\n" } },
      { name: "fix on top", files: { "pnpm-lock.yaml": "x\n" } },
    ]);
    // A mailmap that would show the fix as Dependabot's, and a signature display that would add lines.
    writeFileSync(join(root, ".mailmap"), `${DEPENDABOT} ${ME}\n`);
    setGitConfig(root, { "log.mailmap": "true", "log.showSignature": "true" });
    expect(read(head, m1)).toEqual({
      ok: true,
      files: ["package.json", "pnpm-lock.yaml"],
      commits: [T, { author: DEPENDABOT, committer: ME }],
      blobs: {},
    });
    expect(read(bump, m1)).toMatchObject({
      commits: [{ author: DEPENDABOT, committer: "GitHub <noreply@github.com>" }],
    });
    expect(read(amended, m1)).toMatchObject({ commits: [{ author: DEPENDABOT, committer: ME }] });
  });

  it("reads both sides of every skill and agent file on the list, byte for byte, and nothing else", () => {
    const skill = "---\nname: s\n---\nbody\n";
    start();
    const { m0, edit: head } = write([
      {
        name: "m0",
        files: {
          ".claude/skills/s/SKILL.md": skill,
          ".claude/agents/gone.md": "---\ntools: Read\n---\n",
          "a.txt": "a\n",
        },
      },
      {
        name: "edit",
        branch: "pr",
        parent: "m0",
        files: {
          ".claude/agents/gone.md": null,
          // Not UTF-8: latin1 keeps every byte.
          ".claude/skills/s/SKILL.md": Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0x0a, 0x2d, 0x2d, 0x2d, 0x0a]),
          ".claude/agents/new.md": "---\nhooks: {}\n---\n",
          ".claude/skills/s/helper.mjs": "x\n",
          ".claude/rules/r.md": "r\n",
        },
      },
    ]);
    expect(read(head, m0)).toEqual({
      ok: true,
      files: [
        ".claude/agents/gone.md",
        ".claude/agents/new.md",
        ".claude/rules/r.md",
        ".claude/skills/s/SKILL.md",
        ".claude/skills/s/helper.mjs",
      ],
      commits: [T],
      blobs: {
        ".claude/agents/gone.md": { base: "---\ntools: Read\n---\n", head: null },
        ".claude/agents/new.md": { base: null, head: "---\nhooks: {}\n---\n" },
        ".claude/skills/s/SKILL.md": { base: skill, head: "---\n\xff\n---\n" },
      },
    });
  });

  it("fetches a head only origin has", () => {
    const { m1 } = arrange(useOrigin(tpl.origin));
    const head = tpl.elsewhere;
    expect(() => fx.git(root, "cat-file", "-e", `${head}^{commit}`)).toThrow();
    expect(read(head, m1)).toEqual({ ok: true, files: ["CLAUDE.md"], commits: [T], blobs: {} });
    expect(() => fx.git(root, "rev-parse", "-q", "--verify", "FETCH_HEAD")).toThrow();
  });

  it("fails, never lists fewer files, for every read it cannot make", () => {
    const { m1 } = arrange();
    const { prose: head } = writePr([{ name: "prose", files: { ".claude/rules/a.md": "a edited\n" } }]);
    expect(read("HEAD", m1)).toEqual({ ok: false, reason: "the PR's head or base sha is missing" });
    expect(read(head, undefined)).toEqual({ ok: false, reason: "the PR's head or base sha is missing" });
    // No origin to fetch from.
    expect(read("f".repeat(40), m1)).toEqual({
      ok: false,
      reason:
        "git could not fetch the PR's head and base from origin, or complete a shallow clone (run `git fetch --unshallow origin`)",
    });
    // A head with nothing of its own: the base itself.
    expect(read(m1, m1)).toEqual({ ok: false, reason: "git lists no file the PR changes" });
    const outside = mkdtempSync(join(tmpdir(), "ird-hooks-norepo-"));
    try {
      expect(read(head, m1, outside)).toEqual({ ok: false, reason: "git could not find the repository" });
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
    setHookDeadline(Date.now() - 1);
    try {
      expect(read(head, m1)).toEqual({ ok: false, reason: "the hook ran out of time" });
    } finally {
      setHookDeadline(Infinity);
    }
  });

  it("refuses criss-cross history, where the merge-base is not one commit", () => {
    start();
    // master merges x1 and x merges y1: M0 → x1, M0 → y1, and two merges of the pair.
    const { base, prose: head } = write([
      { name: "m0", files: { "a.txt": "a\n" } },
      { name: "x1", branch: "x", parent: "m0", files: { "x.txt": "x\n" } },
      { name: "y1", files: { "y.txt": "y\n" } },
      { name: "base", parents: ["y1", "x1"], files: { "x.txt": "x\n" } },
      { name: "x merges y1", branch: "x", parents: ["x1", "y1"], files: { "y.txt": "y\n" } },
      { name: "prose", branch: "x", files: { "CLAUDE.md": "c\n" } },
    ]);
    expect(read(head, base)).toEqual({
      ok: false,
      reason: "the history is criss-crossed (more than one merge-base)",
    });
  });
});

/** The gh reads below never reach a repository: each stubs the one spawn it makes, so the directory only passes through. */
const GH_DIR = tmpdir();

// #1307: the base moving under a PR — a retarget or a base force-push — since a review.
describe("baseChangedSince", () => {
  const answer = (nodes) =>
    vi.mocked(spawnSync).mockImplementationOnce(() => ({
      status: 0,
      stdout: JSON.stringify({ data: { repository: { pullRequest: { timelineItems: { nodes } } } } }),
      stderr: "",
    }));

  it("asks GitHub for both a retarget and a base force-push", () => {
    answer([]);
    baseChangedSince(7, "2026-10-03T10:00:00Z", GH_DIR);
    const [cmd, args] = vi.mocked(spawnSync).mock.calls.at(-1);
    expect(cmd).toBe("gh");
    const query = args.find((a) => a.startsWith("query="));
    expect(query).toMatch(/itemTypes:\[BASE_REF_CHANGED_EVENT,BASE_REF_FORCE_PUSHED_EVENT\]/);
    expect(query).toMatch(/on BaseRefChangedEvent\{createdAt\}/);
    expect(query).toMatch(/on BaseRefForcePushedEvent\{createdAt\}/);
    expect(args).toContain("n=7");
  });

  it("is true only for an event after the review", () => {
    answer([{ createdAt: "2026-10-03T09:00:00Z" }]);
    expect(baseChangedSince(7, "2026-10-03T10:00:00Z", GH_DIR)).toBe(false);
    answer([{ createdAt: "2026-10-03T09:00:00Z" }, { createdAt: "2026-10-03T11:00:00Z" }]);
    expect(baseChangedSince(7, "2026-10-03T10:00:00Z", GH_DIR)).toBe(true);
  });

  it("is undefined — which the gate reads as yes — when gh cannot answer", () => {
    vi.mocked(spawnSync).mockImplementationOnce(() => ({ status: 1, stdout: "", stderr: "HTTP 502" }));
    expect(baseChangedSince(7, "2026-10-03T10:00:00Z", GH_DIR)).toBeUndefined();
    vi.mocked(spawnSync).mockImplementationOnce(() => ({ status: 0, stdout: "{}", stderr: "" }));
    expect(baseChangedSince(7, "2026-10-03T10:00:00Z", GH_DIR)).toBeUndefined();
  });
});

// #1648: the checks a qualifying --admin merge must show, from the base branch's rules.
describe("requiredStatusChecks", () => {
  const answer = (out, status = 0) =>
    vi.mocked(spawnSync).mockImplementationOnce(() => ({ status, stdout: JSON.stringify(out), stderr: "" }));
  // The real shape of master's rule: each check names GitHub Actions (app 15368) as its source.
  const checks = (...contexts) => ({
    type: "required_status_checks",
    parameters: { required_status_checks: contexts.map((context) => ({ context, integration_id: 15368 })) },
  });
  const actions = (context) => ({ context, integration_id: 15368 });

  it("reads the confirmed repository's rules for the base branch, every ruleset's checks together", () => {
    answer([
      { type: "deletion" },
      checks("Typecheck", "Run tests"),
      { type: "pull_request", parameters: {} },
      checks("ESLint check", "Typecheck"),
    ]);
    expect(requiredStatusChecks("iracedeck/iracedeck", "master", GH_DIR)).toEqual({
      ok: true,
      checks: [actions("ESLint check"), actions("Run tests"), actions("Typecheck")],
    });
    const [cmd, args] = vi.mocked(spawnSync).mock.calls.at(-1);
    expect(cmd).toBe("gh");
    expect(args).toEqual(["api", "repos/iracedeck/iracedeck/rules/branches/master?per_page=100"]);
  });

  it("keeps a branch's slashes as path segments and encodes the rest", () => {
    answer([checks("Typecheck")]);
    requiredStatusChecks("iracedeck/iracedeck", "release/3.9 x", GH_DIR);
    expect(vi.mocked(spawnSync).mock.calls.at(-1)[1]).toContain(
      "repos/iracedeck/iracedeck/rules/branches/release/3.9%20x?per_page=100",
    );
  });

  it("fails for a rule set it cannot read whole, and answers an empty list for one that requires no check", () => {
    answer({}, 1);
    expect(requiredStatusChecks("iracedeck/iracedeck", "master", GH_DIR)).toEqual({
      ok: false,
      reason: "gh could not read the rules of master",
    });
    answer({ message: "Not Found" });
    expect(requiredStatusChecks("iracedeck/iracedeck", "master", GH_DIR)).toMatchObject({ ok: false });
    // None required is an answer, not a failure: the gate decides what it means.
    answer([{ type: "deletion" }, checks()]);
    expect(requiredStatusChecks("iracedeck/iracedeck", "release/3.9", GH_DIR)).toEqual({ ok: true, checks: [] });
    answer([]);
    expect(requiredStatusChecks("iracedeck/iracedeck", "release/3.9", GH_DIR)).toEqual({ ok: true, checks: [] });
    answer(Array.from({ length: 100 }, () => checks("Typecheck")));
    expect(requiredStatusChecks("iracedeck/iracedeck", "master", GH_DIR)).toEqual({
      ok: false,
      reason: "master has more rules than one page holds",
    });
    const calls = vi.mocked(spawnSync).mock.calls.length;
    expect(requiredStatusChecks("iracedeck/iracedeck/x", "master", GH_DIR)).toMatchObject({ ok: false });
    expect(requiredStatusChecks(undefined, "master", GH_DIR)).toMatchObject({ ok: false });
    expect(requiredStatusChecks("iracedeck/iracedeck", "", GH_DIR)).toMatchObject({ ok: false });
    expect(vi.mocked(spawnSync).mock.calls.length).toBe(calls);
  });

  // #1820: a rule that names a source counts only a check from that app, so the source is kept.
  it("keeps each check's source, null for a rule that accepts any, and dedupes by the pair", () => {
    answer([
      checks("Run tests"),
      {
        type: "required_status_checks",
        parameters: {
          required_status_checks: [
            { context: "Run tests" },
            { context: "Run tests", integration_id: null },
            { context: "Run tests", integration_id: 15368 },
            { context: "CodeRabbit", integration_id: 347564 },
          ],
        },
      },
    ]);
    expect(requiredStatusChecks("iracedeck/iracedeck", "master", GH_DIR)).toEqual({
      ok: true,
      checks: [
        { context: "CodeRabbit", integration_id: 347564 },
        { context: "Run tests", integration_id: null },
        actions("Run tests"),
      ],
    });
  });

  it("fails on a source it cannot read, rather than reading the rule as any source", () => {
    for (const integration_id of ["15368", 0, -1, 1.5, {}]) {
      answer([
        { type: "required_status_checks", parameters: { required_status_checks: [{ context: "x", integration_id }] } },
      ]);
      expect(requiredStatusChecks("iracedeck/iracedeck", "master", GH_DIR), String(integration_id)).toEqual({
        ok: false,
        reason: "a check master requires names a source the gate cannot read",
      });
    }
  });
});

describe("pullRequestTestRuns", () => {
  const head = "a".repeat(40);
  const tip = "b".repeat(40);
  const run = (run_number, over) => ({ run_number, display_title: `t${run_number}`, status: "completed", ...over });
  const answers = (...pages) => {
    for (const page of pages)
      vi.mocked(spawnSync).mockImplementationOnce(() => ({ status: 0, stdout: JSON.stringify(page), stderr: "" }));
  };
  const at = { object: { sha: tip } };
  const read = (over = {}) => {
    const { repo = "iracedeck/iracedeck", sha = head } = over;
    return pullRequestTestRuns(repo, sha, "release/3.12", GH_DIR);
  };

  it("reads the head's test runs of pull requests, newest first, and where the base is (#2113)", () => {
    const workflow_runs = [run(1, { conclusion: "success" }), run(2, { status: "queued" })];
    answers(at, { total_count: 2, workflow_runs });
    expect(read()).toEqual({
      ok: true,
      tip,
      runs: [
        { title: "t2", status: "queued", conclusion: null },
        { title: "t1", status: "completed", conclusion: "success" },
      ],
    });
    const paths = vi
      .mocked(spawnSync)
      .mock.calls.slice(-2)
      .map(([, args]) => args[1]);
    expect(paths[0]).toBe("repos/iracedeck/iracedeck/git/ref/heads/release/3.12");
    expect(paths[1]).toContain(`ci-test.yml/runs?head_sha=${head}&event=pull_request&`);
  });

  it("fails on a branch or list it cannot read whole, a short sha and another repository's name", () => {
    answers({});
    expect(read()).toMatchObject({ ok: false, reason: expect.stringMatching(/where release\/3\.12 is/) });
    answers(at, { total_count: 2, workflow_runs: [run(1)] });
    expect(read()).toMatchObject({ ok: false, reason: expect.stringMatching(/more test runs/) });
    answers(at, {});
    expect(read()).toMatchObject({ ok: false, reason: expect.stringMatching(/could not read the test runs/) });
    expect(read({ sha: "abc" }).ok).toBe(false);
    expect(read({ repo: "x y" }).ok).toBe(false);
  });
});

// #1820: gh's statusCheckRollup carries no app, so a sourced rule is judged on the
// head's check runs, read with the app that made each.
describe("headCheckRuns", () => {
  const head = "1".repeat(40);
  const answer = (out, status = 0) =>
    vi.mocked(spawnSync).mockImplementationOnce(() => ({ status, stdout: JSON.stringify(out), stderr: "" }));
  const run = (name, appId = 15368, conclusion = "success", status = "completed") => ({
    id: 1,
    name,
    status,
    conclusion,
    app: { id: appId, slug: "github-actions" },
  });

  it("reads the head's latest check runs of the confirmed repository, with each run's app", () => {
    answer({ total_count: 2, check_runs: [run("Run tests"), run("Typecheck", 99, null, "in_progress")] });
    expect(headCheckRuns("iracedeck/iracedeck", head, GH_DIR, { env: { GH_REPO: "iracedeck/iracedeck" } })).toEqual({
      ok: true,
      runs: [
        { name: "Run tests", status: "completed", conclusion: "success", appId: 15368 },
        { name: "Typecheck", status: "in_progress", conclusion: null, appId: 99 },
      ],
    });
    const [cmd, args, opts] = vi.mocked(spawnSync).mock.calls.at(-1);
    expect(cmd).toBe("gh");
    expect(args).toEqual(["api", `repos/iracedeck/iracedeck/commits/${head}/check-runs?per_page=100&filter=latest`]);
    expect(opts.env.GH_REPO).toBe("iracedeck/iracedeck");
  });

  it("reads a run whose app it cannot read as from no app, which no sourced rule matches", () => {
    answer({
      total_count: 2,
      check_runs: [
        { name: "Run tests", status: "completed", conclusion: "success" },
        { ...run("x"), app: { id: "15368" } },
      ],
    });
    expect(headCheckRuns("iracedeck/iracedeck", head, GH_DIR).runs.map((r) => r.appId)).toEqual([null, null]);
  });

  it("fails, never lists fewer runs, for every read it cannot make whole", () => {
    answer({}, 1);
    expect(headCheckRuns("iracedeck/iracedeck", head, GH_DIR)).toEqual({
      ok: false,
      reason: `gh could not read the check runs at ${head.slice(0, 9)}`,
    });
    for (const out of [
      { message: "Not Found" },
      { total_count: 1 },
      { check_runs: [] },
      { total_count: "1", check_runs: [] },
    ]) {
      answer(out);
      expect(headCheckRuns("iracedeck/iracedeck", head, GH_DIR), JSON.stringify(out)).toMatchObject({ ok: false });
    }
    answer({ total_count: 101, check_runs: Array.from({ length: 100 }, () => run("x")) });
    expect(headCheckRuns("iracedeck/iracedeck", head, GH_DIR)).toEqual({
      ok: false,
      reason: `the head ${head.slice(0, 9)} has more check runs than one page holds`,
    });
    answer({ total_count: 1, check_runs: [null] });
    expect(headCheckRuns("iracedeck/iracedeck", head, GH_DIR)).toMatchObject({ ok: false });
    const calls = vi.mocked(spawnSync).mock.calls.length;
    expect(headCheckRuns("iracedeck/iracedeck/x", head, GH_DIR)).toMatchObject({ ok: false });
    expect(headCheckRuns("iracedeck/iracedeck", head.slice(0, 9), GH_DIR)).toMatchObject({ ok: false });
    expect(headCheckRuns("iracedeck/iracedeck", undefined, GH_DIR)).toMatchObject({ ok: false });
    expect(vi.mocked(spawnSync).mock.calls.length).toBe(calls);
  });
});

describe("prComments", () => {
  const BOT = { login: "coderabbitai", __typename: "Bot" };
  const summary = { id: "IC_summary", author: BOT, body: `${SUMMARY_OPENER}\nbody` };
  const other = { id: "IC_other", author: BOT, body: "<!-- This is an auto-generated reply by CodeRabbit -->" };
  const page = (nodes) => ({
    data: { repository: { pullRequest: { comments: { totalCount: nodes.length, pageInfo: {}, nodes } } } },
  });
  const edits = { totalCount: 1, nodes: [{ editedAt: "t", editor: BOT, deletedAt: null, diff: "body" }] };
  const answer = (out) =>
    vi.mocked(spawnSync).mockImplementationOnce(() => ({ status: 0, stdout: JSON.stringify(out), stderr: "" }));

  it("reads the comments, then the one summary's whole edit history by its id", () => {
    vi.mocked(spawnSync).mockClear();
    answer(page([other, { ...summary }]));
    answer({ data: { node: { userContentEdits: edits } } });
    const c = prComments(7, GH_DIR);
    expect(c.nodes[1].userContentEdits).toEqual(edits);
    expect(c.nodes[0].userContentEdits).toBeUndefined();
    const [first, second] = vi.mocked(spawnSync).mock.calls.map(([, args]) => args);
    expect(first).toContain("n=7");
    expect(first.find((a) => a.startsWith("query="))).toMatch(/nodes\{id author/);
    expect(second).toContain("id=IC_summary");
    // GitHub refuses a declared variable the query does not use, which the first live run hit.
    expect(second.find((a) => a.startsWith("query="))).toMatch(/^query=query\(\$id:ID!\)\{node/);
    expect(second.find((a) => a.startsWith("query="))).toMatch(
      /userContentEdits\(last:100\)\{totalCount nodes\{editedAt editor\{login __typename\} deletedAt diff\}\}/,
    );
  });

  it("reads no history when there is not exactly one summary, and leaves it off when that read fails", () => {
    vi.mocked(spawnSync).mockClear();
    answer(page([other]));
    expect(prComments(7, GH_DIR).nodes[0].userContentEdits).toBeUndefined();
    answer(page([{ ...summary }, { ...summary, id: "IC_2" }]));
    prComments(7, GH_DIR);
    expect(vi.mocked(spawnSync).mock.calls).toHaveLength(2);
    answer(page([{ ...summary }]));
    vi.mocked(spawnSync).mockImplementationOnce(() => ({ status: 1, stdout: "", stderr: "HTTP 502" }));
    expect(prComments(7, GH_DIR).nodes[0].userContentEdits).toBeUndefined();
  });
});
