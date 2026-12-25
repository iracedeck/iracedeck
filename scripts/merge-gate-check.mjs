/**
 * Posts the `Merge gate` check that the ruleset on `master` requires (#2011):
 * whether a PR has the review its merge needs at its current head, as
 * `reviewVerdict` in `claude-hooks/merge-gate.mjs` says. Run by
 * `.github/workflows/merge-gate.yml` from `master`'s copy, never the PR's.
 *
 * It is a commit status, not a check run: the newest status of a name is the one
 * that counts, so a later verdict replaces an earlier one, while GitHub does not
 * say that a finished check run can be opened again. It is pending while the
 * review is missing, which holds a merge back as a red one does without the PR
 * reading as broken, and red only when the PR could not be judged.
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

const PER_PAGE = 100;
/** The longest description GitHub takes on a status. */
const DESCRIPTION_MAX = 140;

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

/**
 * `text` on one line with its control characters escaped. A file name in a
 * reason comes from the PR, and a line of the log that begins with `::` is a
 * command to the runner.
 */
const oneLine = (text) => String(text).replace(/\p{Cc}/gu, (c) => JSON.stringify(c).slice(1, -1));

const status = (state, text) => {
  const description = oneLine(text);
  return {
    context: MERGE_GATE_CHECK,
    state,
    description: description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX - 1)}…` : description,
  };
};

/** Judges one PR and posts the check on the head it judged; returns the line to log. `deps` holds the reads and `post`. */
export async function checkPr(number, deps) {
  const raw = deps.read(`repos/${HOME_REPO}/pulls/${number}`);
  if (!raw?.head?.sha) throw new Error(`could not read PR #${number}`);
  if (raw.state !== "open" || raw.base.ref !== MAIN_BRANCH)
    return `PR #${number} is not an open one into ${MAIN_BRANCH}.`;
  let pr, why;
  try {
    pr = await deps.readPr(number);
    if (!pr) throw new Error("GitHub's answers about it were incomplete");
    why = reviewVerdict(pr, deps.gate, deps.cwd);
  } catch (e) {
    deps.post(raw.head.sha, status("error", "Could not be judged: re-run the failed Merge gate workflow."));
    throw new Error(`PR #${number}: ${e.message}`, { cause: e });
  }
  deps.post(pr.headRefOid, why ? status("pending", why) : status("success", "It has the review its merge needs."));
  return oneLine(why ?? `PR #${number} at ${pr.headRefOid} has the review it needs.`);
}

function realDeps() {
  const cwd = path.resolve(import.meta.dirname, "..");
  const read = ghReader(cwd);
  const home = { env: { GH_REPO: HOME_REPO } };
  return {
    cwd,
    read,
    readPr: (number) => readPr(read, HOME_REPO, number, { reviewOnly: true }),
    gate: {
      replayRebase,
      prChangedFiles,
      baseChangedSince: (n, since, dir) => baseChangedSince(n, since, dir, home),
      prComments: (n, dir) => prComments(n, dir, home),
    },
    post: (sha, fields) => {
      const { GITHUB_SERVER_URL: server, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run } = process.env;
      const input = JSON.stringify({ ...fields, target_url: `${server}/${repo}/actions/runs/${run}` });
      const res = gh(["api", `repos/${HOME_REPO}/statuses/${sha}`, "--input", "-"], cwd, { input });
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
      console.log(`::error::${oneLine(e.message)}`);
      process.exitCode = 1;
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
