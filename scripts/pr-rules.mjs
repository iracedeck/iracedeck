/**
 * The CI check behind two rules the command guards hold only where they run
 * (#2004): a PR title is a complete conventional subject with its issue
 * number, and a spec never rides on a feature branch. A cloud thread, another
 * contributor or the GitHub page reaches a PR past every guard, and this does
 * not. Run by `.github/workflows/pr-rules.yml` on a `pull_request` event.
 *
 * Exempt: Dependabot, whose titles carry no issue, and a `release/*` branch of
 * this repository, whose back-merge brings `master` whatever it holds.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ghJson, SPEC_DIR } from "./claude-hooks/lib.mjs";
import { isPrTitle, prTitleProblem } from "./lib/pr-title.mjs";

const PER_PAGE = 100;
/** GitHub lists at most 3000 of a PR's files. */
const MAX_PAGES = 30;

/** Whether the rules leave this PR (the event's `pull_request`) alone. */
export const isExempt = (pr) =>
  pr.user?.login === "dependabot[bot]" ||
  (/^release\//.test(pr.head?.ref ?? "") && pr.head.repo?.full_name === pr.base?.repo?.full_name);

/** What is wrong with a PR of this `title` that changes `files`, one line each. */
export function prProblems(title, files) {
  const problems = [];
  if (!isPrTitle(title)) problems.push(prTitleProblem(title));
  const specs = files.filter((f) => f.startsWith(SPEC_DIR));
  if (specs.length)
    problems.push(
      `Specs are committed to master on their own, never on a feature branch (.claude/rules/specs-and-plans.md): ${specs.join(", ")}`,
    );
  return problems;
}

/**
 * Every path the PR touches, both sides of a rename; throws when a page cannot
 * be read. `read` takes an API path and returns its JSON.
 */
export function prFiles(read, repo, number) {
  const files = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const got = read(`repos/${repo}/pulls/${number}/files?per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(got)) throw new Error(`could not read page ${page} of the files PR #${number} changes`);
    files.push(...got.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)));
    if (got.length < PER_PAGE) break;
  }
  return files;
}

function main() {
  const { pull_request: pr, repository } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  if (isExempt(pr)) {
    console.log(`PR #${pr.number} is Dependabot's or a release branch: nothing to check.`);
    return 0;
  }
  const read = (at) => ghJson(["api", at], process.cwd(), { maxBuffer: 64 * 1024 * 1024 });
  const problems = prProblems(pr.title, prFiles(read, repository.full_name, pr.number));
  for (const p of problems) console.log(`::error::${p.replaceAll("%", "%25").replaceAll("\n", "%0A")}`);
  if (problems.length === 0) console.log(`PR #${pr.number}: the title is in form and it changes no spec.`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
