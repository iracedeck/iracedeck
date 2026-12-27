/**
 * Whether a CI run has anything to check (#2089). Each job of the four CI
 * workflows runs this straight after the checkout and skips its other steps on
 * `run=false`, which a pull request that changes nothing but specs gets. No
 * step reads a spec, and the *PR title and specs* check, which does, always
 * runs. A push that changes only specs starts none of these workflows (#1466);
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

/** The `paths-ignore` of the four workflows, `docs/superpowers/specs/**.md`. */
const SPEC = /^docs\/superpowers\/specs\/.+\.md$/;

/** Whether `files`, every path a change touches, are all specs; a change that touches nothing is not one. */
export function isSpecOnly(files) {
  return files.length > 0 && files.every((file) => SPEC.test(file));
}

/**
 * Every path the merge commit checked out in `cwd` changes against its first
 * parent, a renamed file under both its names. Throws when HEAD is no merge or
 * the parent was not fetched.
 */
export function filesOfMerge(cwd) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  git("rev-parse", "--verify", "--quiet", "HEAD^2^{commit}");
  return git("diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD").split("\0").filter(Boolean);
}

/** Whether the run has work to do, and why. */
export function decide({ event, cwd }) {
  if (event !== "pull_request") return { run: true, reason: `a ${event || "local"} run checks everything` };

  let files;
  try {
    files = filesOfMerge(cwd);
  } catch (err) {
    return { run: true, reason: `cannot tell what changed, so everything runs: ${String(err.message).trim()}` };
  }

  return isSpecOnly(files)
    ? { run: false, reason: `only specs change: ${files.join(", ")}` }
    : { run: true, reason: "more than specs change" };
}

if (process.argv[1] && import.meta.url === url.pathToFileURL(path.resolve(process.argv[1])).href) {
  const { run, reason } = decide({ event: process.env.GITHUB_EVENT_NAME, cwd: process.cwd() });

  console.log(`run=${run} (${reason})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}
