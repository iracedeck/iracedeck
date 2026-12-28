/**
 * Whether a pull request merges one long-lived branch into another, and which
 * way (#2113). Such a merge keeps the source's commits, so squashing it would
 * put that branch's whole history into one commit and make the next merge
 * between the two conflict. The merge gate, `merge-pr.mjs`, `pr-rules.mjs` and
 * the `Merge gate` check all ask {@link branchMergeKind}, so they cannot differ.
 *
 * Spec: `docs/superpowers/specs/2026-12-28-issue-2113-release-branches.md` on `master`.
 */
import { MAIN_BRANCH } from "./lib.mjs";

export const BACK_MERGE = "back-merge";
export const SYNC = "sync";
export const RESOLVED_SYNC = "resolved-sync";
export const RELEASE_MERGE = "release-merge";

const RELEASE_PREFIX = "release/";
/** Every branch under it is a sync's, so a misspelled one can be told from an ordinary pull request. */
const SYNC_PREFIX = "sync/";

export const isReleaseBranch = (name) => (name ?? "").startsWith(RELEASE_PREFIX);

/** Whether `name` stands where only a sync branch does, well formed or not. */
export const isSyncBranch = (name) => (name ?? "").startsWith(SYNC_PREFIX);

const shortName = (branch) => (isReleaseBranch(branch) ? branch.slice(RELEASE_PREFIX.length) : branch);

/**
 * The branch on which `source` is merged into `releaseBranch` and its conflicts
 * are resolved: `sync/master-into-3.12`, or `sync/3.12-into-3.13`.
 */
export const syncBranchFor = (releaseBranch, source = MAIN_BRANCH) =>
  `${SYNC_PREFIX}${shortName(source)}-into-${shortName(releaseBranch)}`;

/** A release branch's name behind its prefix, `3.12`. */
const RELEASE_NAME = /^\d+\.\d+$/;

/** Whether `head` is {@link syncBranchFor}'s branch for `releaseBranch`, its source `master` or another release. */
function isSyncBranchFor(head, releaseBranch) {
  const target = shortName(releaseBranch);
  const end = `-into-${target}`;
  if (!isSyncBranch(head) || !head.endsWith(end)) return false;
  const source = head.slice(SYNC_PREFIX.length, -end.length);
  return source === MAIN_BRANCH || (RELEASE_NAME.test(source) && source !== target);
}

/**
 * What kind of branch merge `pr` is, `undefined` for an ordinary pull request.
 * It is read by the names `gh pr view` gives them. A branch of a fork is never
 * one, whatever it is called, and neither is one not shown to be from this
 * repository, because a sync merges without a review.
 *
 * - `back-merge`: a release branch into `master`. Never merged as a pull request.
 * - `sync`: `master` itself into a release branch.
 * - `resolved-sync`: a merge into a release branch made on {@link syncBranchFor}'s
 *   branch, its conflicts resolved there.
 * - `release-merge`: one release branch itself into another. Never merged as a
 *   pull request, since GitHub deletes a merged pull request's branch; it goes
 *   through a sync branch.
 */
export function branchMergeKind({ headRefName: head, baseRefName: base, isCrossRepository }) {
  if (isCrossRepository !== false) return undefined;
  if (base === MAIN_BRANCH) return isReleaseBranch(head) ? BACK_MERGE : undefined;
  if (!isReleaseBranch(base)) return undefined;
  if (head === MAIN_BRANCH) return SYNC;
  if (isReleaseBranch(head)) return RELEASE_MERGE;
  return isSyncBranchFor(head, base) ? RESOLVED_SYNC : undefined;
}
