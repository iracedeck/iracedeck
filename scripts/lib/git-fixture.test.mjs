/**
 * The git fixture builder (#1818), against real git in temporary directories:
 * the module exists to cut the number of git processes a fixture costs, and
 * only real git can say how many it started, what shas it wrote and what a
 * copy of its config keeps.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  copyRepo,
  createGitFixture,
  fastImportStream,
  FIXTURE_CONFIG,
  FIXTURE_DATE,
  formatGitConfig,
  setGitConfig,
  updateGitConfig,
} from "./git-fixture.mjs";

let work;
let fx;
let cases = 0;
/** A fresh directory under the suite's temporary root. */
const fresh = (label) => path.join(work, `${label}-${++cases}`);

/** M0 → reviewed on `feature` (a.txt changed, c.txt added); M0 → M1 on master; tag v1 on M0. */
const THREE_COMMITS = {
  commits: [
    { name: "m0", files: { "a.txt": "one\ntwo\n", "gone.txt": "soon deleted\n" } },
    { name: "reviewed", branch: "feature", parent: "m0", files: { "a.txt": "one\nfeature\n", "c.txt": "new\n" } },
    { name: "m1", parent: "m0", files: { "a.txt": "one\ntwo\nthree\n", "gone.txt": null } },
  ],
  tags: { v1: "m0" },
};

/**
 * The git processes `fn` started, from the trace2 event files git writes into
 * a directory, one per process: each one's command name and the arguments of
 * every child it started.
 */
