/**
 * The form of a pull request title: a complete conventional subject with the
 * issue number, since it becomes the squash commit and drives the release
 * notes (`.claude/rules/build-and-commit.md`). One pattern, read by the
 * command guard on `gh pr create` and `gh api …/pulls`
 * (`claude-hooks/rules-bash.mjs`) and by the CI check (`pr-rules.mjs`, #2004).
 */
const TITLE_RE = /^(feat|fix|improve|perf|refactor|docs|ci|chore|test|build|style|revert)(\([^)]+\))?!?: .+ \(#\d+\)$/;

/** Whether `title` is `<type>(<scope>): <description> (#<issue>)`, the scope optional. */
export const isPrTitle = (title) => typeof title === "string" && TITLE_RE.test(title);

/** What a refusal says about a title that is not in that form. */
export const prTitleProblem = (title) =>
  `PR title "${title}" must be \`<type>(<scope>): <description> (#<issue>)\` — it becomes the squash commit and drives the release notes (.claude/rules/build-and-commit.md).`;
