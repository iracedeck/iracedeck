/**
 * Whether a CI run has anything to check (#2089). Each job of the four CI
 * workflows runs this straight after the checkout and skips its other steps on
 * `run=false`, which a pull request that changes nothing but specs gets. No
 * step reads a spec but the test that scans every file for raw control bytes, so
 * a spec that has one gets a full run, whose test names the line. The *PR title
 * and specs* check always runs. A push that changes only specs starts none of these workflows (#1466);
 * a pull request cannot do the same, because a required check that never
 * starts blocks the merge.
 *
 *   node scripts/spec-only-change.mjs   # writes run=true|false to $GITHUB_OUTPUT
 *
 * On a pull request GitHub checks out the merge of the branch into its base,
 * so the first parent is the base and the difference is what the pull request
 * changes. That takes a checkout with `fetch-depth: 2`. Whenever the answer is
 * not certain, everything runs.
 *
 * It runs before any install, on the runner's own Node: built-in modules only.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";

import { findControlBytes } from "./lib/control-bytes.mjs";

/** The `paths-ignore` of the four workflows, `docs/superpowers/specs/**.md`. */
const SPEC = /^docs\/superpowers\/specs\/.+\.md$/;

/** Whether `files`, every path a change touches, are all specs; a change that touches nothing is not one. */
export function isSpecOnly(files) {
  return files.length > 0 && files.every((file) => SPEC.test(file));
}

const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });

/**
 * Every path the merge commit checked out in `cwd` changes against its first
 * parent, a renamed file under both its names. Throws when HEAD is no merge or
 * the parent was not fetched. `filter` is git's `--diff-filter`.
 */
export function filesOfMerge(cwd, filter = "") {
  git(cwd, "rev-parse", "--verify", "--quiet", "HEAD^2^{commit}");
  return git(cwd, "diff", "--name-only", "--no-renames", `--diff-filter=${filter}`, "-z", "HEAD^1", "HEAD")
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

/** The files the merge adds or changes that hold a raw control byte. */
function filesWithControlBytes(cwd) {
  return filesOfMerge(cwd, "d").filter((file) => findControlBytes(git(cwd, "show", `HEAD:${file}`)).length > 0);
}

/** Whether the run has work to do, and why. */
export function decide({ event, base, cwd }) {
  if (event !== "pull_request") return { run: true, reason: `a ${event || "local"} run checks everything` };
  // Changing a pull request's base starts no new run: one that only looked spec-only against
  // another branch would carry these green checks, and its code, to master.
  if (base !== "master") return { run: true, reason: `a spec pull request targets master, not ${base}` };

  let files;
  let offenders;
  try {
    files = filesOfMerge(cwd);
    if (!isSpecOnly(files)) return { run: true, reason: "more than specs change" };
    offenders = filesWithControlBytes(cwd);
  } catch (err) {
    return { run: true, reason: `cannot tell what changed, so everything runs: ${String(err.message).trim()}` };
  }

  return offenders.length > 0
    ? { run: true, reason: `only specs change, but there is a raw control byte in ${offenders.join(", ")}` }
    : { run: false, reason: `only specs change: ${files.join(", ")}` };
}

if (process.argv[1] && import.meta.url === url.pathToFileURL(path.resolve(process.argv[1])).href) {
  const { run, reason } = decide({
    event: process.env.GITHUB_EVENT_NAME,
    base: process.env.GITHUB_BASE_REF,
    cwd: process.cwd(),
  });

  console.log(`run=${run} (${reason})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}