function gitProcesses(fn) {
  const traceDir = fresh("trace2");
  mkdirSync(traceDir);
  fx.env.GIT_TRACE2_EVENT = traceDir;
  try {
    fn();
  } finally {
    delete fx.env.GIT_TRACE2_EVENT;
  }
  return readdirSync(traceDir).map((file) => {
    const events = readFileSync(path.join(traceDir, file), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    return {
      name: events.find((event) => event.event === "cmd_name")?.name,
      children: events.filter((event) => event.event === "child_start").map((event) => event.argv),
    };
  });
}

beforeAll(() => {
  work = mkdtempSync(path.join(tmpdir(), "ird-git-fixture-"));
  fx = createGitFixture(path.join(work, "fixture"));
});

afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("fastImportStream", () => {
  it("writes one commit per entry with its mark, parents, deletions and the ref resets", () => {
    const { stream, names } = fastImportStream({
      commits: [
        { name: "a", files: { "x.txt": "x\n" } },
        { name: "b", message: "the b commit", branch: "side", parent: "a", replaceTree: true, files: { "y.txt": "y" } },
        { name: "c", parents: ["a", "b"], files: { "x.txt": null } },
      ],
      branches: { pinned: "a" },
      tags: { v1: "b" },
    });
    const text = stream.toString("utf8");
    expect(names).toEqual(["a", "b", "c"]);
    expect(text).toContain("commit refs/heads/side\nmark :2\n");
    expect(text).toContain("data 13\nthe b commit\n\nfrom :1\ndeleteall\nM 100644 inline y.txt\ndata 1\ny\n");
    expect(text).toContain("commit refs/heads/master\nmark :3\n");
    expect(text).toContain("from :1\nmerge :2\nD x.txt\n");
    expect(text).toContain("reset refs/heads/pinned\nfrom :1\n");
    expect(text).toContain("reset refs/tags/v1\nfrom :2\n");
    expect(text.endsWith("done\n")).toBe(true);
  });

  it("refuses a parent it cannot name, and two commits under one name", () => {
    expect(() => fastImportStream({ commits: [{ name: "a", parent: "nowhere" }] })).toThrow(/neither a commit/);
    expect(() => fastImportStream({ commits: [{ message: "c" }, { message: "c" }] })).toThrow(/two fixture commits/);
  });

  it("quotes a path fast-import would otherwise misread", () => {
    const { stream } = fastImportStream({ commits: [{ name: "a", files: { '"odd.txt': "q" } }] });
    expect(stream.toString("utf8")).toContain('M 100644 inline "\\"odd.txt"\n');
  });
});

describe("updateGitConfig", () => {
  const TEXT =
    '[core]\n\tbare = false\n[remote "origin"]\n\turl = C:/old/origin.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n';

  it("replaces a value in place and keeps the rest of the section", () => {
    expect(updateGitConfig(TEXT, { "remote.origin.url": "D:/new/origin.git" })).toBe(
      '[core]\n\tbare = false\n[remote "origin"]\n\turl = "D:/new/origin.git"\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n',
    );
  });

  it("adds a key to its existing section, a new section at the end, and removes a key set to null", () => {
    const out = updateGitConfig(TEXT, { "core.autocrlf": "false", "gc.auto": "0", "core.bare": null });
    expect(out).toBe(
      '[core]\n\tautocrlf = "false"\n[remote "origin"]\n\turl = C:/old/origin.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[gc]\n\tauto = "0"\n',
    );
  });

  it("matches a subsection by case, and escapes a Windows path", () => {
    const out = updateGitConfig(TEXT, { "remote.Origin.url": "C:\\x" });
    expect(out).toContain('[remote "Origin"]\n\turl = "C:\\\\x"\n');
    expect(out).toContain("\turl = C:/old/origin.git\n");
  });

  it("formats a whole file that git reads back value for value", () => {
    const file = path.join(work, "formatted.gitconfig");
    writeFileSync(file, formatGitConfig({ ...FIXTURE_CONFIG, "remote.a b.url": 'C:\\dir "x"' }));
    const read = (key) => fx.git(work, "config", "--file", file, "--get", key);
    expect(read("maintenance.auto")).toBe("false");
    expect(read("user.email")).toBe(FIXTURE_CONFIG["user.email"]);
    expect(read("remote.a b.url")).toBe('C:\\dir "x"');
  });

  it("replaces or removes a value continued over lines whole, and never reads a continuation as a key", () => {
    const continued = [
      '[remote "origin"]',
      "\turl = C:/old\\",
      "/origin.git",
      "\tpushurl = keep\\",
      // No whitespace inside it: git versions differ on whitespace within an unquoted value.
      "url=this-is-pushurl-still",
      "\tfetch = +refs/heads/*:refs/remotes/origin/*",
      "",
    ].join("\n");
    const file = path.join(work, "continued.gitconfig");
    const read = (key) => fx.git(work, "config", "--file", file, "--get", key);

    writeFileSync(file, continued);
    // The control: git reads both values over their two lines.
    expect(read("remote.origin.url")).toBe("C:/old/origin.git");
    expect(read("remote.origin.pushurl")).toBe("keepurl=this-is-pushurl-still");

    writeFileSync(file, updateGitConfig(continued, { "remote.origin.url": "D:/new.git" }));
    expect(read("remote.origin.url")).toBe("D:/new.git");
    expect(read("remote.origin.pushurl")).toBe("keepurl=this-is-pushurl-still");
    expect(read("remote.origin.fetch")).toBe("+refs/heads/*:refs/remotes/origin/*");

    writeFileSync(file, updateGitConfig(continued, { "remote.origin.url": null }));
    expect(() => read("remote.origin.url")).toThrow();
    expect(read("remote.origin.pushurl")).toBe("keepurl=this-is-pushurl-still");
  });

  it("reads a final backslash in a comment, or one a backslash escapes, as ending the value", () => {
    const notContinued = [
      '[remote "origin"]',
      "\turl = old ; a note\\",
      "\tfetch = +refs/heads/*:refs/remotes/origin/*",
      "\tpushurl = C:\\\\",
      "\tpush = refs/heads/master",
      "",
    ].join("\n");
    const file = path.join(work, "not-continued.gitconfig");
    const read = (key) => fx.git(work, "config", "--file", file, "--get", key);

    writeFileSync(file, notContinued);
    // The control: git reads four separate settings.
    expect(read("remote.origin.fetch")).toBe("+refs/heads/*:refs/remotes/origin/*");
    expect(read("remote.origin.push")).toBe("refs/heads/master");

    writeFileSync(file, updateGitConfig(notContinued, { "remote.origin.url": null, "remote.origin.pushurl": null }));
    expect(() => read("remote.origin.url")).toThrow();
    expect(() => read("remote.origin.pushurl")).toThrow();
    expect(read("remote.origin.fetch")).toBe("+refs/heads/*:refs/remotes/origin/*");
    expect(read("remote.origin.push")).toBe("refs/heads/master");
  });

  it("keeps a quote open across a continuation, where a # is text, not a comment", () => {
    const quoted = ['[remote "origin"]', '\turl = "a\\', "#b\\", 'c"', "\tfetch = kept", ""].join("\n");
    const file = path.join(work, "quoted-continued.gitconfig");
    const read = (key) => fx.git(work, "config", "--file", file, "--get", key);

    writeFileSync(file, quoted);
    // The control: git reads one url over three lines, the # inside its quote.
    expect(read("remote.origin.url")).toBe("a#bc");

    writeFileSync(file, updateGitConfig(quoted, { "remote.origin.url": "D:/new.git" }));
    expect(read("remote.origin.url")).toBe("D:/new.git");
    expect(read("remote.origin.fetch")).toBe("kept");
  });
});

describe("createGitFixture", { timeout: 30_000 }, () => {
  it("writes the same shas for the same history, and they are what git reports", () => {
    const first = fx.init(fresh("same-a"));
    const second = fx.init(fresh("same-b"));
    const shasA = fx.writeHistory(first, THREE_COMMITS);
    const shasB = fx.writeHistory(second, THREE_COMMITS);
    expect(shasA).toEqual(shasB);
    expect(Object.keys(shasA)).toEqual(["m0", "reviewed", "m1"]);
    expect(fx.git(first, "rev-parse", "master")).toBe(shasA.m1);
    expect(fx.git(first, "rev-parse", "feature")).toBe(shasA.reviewed);
    expect(fx.git(first, "rev-parse", "feature^")).toBe(shasA.m0);
    expect(fx.git(first, "rev-parse", "master^")).toBe(shasA.m0);
    expect(fx.git(first, "log", "-1", "--format=%an <%ae> %at %s", "feature")).toBe(
      "Fixture <fixture@example.invalid> 1700000000 reviewed",
    );
  });

  it("creates the branches and tags asked for, and points HEAD where asked", () => {
    const repo = fx.init(fresh("refs"));
    const shas = fx.writeHistory(repo, {
      ...THREE_COMMITS,
      branches: { "release/1.0": "reviewed" },
      head: "feature",
    });
    expect(fx.git(repo, "for-each-ref", "--format=%(refname) %(objectname) %(objecttype)").split("\n")).toEqual([
      `refs/heads/feature ${shas.reviewed} commit`,
      `refs/heads/master ${shas.m1} commit`,
      `refs/heads/release/1.0 ${shas.reviewed} commit`,
      `refs/tags/v1 ${shas.m0} commit`,
    ]);
    expect(fx.git(repo, "symbolic-ref", "HEAD")).toBe("refs/heads/feature");
  });

  it("checks HEAD out into the work tree by default, and leaves it alone when told to", () => {
    const repo = fx.init(fresh("checkout"));
    fx.writeHistory(repo, THREE_COMMITS);
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");
    expect(existsSync(path.join(repo, "gone.txt"))).toBe(false);
    expect(existsSync(path.join(repo, "c.txt"))).toBe(false);
    expect(fx.git(repo, "status", "--porcelain")).toBe("");

    const bareTree = fx.init(fresh("no-checkout"));
    fx.writeHistory(bareTree, THREE_COMMITS, { checkout: false });
    expect(existsSync(path.join(bareTree, "a.txt"))).toBe(false);
  });

  it("builds a merge, and continues a history from a sha already in the repository", () => {
    const repo = fx.init(fresh("merge"));
    const shas = fx.writeHistory(repo, THREE_COMMITS);
    const more = fx.writeHistory(repo, {
      commits: [
        { name: "merged", parents: [shas.m1, shas.reviewed], files: { "c.txt": "new\n" } },
        { name: "after", files: { "d.txt": "d\n" } },
      ],
    });
    expect(fx.git(repo, "rev-parse", "master")).toBe(more.after);
    expect(fx.git(repo, "rev-parse", `${more.merged}^1`, `${more.merged}^2`)).toBe(`${shas.m1}\n${shas.reviewed}`);
    expect(fx.git(repo, "ls-tree", "--name-only", "HEAD").split("\n")).toEqual(["a.txt", "c.txt", "d.txt"]);
    expect(readFileSync(path.join(repo, "d.txt"), "utf8")).toBe("d\n");
  });

  it("leaves the objects loose when asked, so one can be deleted", () => {
    const packed = fx.init(fresh("packed"));
    const packedShas = fx.writeHistory(packed, THREE_COMMITS, { checkout: false });
    const objectFile = (repo, sha) => path.join(repo, ".git", "objects", sha.slice(0, 2), sha.slice(2));
    // The control: by default every object is in the pack fast-import wrote.
    expect(existsSync(objectFile(packed, packedShas.m0))).toBe(false);
    expect(readdirSync(path.join(packed, ".git", "objects", "pack")).some((f) => f.endsWith(".pack"))).toBe(true);

    const loose = fx.init(fresh("loose"));
    const shas = fx.writeHistory(loose, THREE_COMMITS, { loose: true });
    for (const sha of Object.values(shas)) expect(existsSync(objectFile(loose, sha))).toBe(true);
    const packDir = path.join(loose, ".git", "objects", "pack");
    expect(existsSync(packDir) ? readdirSync(packDir) : []).toEqual([]);
    expect(fx.git(loose, "status", "--porcelain")).toBe("");

    rmSync(objectFile(loose, shas.m0), { force: true });
    expect(() => fx.git(loose, "rev-list", "master")).toThrow();
  });

  it("copies a repository with its fixture config, and rewrites a remote URL in the copy alone", () => {
    const template = fx.init(fresh("template"));
    fx.writeHistory(template, THREE_COMMITS);
    setGitConfig(template, { "remote.origin.url": "C:/template/origin.git" });
    const copy = copyRepo(template, fresh("copy"), { "remote.origin.url": "D:/copy/origin.git" });

    // Read under a global config that is empty: what is asserted is the copy's own config.
    const emptyGlobal = path.join(work, "empty.gitconfig");
    writeFileSync(emptyGlobal, "");
    const plain = (cwd, ...args) => {
      const env = { ...fx.env, GIT_CONFIG_GLOBAL: emptyGlobal };
      const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
      if (r.status !== 0) throw new Error(r.stderr);
      return r.stdout.trim();
    };
    expect(plain(copy, "config", "--get", "maintenance.auto")).toBe("false");
    expect(plain(copy, "config", "--get", "gc.auto")).toBe("0");
    expect(plain(copy, "config", "--get", "remote.origin.url")).toBe("D:/copy/origin.git");
    expect(plain(template, "config", "--get", "remote.origin.url")).toBe("C:/template/origin.git");
    expect(plain(copy, "rev-parse", "HEAD")).toBe(plain(template, "rev-parse", "HEAD"));
    expect(plain(copy, "status", "--porcelain")).toBe("");
    expect(() => copyRepo(template, copy)).toThrow(/already exists/);
  });

  it("keeps a relative symlink relative in the copy, so it names the copy's own file", (context) => {
    const template = fresh("links");
    mkdirSync(path.join(template, ".git"), { recursive: true });
    writeFileSync(path.join(template, "target.txt"), "template\n");
    try {
      symlinkSync("target.txt", path.join(template, "link"), "file");
    } catch (error) {
      // Windows without Developer Mode or the privilege cannot create a symlink at all.
      if (error.code === "EPERM") context.skip();
      throw error;
    }

    const copy = copyRepo(template, fresh("links-copy"));
    expect(readlinkSync(path.join(copy, "link"))).toBe("target.txt");
    writeFileSync(path.join(copy, "link"), "copy\n");
    expect(readFileSync(path.join(template, "target.txt"), "utf-8")).toBe("template\n");
  });

  it("makes a bare clone that serves as a remote to fetch from", () => {
    const repo = fx.init(fresh("local"));
    const shas = fx.writeHistory(repo, THREE_COMMITS);
    const remote = fx.clone(repo, fresh("remote.git"), { bare: true });
    expect(fx.git(remote, "rev-parse", "--is-bare-repository")).toBe("true");
    expect(fx.git(remote, "config", "--file", path.join(remote, "config"), "--get", "maintenance.auto")).toBe("false");

    // A commit only the remote has, on a branch off M0.
    const pushed = fx.writeHistory(remote, {
      commits: [{ name: "elsewhere", branch: "pushed", parent: shas.m0, files: { "e.txt": "from elsewhere\n" } }],
    });
    setGitConfig(repo, { "remote.origin.url": remote, "remote.origin.fetch": "+refs/heads/*:refs/remotes/origin/*" });
    expect(() => fx.git(repo, "cat-file", "-e", `${pushed.elsewhere}^{commit}`)).toThrow();
    fx.git(repo, "fetch", "-q", "origin");
    expect(fx.git(repo, "rev-parse", "origin/pushed")).toBe(pushed.elsewhere);
    expect(fx.git(repo, "rev-parse", "origin/master")).toBe(shas.m1);
  });

  it("makes a non-bare clone with its work tree checked out and its origin set", () => {
    const origin = fx.init(fresh("origin.git"), { bare: true });
    const shas = fx.writeHistory(origin, { commits: [{ name: "base", files: { "shared.txt": "base\n" } }] });
    const repo = fx.clone(origin, fresh("main"));
    expect(readFileSync(path.join(repo, "shared.txt"), "utf8")).toBe("base\n");
    expect(fx.git(repo, "rev-parse", "origin/master")).toBe(shas.base);
    expect(fx.git(repo, "rev-parse", "--abbrev-ref", "master@{upstream}")).toBe("origin/master");
  });

  it("starts no maintenance process on a commit — and the check does see one when maintenance is on", () => {
    const repo = fx.init(fresh("maintenance"));
    fx.writeHistory(repo, THREE_COMMITS);
    const commit = (...config) => {
      writeFileSync(path.join(repo, "a.txt"), `changed ${++cases}\n`);
      return gitProcesses(() => fx.git(repo, ...config, "commit", "-qam", "a change"));
    };
    /** Every maintenance process started, seen from its own trace or from its parent's. */
    const maintenance = (processes) => [
      ...processes.filter((p) => p.name === "maintenance"),
      ...processes.flatMap((p) => p.children).filter((argv) => argv.includes("maintenance")),
    ];

    expect(fx.git(repo, "config", "--get", "maintenance.auto")).toBe("false");
    const off = commit();
    expect(off).toEqual([{ name: "commit", children: [] }]);
    expect(maintenance(off)).toEqual([]);

    // Positive control: the same commit with maintenance on does start one.
    const on = commit("-c", "maintenance.auto=true");
    expect(maintenance(on)).not.toEqual([]);
  });

  it("builds a three-commit fixture with a checked-out work tree in three git processes", () => {
    const processes = gitProcesses(() => {
      const repo = fx.init(fresh("count"));
      fx.writeHistory(repo, THREE_COMMITS);
    });
    // Sorted: one trace file per process, and their names do not promise start order.
    expect(processes.map((p) => p.name).sort()).toEqual(["fast-import", "init", "read-tree"]);
    expect(processes.flatMap((p) => p.children)).toEqual([]);
  });
});

describe("createGitFixture — what a commit and the environment carry", { timeout: 30_000 }, () => {
  it("writes a commit's own author and committer, and leaves the caller's -c user to decide its own commits", () => {
    const repo = fx.init(fresh("people"));
    const bot = { name: "renovate[bot]", email: "29139614+renovate[bot]@users.noreply.github.com" };
    const web = { name: "GitHub", email: "noreply@github.com" };
    const shas = fx.writeHistory(repo, {
      commits: [
        { name: "a", files: { "a.txt": "a\n" } },
        { name: "b", author: bot, committer: web, files: { "b.txt": "b\n" } },
      ],
    });
    const raw = (sha) => fx.git(repo, "cat-file", "commit", sha).split("\n");
    expect(raw(shas.a)).toContain(`author Fixture <fixture@example.invalid> ${FIXTURE_DATE}`);
    expect(raw(shas.b)).toContain(`author ${bot.name} <${bot.email}> ${FIXTURE_DATE}`);
    expect(raw(shas.b)).toContain(`committer ${web.name} <${web.email}> ${FIXTURE_DATE}`);

    writeFileSync(path.join(repo, "a.txt"), "changed\n");
    fx.git(repo, "-c", "user.name=Someone Else", "-c", "user.email=else@example.invalid", "commit", "-qam", "own");
    expect(fx.git(repo, "log", "-1", "--format=%an <%ae> / %cn <%ce> / %at")).toBe(
      "Someone Else <else@example.invalid> / Someone Else <else@example.invalid> / 1700000000",
    );
  });

  it("keeps the leading space of git's output", () => {
    const repo = fx.init(fresh("porcelain"));
    fx.writeHistory(repo, { commits: [{ name: "a", files: { "a.txt": "a\n", " lead.txt": "x\n" } }] });
    writeFileSync(path.join(repo, "a.txt"), "changed\n");
    expect(fx.git(repo, "status", "--porcelain")).toBe(" M a.txt");
    expect(fx.git(repo, "ls-tree", "--name-only", "HEAD").split("\n")).toEqual([" lead.txt", "a.txt"]);
  });

  it("round-trips a non-ASCII path and message, a CRLF payload and a binary Buffer", () => {
    const repo = fx.init(fresh("bytes"));
    const binary = Buffer.from([0, 1, 2, 0xff, 0x0a, 0x0d]);
    fx.writeHistory(repo, {
      commits: [
        {
          name: "ääkköset ✓",
          files: { "kansio/ö ü.txt": "ö\n", "crlf.txt": "one\r\ntwo\r\n", "blob.bin": binary },
        },
      ],
    });
    expect(fx.git(repo, "log", "-1", "--format=%s")).toBe("ääkköset ✓");
    expect(fx.git(repo, "ls-files", "-z").split("\0").filter(Boolean).sort()).toEqual([
      "blob.bin",
      "crlf.txt",
      "kansio/ö ü.txt",
    ]);
    expect(readFileSync(path.join(repo, "kansio", "ö ü.txt"), "utf8")).toBe("ö\n");
    expect(readFileSync(path.join(repo, "crlf.txt"), "utf8")).toBe("one\r\ntwo\r\n");
    expect(readFileSync(path.join(repo, "blob.bin")).equals(binary)).toBe(true);
    expect(fx.git(repo, "status", "--porcelain")).toBe("");
  });

  it("parents the first commit on an existing branch on its tip, and replaces the branch only when asked for a root", () => {
    const repo = fx.init(fresh("continue"));
    const first = fx.writeHistory(repo, THREE_COMMITS);
    const next = fx.writeHistory(repo, {
      commits: [
        { name: "on master", files: { "m.txt": "m\n" } },
        { name: "on feature", branch: "feature", files: { "f.txt": "f\n" } },
      ],
    });
    expect(fx.git(repo, "rev-parse", `${next["on master"]}^`)).toBe(first.m1);
    expect(fx.git(repo, "rev-parse", `${next["on feature"]}^`)).toBe(first.reviewed);
    expect(fx.git(repo, "rev-list", "--count", "master")).toBe("3");
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("one\ntwo\nthree\n");

    // The same through packed-refs, where a clone or `pack-refs` keeps a branch.
    const clone = fx.clone(repo, fresh("packed-refs"));
    const looseRef = path.join(clone, ".git", "refs", "heads", "master");
    if (existsSync(looseRef)) rmSync(looseRef);
    writeFileSync(path.join(clone, ".git", "packed-refs"), `${next["on master"]} refs/heads/master\n`);
    const onClone = fx.writeHistory(clone, { commits: [{ name: "after clone", files: { "x.txt": "x\n" } }] });
    expect(fx.git(clone, "rev-parse", `${onClone["after clone"]}^`)).toBe(next["on master"]);

    const root = fx.writeHistory(repo, { commits: [{ name: "fresh start", root: true, files: { "r.txt": "r\n" } }] });
    expect(fx.git(repo, "rev-list", "master")).toBe(root["fresh start"]);
    expect(fx.git(repo, "rev-parse", "feature")).toBe(next["on feature"]);
    expect(() => fastImportStream({ commits: [{ name: "x", root: true, parent: "y" }] })).toThrow(/root/);
  });

  it("refuses two names that came out as one commit", () => {
    const repo = fx.init(fresh("collide"));
    expect(() =>
      fx.writeHistory(repo, {
        commits: [
          { name: "reviewed", message: "same", branch: "a", files: { "a.txt": "a\n" } },
          { name: "head", message: "same", branch: "b", files: { "a.txt": "a\n" } },
        ],
      }),
    ).toThrow(/"reviewed" and "head" are one commit/);
  });

  it("puts commits on the branch HEAD names when the history names none", () => {
    const repo = fx.init(fresh("main"), { branch: "main" });
    const shas = fx.writeHistory(repo, { commits: [{ name: "a", files: { "a.txt": "a\n" } }] });
    expect(fx.git(repo, "rev-parse", "main")).toBe(shas.a);
    expect(fx.git(repo, "for-each-ref", "--format=%(refname)")).toBe("refs/heads/main");
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("a\n");
  });

  it("resolves relative paths rather than nesting them under the repository", () => {
    const rel = (label) => path.relative(process.cwd(), fresh(label));
    const repo = fx.init(rel("rel-repo"));
    expect(path.isAbsolute(repo)).toBe(true);
    fx.writeHistory(path.relative(process.cwd(), repo), { commits: [{ name: "a", files: { "a.txt": "a\n" } }] });
    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("a\n");
    const cloned = fx.clone(path.relative(process.cwd(), repo), rel("rel-clone"));
    expect(readFileSync(path.join(cloned, "a.txt"), "utf8")).toBe("a\n");
    const copied = copyRepo(path.relative(process.cwd(), repo), rel("rel-copy"));
    expect(readFileSync(path.join(copied, "a.txt"), "utf8")).toBe("a\n");
  });

  it("strips the GIT_* variables of its base — which would otherwise redirect git", () => {
    const decoy = fx.init(fresh("decoy"));
    const base = {
      ...process.env,
      GIT_DIR: path.join(decoy, ".git"),
      GIT_INDEX_FILE: path.join(decoy, "no-such-index"),
    };
    const own = createGitFixture(fresh("stripped"), { base });
    expect(own.env.GIT_DIR).toBeUndefined();
    expect(own.env.GIT_INDEX_FILE).toBeUndefined();

    const repo = own.init(fresh("stripped-repo"));
    const shas = own.writeHistory(repo, { commits: [{ name: "a", files: { "a.txt": "a\n" } }] });
    expect(own.git(repo, "rev-parse", "HEAD")).toBe(shas.a);
    expect(own.git(decoy, "for-each-ref")).toBe("");

    // The control: under the base itself, git in the repository reads the decoy instead.
    const r = spawnSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: repo, env: base, encoding: "utf8" });
    expect(path.resolve(r.stdout.trim())).toBe(path.resolve(decoy, ".git"));
  });

  it("strips a GIT_* variable in any spelling — which git on Windows reads as the same one", () => {
    const decoy = fx.init(fresh("decoy-case"));
    const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^git_/i.test(key)));
    const base = { ...clean, git_dir: path.join(decoy, ".git") };
    const own = createGitFixture(fresh("stripped-case"), { base });
    expect(Object.keys(own.env).filter((key) => /^git_dir$/i.test(key))).toEqual([]);

    const repo = own.init(fresh("stripped-case-repo"));
    const shas = own.writeHistory(repo, { commits: [{ name: "a", files: { "a.txt": "a\n" } }] });
    expect(own.git(repo, "rev-parse", "HEAD")).toBe(shas.a);

    // The control, where names are case-insensitive: under the base itself, git reads the decoy.
    if (process.platform === "win32") {
      const r = spawnSync("git", ["rev-parse", "--absolute-git-dir"], { cwd: repo, env: base, encoding: "utf8" });
      expect(path.resolve(r.stdout.trim())).toBe(path.resolve(decoy, ".git"));
    }
  });

  it("keeps the host's XDG attributes and ignore files out — and the plant does reach a plain git", () => {
    const host = fresh("host");
    mkdirSync(path.join(host, "xdg", "git"), { recursive: true });
    writeFileSync(path.join(host, "xdg", "git", "attributes"), "*.txt text eol=crlf\n");
    writeFileSync(path.join(host, "xdg", "git", "ignore"), "*.log\n");
    // No inherited GIT_* (a git hook running the suite sets GIT_DIR), so `hostGit` below reads `repo`, not the hook's.
    const hostEnv = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")),
    );
    const base = { ...hostEnv, HOME: host, USERPROFILE: host, XDG_CONFIG_HOME: path.join(host, "xdg") };
    const own = createGitFixture(fresh("host-fixture"), { base });
    const repo = own.init(fresh("host-repo"));
    own.writeHistory(repo, { commits: [{ name: "a", files: { "a.txt": "a\nb\n", "x.pdf": "%PDF\n" } }] });
    writeFileSync(path.join(repo, "debug.log"), "noise\n");

    expect(readFileSync(path.join(repo, "a.txt"), "utf8")).toBe("a\nb\n");
    expect(own.git(repo, "check-attr", "eol", "diff", "--", "a.txt", "x.pdf").split("\n")).toEqual([
      "a.txt: eol: unspecified",
      "a.txt: diff: unspecified",
      "x.pdf: eol: unspecified",
      "x.pdf: diff: unspecified",
    ]);
    expect(own.git(repo, "status", "--porcelain")).toBe("?? debug.log");

    // The repository's own config keeps them out for the code under test too, which runs
    // with the host's environment and no fixture global config.
    const emptyGlobal = path.join(host, "empty.gitconfig");
    writeFileSync(emptyGlobal, "");
    const hostGit = (cwd, ...args) => {
      const env = { ...base, GIT_CONFIG_GLOBAL: emptyGlobal, GIT_CONFIG_NOSYSTEM: "1" };
      const r = spawnSync("git", args, { cwd, env, encoding: "utf8" });
      // A failed git prints nothing on stdout, which an assertion expecting "" would take for a pass.
      if (r.error || r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.error ?? r.stderr}`);
      return r.stdout.trim();
    };
    expect(hostGit(repo, "check-attr", "eol", "--", "a.txt")).toBe("a.txt: eol: unspecified");
    expect(hostGit(repo, "status", "--porcelain")).toBe("?? debug.log");

    // The control: in a repository without the fixture config, the planted files do apply.
    const plainRepo = fresh("host-plain");
    mkdirSync(plainRepo);
    hostGit(plainRepo, "init", "-q");
    writeFileSync(path.join(plainRepo, "debug.log"), "noise\n");
    expect(hostGit(plainRepo, "check-attr", "eol", "--", "a.txt")).toBe("a.txt: eol: crlf");
    expect(hostGit(plainRepo, "status", "--porcelain")).toBe("");
  });
});
