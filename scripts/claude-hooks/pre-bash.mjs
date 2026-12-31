/**
 * PreToolUse hook for the Bash and PowerShell tools: runs `rules-bash.mjs`
 * over the command with a real git/gh/filesystem context. Wired in
 * `.claude/settings.json`. A PowerShell command (#1520) is judged by the rules
 * that are not bash syntax, read as PowerShell reads it (`ctx.shell`).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  applyVerdict,
  currentBranch,
  ghJson,
  git,
  isInside,
  linkTargets,
  mainRepoRoot,
  originMasterFresh,
  pushRemote,
  readIndexFile,
  readInput,
  readRepoFile,
  setHookDeadline,
  specFilenames,
  toplevel,
  workspacePackages,
} from "./lib.mjs";
import {
  baseChangedSince,
  fixSize,
  headCheckRuns,
  prChangedFiles,
  prComments,
  pullRequestTestRuns,
  replayRebase,
  requiredStatusChecks,
} from "./merge-gate-reads.mjs";
import { fixEvidence, ghReader, openReplies } from "./merge-gate-rest.mjs";
import { checkBash } from "./rules-bash.mjs";
import { BASH, POWERSHELL } from "./shell-lexer.mjs";

const memo = (fn) => {
  const cache = new Map();
  return (...args) => {
    const key = JSON.stringify(args);
    if (!cache.has(key)) cache.set(key, fn(...args));
    return cache.get(key);
  };
};

// One deadline for every git and gh call this hook makes, inside its 60 s
// timeout: a PreToolUse hook that times out does not block the call (#1307).
setHookDeadline(Date.now() + 50_000);
const input = await readInput();
const command = input.tool_input?.command;
const MASTER_NEWS = ["log", "-m", "--format=", "--name-only", "--no-renames", "--no-relative", "master"];

if (typeof command === "string" && command.trim()) {
  const cwd = input.cwd ?? process.cwd();
  const ctx = {
    cwd,
    shell: input.tool_name === "PowerShell" ? POWERSHELL : BASH,
    branch: memo(currentBranch),
    staged: memo((dir) => lines(git(["diff", "--cached", "--name-only"], dir))),
    modified: memo((dir) => lines(git(["diff", "--name-only"], dir))),
    // A dir git cannot answer for (not a repo, or not on disk yet) falls back to the
    // SESSION's repo root, never to the dir itself — comparing a path against itself
    // is how a valid `worktree add` got denied as "inside the repo".
    mainRoot: memo((dir) => mainRepoRoot(dir) ?? mainRepoRoot(cwd) ?? cwd),
    originFresh: memo(originMasterFresh),
    // Specs are listed off origin/master, asked of the MAIN repository — the
    // ref a new ir-<n> is cut from, which the freshness check has just
    // confirmed current (see `specFilenames` for the fallback).
    //
    // `committedText` reads from wherever the commit will take the bytes, which
    // each rule works out per file: the INDEX for a file staged before this
    // command and not re-added by it, the WORKING copy for everything else — a
    // chained `git add spec.md && git commit` has staged nothing yet when this
    // hook runs, and `-a` and pathspec commits take the working copy anyway.
    // Read by the spec rule and the manifest Debug rule (#1338).
    specFiles: memo((dir) => specFilenames(mainRepoRoot(dir) ?? mainRepoRoot(cwd) ?? cwd)),
    committedText: memo((dir, rel, from) =>
      from === "index" ? readIndexFile(dir, rel) : readRepoFile(toplevel(dir) ?? mainRepoRoot(cwd) ?? cwd, rel),
    ),
    // The checkout's root, so a commit or add pathspec (relative to the
    // command's cwd) can be compared with a root-relative path.
    toplevel: memo((dir) => toplevel(dir)),
    // Root-relative like `staged`/`modified`, so a `git add <dir>` operand can be
    // matched against them.
    untracked: memo((dir) => lines(git(["ls-files", "--others", "--exclude-standard", "--full-name"], dir))),
    // Every path the branch changes since it left origin/master, `undefined` when git cannot say (#2011).
    branchFiles: memo((dir) => {
      const res = git(["diff", "--name-only", "--no-renames", "origin/master...HEAD"], dir);
      return res.ok ? lines(res) : undefined;
    }),
    // Where a push goes (#2011): the remote named, or the one git picks for the branch, with its push URLs.
    pushRemote: memo((dir, named) => pushRemote(dir, named)),
    // What the commits GitHub lacks change on master, each commit's own files, a
    // merge's against every parent. A push to trunk moves trunk/master alone, and
    // the glob, which git needs to name one ref, matches nothing without that remote.
    masterNews: memo((dir) => {
      const res = git([...MASTER_NEWS, "--not", "origin/master", "--remotes=trunk/maste[r]"], dir);
      return res.ok ? lines(res) : undefined;
    }),
    // A spec as `master` has it, `undefined` when it has none: a sync brings no other (#2113).
    masterText: memo((dir, rel) => {
      const res = git(["show", `origin/master:${rel}`], dir);
      return res.ok ? res.out : undefined;
    }),
    // Already in HEAD means this commit AMENDS the spec rather than adding it.
    tracked: memo((dir, rel) => git(["cat-file", "-e", `HEAD:${rel}`], dir).ok),
    // Over REST, like the parent below: `gh issue view` needs GraphQL, which a
    // cloud thread is refused, so every worktree there asked (#2004).
    issueLabels: memo((issue, dir) => ghJson(["api", `repos/{owner}/{repo}/issues/${issue}`], dir)),
    // The issue's parent with its Type, so the spec gate can accept an epic's
    // spec for its Work Item (#1920). `gh` answers 404 when there is no
    // parent, which `ghJson` reads as `undefined`. `{owner}/{repo}` is filled
    // in by `gh` from the checkout's remote.
    issueParent: memo((issue, dir) => ghJson(["api", `repos/{owner}/{repo}/issues/${issue}/parent`], dir)),
    linkTargets: memo(() => linkTargets()),
    // The deck-linked-tree rule judges a script by the command line it runs
    // (#1520): the nearest package.json at or above a directory, and the
    // workspace packages of a tree for a turbo task.
    scriptsAt: memo(nearestManifest),
    workspaceDirs: memo(packageDirs),
    // The checkout the command runs in, not the main one: `pnpm --filter`
    // resolves the workspace from its cwd, so a worktree whose manifests
    // differ from master's is judged by its own scripts (#1021).
    packages: memo(() => workspacePackages(toplevel(cwd) ?? mainRepoRoot(cwd) ?? cwd)),
    isInside,
    // The merge gate's PR read, in the directory the merge runs in. A repository
    // the merge names reaches gh as `GH_REPO`, since gh refuses `--repo` without
    // a PR argument; `url` tells the gate which repository gh read (#1393).
    prView: memo((ref, dir, repo) =>
      ghJson(
        [
          "pr",
          "view",
          ...(ref ? [ref] : []),
          "--json",
          "number,url,state,author,headRefOid,headRefName,isCrossRepository,baseRefName,baseRefOid,reviewDecision,mergeStateStatus,statusCheckRollup,reviews",
        ],
        dir,
        repoEnv(repo),
      ),
    ),
    // The merge gate's pure-rebase check (#1307), and its read of the files and
    // commit authors of a PR merged under `--admin` (#1648), once per head, base
    // and directory: a curly-quoted PowerShell command is judged twice.
    replayRebase: memo(replayRebase),
    // How big an approved but unread fix is, and what the local review found there (#2213).
    fixSize: memo(fixSize),
    fixEvidence: memo((repo, number, head, context, dir) => fixEvidence(ghReader(dir), repo, number, head, context)),
    openReplies: memo((repo, number, dir) => openReplies(ghReader(dir), repo, number)),
    prChangedFiles: memo(prChangedFiles),
    // The status checks the base branch's rules require, which a qualifying
    // `--admin` merge must show green (#1648), read of the confirmed repository.
    requiredChecks: memo((repo, branch, dir) => requiredStatusChecks(repo, branch, dir, repoEnv(repo))),
    // The head's check runs with the app that made each, read only when a
    // required check's rule names its source, which the rollup cannot show (#1820).
    checkRuns: memo((repo, head, dir) => headCheckRuns(repo, head, dir, repoEnv(repo))),
    // The tests of a sync's merge result, told from the other runs at its head (#2113).
    testRuns: memo((repo, head, base, dir) => pullRequestTestRuns(repo, head, base, dir, repoEnv(repo))),
    // Both read the repository the gate confirmed, as GH_REPO (#1393).
    baseChangedSince: memo((n, since, dir, repo) => baseChangedSince(n, since, dir, repoEnv(repo))),
    // CodeRabbit's summary comment, read only for a head without a review object of its own (#1386).
    prComments: memo((n, dir, repo) => prComments(n, dir, repoEnv(repo))),
  };
  let verdict;
  try {
    verdict = checkBash(command, ctx);
  } catch (e) {
    verdict = `Hook error in pre-bash.mjs (fix the hook, then retry): ${e?.stack ?? e}`;
  }
  applyVerdict(verdict);
}

/**
 * `{ dir, name, scripts }` of the nearest package.json at or above `dir`, as
 * pnpm, npm and `node --run` find it; `undefined` when there is none or the
 * nearest cannot be parsed, which leaves the script judged by its name.
 */
function nearestManifest(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    const file = path.join(d, "package.json");
    if (existsSync(file)) {
      try {
        const pkg = JSON.parse(readFileSync(file, "utf8"));
        return { dir: d, name: pkg.name, scripts: pkg.scripts ?? {} };
      } catch {
        return undefined;
      }
    }
    if (path.dirname(d) === d) return undefined;
  }
}

/** Every directory under `<root>/packages` that holds a package.json. */
function packageDirs(root) {
  const pkgs = path.join(root, "packages");
  try {
    return readdirSync(pkgs)
      .map((d) => path.join(pkgs, d))
      .filter((d) => existsSync(path.join(d, "package.json")));
  } catch {
    return [];
  }
}

/** `run` options that hand gh `repo` as `GH_REPO`; none without one. */
function repoEnv(repo) {
  return repo ? { env: { GH_REPO: repo } } : undefined;
}

function lines(res) {
  return res.ok ? res.out.split(/\r?\n/).filter(Boolean) : [];
}
