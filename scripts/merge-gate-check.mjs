/**
 * Posts the `Merge gate` check that the ruleset on `master` requires (#2011):
 * whether a PR has the review its merge needs at its current head, as
 * `reviewVerdict` in `claude-hooks/merge-gate.mjs` says. Run by
 * `.github/workflows/merge-gate.yml` from `master`'s copy, never the PR's.
 *
 * The check stays in progress while the review is missing, which GitHub holds a
 * merge back for as it does a red one, so a PR waiting for its review does not
 * read as broken. It is red only when the PR cannot be read.
 *
 * Spec: `docs/superpowers/specs/2026-12-25-issue-2011-protect-master.md`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { gh, MAIN_BRANCH } from "./claude-hooks/lib.mjs";
import { baseChangedSince, prChangedFiles, prComments, replayRebase } from "./claude-hooks/merge-gate-reads.mjs";
import { ghReader, readPr } from "./claude-hooks/merge-gate-rest.mjs";
import { MERGE_GATE_CHECK, reviewVerdict } from "./claude-hooks/merge-gate.mjs";
import { HOME_REPO } from "./claude-hooks/rules-post.mjs";

/** The GitHub Actions app, whose token posts the check and which the ruleset names as its source. */
const ACTIONS_APP = 15368;
const PER_PAGE = 100;

/**
 * The PRs an event is about: its own, the one a run by hand names, or, for a
 * run by hand that names none, every open one into `master`. A `workflow_run`
 * names its PR only when the branch is in this repository, so it is found by
 * its head.
 */
export function eventPrs(event, read) {
  const number = event.pull_request?.number ?? event.issue?.number ?? event.inputs?.pr;
  if (number) return [Number(number)];
  const head = event.workflow_run?.head_sha;
  if (!head && !("inputs" in event)) throw new Error("the event names no pull request");
  const found = [];
  for (let page = 1; ; page++) {
    const got = read(`repos/${HOME_REPO}/pulls?state=open&base=${MAIN_BRANCH}&per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(got)) throw new Error(`could not read page ${page} of the open pull requests`);
    found.push(...got.filter((pr) => !head || pr.head.sha === head).map((pr) => pr.number));
    if (got.length < PER_PAGE) return found;
  }
}

/** The check run's fields for a PR that passes (`why` null), waits for its review, or could not be read. */
export function checkFields({ why, unread }) {
  if (unread)
    return { status: "completed", conclusion: "failure", output: { title: "Could not be read", summary: why } };
  if (why) return { status: "in_progress", output: { title: "Waiting for its review", summary: why } };
  const summary = "CodeRabbit approved this head, or the pull request is one that needs no approval.";
  return { status: "completed", conclusion: "success", output: { title: "Reviewed", summary } };
}

/** Judges one PR and posts the check on the head it judged; returns the line to log. `deps` holds the reads and `post`. */
export async function checkPr(number, deps) {
  const raw = deps.read(`repos/${HOME_REPO}/pulls/${number}`);
  if (!raw?.head?.sha) throw new Error(`could not read PR #${number}`);
  if (raw.state !== "open" || raw.base.ref !== MAIN_BRANCH)
    return `PR #${number} is not an open one into ${MAIN_BRANCH}.`;
  const pr = await deps.readPr(number);
  const why = pr
    ? reviewVerdict(pr, deps.gate, deps.cwd)
    : "GitHub's answers about this pull request were incomplete: re-run the failed Merge gate workflow.";
  const head = pr?.headRefOid ?? raw.head.sha;
  const runs = deps.read(
    `repos/${HOME_REPO}/commits/${head}/check-runs?check_name=${encodeURIComponent(MERGE_GATE_CHECK)}`,
  );
  // One run per head, moved on as the reviews change: a second one would leave the first beside it.
  const own = runs?.check_runs?.find((r) => r.app?.id === ACTIONS_APP);
  deps.post(own?.id, { name: MERGE_GATE_CHECK, head_sha: head, ...checkFields({ why, unread: !pr }) });
  if (!pr) throw new Error(`PR #${number}: ${why}`);
  return why ?? `PR #${number} at ${head} has the review it needs.`;
}

function realDeps() {
  const cwd = path.resolve(import.meta.dirname, "..");
  const read = ghReader(cwd);
  const home = { env: { GH_REPO: HOME_REPO } };
  return {
    cwd,
    read,
    readPr: (number) => readPr(read, HOME_REPO, number),
    gate: {
      replayRebase,
      prChangedFiles,
      baseChangedSince: (n, since, dir) => baseChangedSince(n, since, dir, home),
      prComments: (n, dir) => prComments(n, dir, home),
    },
    post: (id, fields) => {
      const at = `repos/${HOME_REPO}/check-runs${id ? `/${id}` : ""}`;
      const res = gh(["api", "-X", id ? "PATCH" : "POST", at, "--input", "-"], cwd, { input: JSON.stringify(fields) });
      if (!res.ok) throw new Error(`could not post the check: ${(res.err || res.out).trim()}`);
    },
  };
}

async function main() {
  const deps = realDeps();
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  for (const number of eventPrs(event, deps.read)) {
    try {
      console.log(await checkPr(number, deps));
    } catch (e) {
      // The others are still judged.
      console.log(`::error::${e.message}`);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
