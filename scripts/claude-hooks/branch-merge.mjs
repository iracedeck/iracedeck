/**
 * Whether a pull request merges one long-lived branch into another, and which
 * way (#2113). Such a merge keeps the source's commits, so squashing it would
 * put that branch's whole history into one commit and make the next merge
 * between the two conflict. The merge gate, `merge-pr.mjs`, `pr-rules.mjs` and
 * the `Merge gate` check all ask {@link branchMergeKind}, so they cannot differ.
 *
 * Spec: `docs/superpowers/specs/2026-12-28-issue-2113-release-branches.md`.
 */
import { MAIN_BRANCH } from "./lib.mjs";

export const BACK_MERGE = "back-merge";
export const SYNC = "sync";
export const RESOLVED_SYNC = "resolved-sync";
export const RELEASE_MERGE = "release-merge";

const RELEASE_PREFIX = "release/";
const SYNC_PREFIX = `sync/${MAIN_BRANCH}-into-`;

export const isReleaseBranch = (name) => (name ?? "").startsWith(RELEASE_PREFIX);

/** Whether `name` is the branch a sync's conflicts are resolved on, whichever release branch it is for. */
export const isSyncBranch = (name) => (name ?? "").startsWith(SYNC_PREFIX);

/** The branch that resolves the conflicts of merging `master` into `releaseBranch`: `sync/master-into-3.12`. */
export const syncBranchFor = (releaseBranch) => SYNC_PREFIX + releaseBranch.slice(RELEASE_PREFIX.length);

/**
 * What kind of branch merge `pr` is, `undefined` for an ordinary pull request.
 * It is read by the names `gh pr view` gives them. A branch of a fork is never
 * one, whatever it is called, and neither is one not shown to be from this
 * repository, because a sync merges without a review.
 *
 * - `back-merge`: a release branch into `master`. Never merged as a pull request.
 * - `sync`: `master` itself into a release branch.
 * - `resolved-sync`: the same with its conflicts resolved, on {@link syncBranchFor}'s branch.
 * - `release-merge`: one release branch into another.
 */
export function branchMergeKind({ headRefName: head, baseRefName: base, isCrossRepository }) {
  if (isCrossRepository !== false) return undefined;
  if (base === MAIN_BRANCH) return isReleaseBranch(head) ? BACK_MERGE : undefined;
  if (!isReleaseBranch(base)) return undefined;
  if (head === MAIN_BRANCH) return SYNC;
  if (isReleaseBranch(head)) return RELEASE_MERGE;
  return head === syncBranchFor(base) ? RESOLVED_SYNC : undefined;
}
