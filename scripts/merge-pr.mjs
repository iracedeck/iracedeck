/**
 * `node scripts/merge-pr.mjs <pr> [--admin] [--check]`: merges a pull request
 * over the REST API behind the merge gate (#2004). It is the merge for a
 * checkout where `gh pr merge` cannot run, a cloud thread above all. The `gh api`
 * guard refuses a bare merge call and names this script, but no guard runs in a
 * project thread, so there it is used by choice. `--check` prints the gate's
 * verdict and merges nothing.
 *
 * The verdict is the gate's own (`claude-hooks/merge-gate.mjs`): the script
 * writes the `gh pr merge` command it stands for, pinned to the head it read,
 * and hands it to `mergeGateVerdict` with REST reads behind it. A refusal
 * exits 1. So does an ask, since there is no prompt here to put it to: the
 * maintainer merges such a PR. The one read with no REST counterpart is a
 * comment's edit history, so CodeRabbit's summary comment never counts here: a
 * head it reviewed without filing a review needs `@coderabbitai full review`,
 * and an approval that says nothing goes by the `Merge gate` check (#2213).
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { branchMergeKind } from "./claude-hooks/branch-merge.mjs";
import { gh } from "./claude-hooks/lib.mjs";
import {
  fixSize,
  headCheckRuns,
  prChangedFiles,
  pullRequestTestRuns,
  replayRebase,
  requiredStatusChecks,
} from "./claude-hooks/merge-gate-reads.mjs";
import {
  baseMovedSince,
  fixEvidence,
  ghReader,
  headReviewed,
  openReplies,
  readPr,
} from "./claude-hooks/merge-gate-rest.mjs";
import { mergeGateVerdict } from "./claude-hooks/merge-gate.mjs";
import { HOME_REPO } from "./claude-hooks/rules-post.mjs";
import { BASH } from "./claude-hooks/shell-lexer.mjs";
import { isSpecPrTitle, SPEC_MERGED } from "./lib/pr-title.mjs";

const USAGE = "Usage: node scripts/merge-pr.mjs <pr number> [--admin] [--check]";
const FLAGS = new Set(["--admin", "--check"]);

/** `{ number, admin, check }` from the arguments, or `undefined` for one it does not know or a missing number. */
export function parseArgs(argv) {
  const [number, ...more] = argv.filter((a) => !FLAGS.has(a));
  if (more.length || !/^[1-9]\d*$/.test(number ?? "")) return undefined;
  // Past this, Number() rounds to another PR's number.
  if (!Number.isSafeInteger(Number(number))) return undefined;
  return { number: Number(number), admin: argv.includes("--admin"), check: argv.includes("--check") };
}

/**
 * Judges the PR and, unless `--check` was given, merges it when the gate
 * passes it; returns the exit code. `deps` holds the reads (`readPr` and the
 * gate's own in `gate`), `merge` (`{ ok, out, err }`), `cwd` and `log`.
 */
export async function mergePr(argv, deps) {
  const { log } = deps;
  const args = parseArgs(argv);
  if (!args) {
    log(USAGE);
    return 2;
  }
  const pr = await deps.readPr(args.number);
  if (!pr) {
    log(`Not merging PR #${args.number}: it could not be read whole, or GitHub has not worked out if it can merge.`);
    return 1;
  }
  // Not left to the gate: `--admin` sets a missing approval aside, and would a draft with it.
  if (pr.isDraft) {
    log(`Not merging PR #${args.number}: it is a draft.`);
    return 1;
  }
  const kind = branchMergeKind(pr);
  const method = kind ? "merge" : "squash";
  const command = `gh pr merge ${args.number} --${method} --match-head-commit ${pr.headRefOid}${args.admin ? " --admin" : ""}`;
  const verdict = mergeGateVerdict(command, { ...deps.gate, cwd: deps.cwd, shell: BASH, prView: () => pr });
  if (verdict) {
    log(typeof verdict === "string" ? verdict : `Not merged; the maintainer decides this one. ${verdict.ask}`);
    return 1;
  }
  if (args.check) {
    log(`The merge gate passes PR #${args.number} (${pr.title}) at ${pr.headRefOid}. Nothing was merged (--check).`);
    return 0;
  }
  // GitHub refuses the merge when the head is no longer the one judged.
  const res = deps.merge(args.number, method, pr.headRefOid);
  if (!res.ok) {
    // A lost answer is no refusal: the merge may have happened.
    const why = (res.err || res.out).trim();
    const now = await deps.readPr(args.number);
    if (now?.state !== "MERGED") {
      log(
        now
          ? `PR #${args.number} is not merged: ${why}`
          : `PR #${args.number} may or may not be merged, look before anything else: ${why}`,
      );
      return 1;
    }
    // Somebody else's merge of a later push, not this one.
    if (now.headRefOid !== pr.headRefOid) {
      log(
        `PR #${args.number} was merged by someone else at ${now.headRefOid}, not the head judged here, ${pr.headRefOid}.`,
      );
      return 1;
    }
  }
  log(`Merged PR #${args.number} (${pr.title}) at ${pr.headRefOid}.`);
  if (kind) log("Still to do: watch the four CI runs on the merge commit. A merge that brings only specs starts none.");
  else if (isSpecPrTitle(pr.title)) log(SPEC_MERGED);
  else log("Still to do: move its Roadmap cards to Testing, and watch the four CI runs on the merge commit.");
  return 0;
}

function realDeps() {
  const cwd = path.resolve(import.meta.dirname, "..");
  const read = ghReader(cwd);
  return {
    cwd,
    log: console.log,
    readPr: (number) => readPr(read, HOME_REPO, number),
    merge: (number, method, sha) => {
      const fields = ["-f", `merge_method=${method}`, "-f", `sha=${sha}`];
      return gh(["api", "-X", "PUT", `repos/${HOME_REPO}/pulls/${number}/merge`, ...fields], cwd);
    },
    gate: {
      replayRebase,
      prChangedFiles,
      requiredChecks: requiredStatusChecks,
      checkRuns: headCheckRuns,
      testRuns: pullRequestTestRuns,
      baseChangedSince: (number, since) => baseMovedSince(read, HOME_REPO, number, since),
      fixSize,
      fixEvidence: (repo, number, head, context) => fixEvidence(read, repo, number, head, context),
      openReplies: (repo, number) => openReplies(read, repo, number),
      headReviewed: (repo, pr) => headReviewed(read, repo, pr),
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await mergePr(process.argv.slice(2), realDeps());
