/**
 * The files whose pull requests CodeRabbit reviews again after every fix
 * (#2213): the guards and the merge gate, the settings window's request guard,
 * and what stores a user's settings and learned data. A PR that changes one of
 * them anywhere never merges a fix on an approval by command alone
 * (`merge-gate.mjs`). All seven Major findings measured in later reviews were in such PRs.
 *
 * The one list: `.claude/skills/review-process/SKILL.md` ("Small fixes skip the
 * second PR review") states the same globs in prose, and
 * `always-review-paths.test.mjs` fails when the two differ. Spec:
 * `docs/superpowers/specs/2026-12-29-issue-2213-skip-second-review.md`.
 *
 * Pure: no git, no filesystem.
 */
import { globToRegExp } from "./no-review-paths.mjs";

/** Repo-relative globs, read as `NO_REVIEW_PATHS` are. */
export const ALWAYS_REVIEW_PATHS = Object.freeze([
  "scripts/claude-hooks/**",
  "scripts/merge-pr.mjs",
  "scripts/merge-gate-check.mjs",
  "scripts/fix-evidence.mjs",
  ".github/workflows/merge-gate.yml",
  ".github/workflows/merge-gate-review.yml",
  "packages/settings-window/src/settings-window-guard.ts",
  "packages/settings-window/src/settings-window-server.ts",
  "packages/settings/src/settings-store.ts",
  "packages/settings/src/global-settings-migrations.ts",
  "packages/persisted-file/src/**",
  "packages/shared-file-store/src/**",
]);

// With `s`, so a line break in a file name does not take it off the list.
const MATCHERS = ALWAYS_REVIEW_PATHS.map((glob) => new RegExp(globToRegExp(glob).source, "s"));
/** A test changes nothing that runs, so it does not put a PR on the list. */
const TEST_FILE = /\.(?:test|test-support)\.[^./]+$/;

/** Whether `file`, a repo-relative path as git prints it, puts its PR on the list. Anything that is no path does. */
export const isAlwaysReviewPath = (file) =>
  typeof file !== "string" || (!TEST_FILE.test(file) && MATCHERS.some((re) => re.test(file)));
