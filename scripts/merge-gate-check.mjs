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
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { gh, MAIN_BRANCH } from "./claude-hooks/lib.mjs";
import { baseChangedSince, prChangedFiles, prComments, replayRebase } from "./claude-hooks/merge-gate-reads.mjs";
import { ghReader, readPr } from "./claude-hooks/merge-gate-rest.mjs";
import { MERGE_GATE_CHECK, reviewVerdict } from "./claude-hooks/merge-gate.mjs";
import { HOME_REPO } from "./claude-hooks/rules-post.mjs";

const PER_PAGE = 100;
/** The longest description GitHub takes on a status. */
const DESCRIPTION_MAX = 140;
/** Attempts at a verdict whose reads failed, and the wait between them. */
const TRIES = 3;
const RETRY_MS = 10_000;

/** Every open PR into `master`, as the REST API lists them. */
function openPrs(read) {
  const found = [];
  for (let page = 1; ; page++) {
    const got = read(`repos/${HOME_REPO}/pulls?state=open&base=${MAIN_BRANCH}&per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(got)) throw new Error(`could not read page ${page} of the open pull requests`);
    found.push(...got);
    if (got.length < PER_PAGE) return found;
  }
}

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
  return openPrs(read)
    .filter((pr) => !head || pr.head.sha === head)
    .map((pr) => pr.number);
}

/**
 * `text` on one line with its control characters escaped. A file name in a
 * reason comes from the PR, and a line of the log that begins with `::` is a
 * command to the runner.
 */
const oneLine = (text) => String(text).replace(/[\p{Cc}\p{Cs}]/gu, (c) => JSON.stringify(c).slice(1, -1));

const status = (state, text) => {
  // An emoji in a file's name must not cost the verdict: a cut could halve one, which GitHub would refuse.
  const description = oneLine(text).replace(/[\u{10000}-\u{10ffff}]/gu, "?");
  return {
    context: MERGE_GATE_CHECK,
    state,
    description: description.length > DESCRIPTION_MAX ? `${description.slice(0, DESCRIPTION_MAX - 1)}…` : description,
  };
};

/**
 * Why PR `number` may not merge at `head`, or `null`. The gate takes a read
 * that failed as a no, which is right for a merge somebody asks for again, but
 * nothing asks for this check again, so such a no is tried again and then
 * thrown rather than passed off as a missing review.
 */
async function judge(number, head, deps) {
  for (let left = TRIES; ; await deps.wait(RETRY_MS)) {
    const failed = [];
    const noting =
      (read, worked) =>
      (...args) => {
        const got = read(...args);
        if (!worked(got)) failed.push(got?.reason ?? "GitHub did not answer");
        return got;
      };
    const { replayRebase, prChangedFiles, baseChangedSince, prComments } = deps.gate;
    try {
      const pr = await deps.readPr(number);
      if (!pr) throw new Error("GitHub's answers about it were incomplete");
      if (pr.headRefOid !== head) return `PR #${number} has a newer head, which its own run judges.`;
      const gate = {
        replayRebase: noting(replayRebase, (r) => r?.ok),
        prChangedFiles: noting(prChangedFiles, (r) => r?.ok),
        baseChangedSince: noting(baseChangedSince, (r) => r !== undefined),
        prComments: noting(prComments, (r) => r !== undefined),
      };
      const why = reviewVerdict(pr, gate, deps.cwd);
      if (why && failed.length) throw new Error(failed.join("; "));
      return why;
    } catch (e) {
      if (--left === 0) throw new Error(`could not judge PR #${number}: ${e.message}`, { cause: e });
    }
  }
}

/**
 * Judges one PR and posts the check on its head; returns the line to log.
 * `deps` holds the reads, `post` and `wait`. A status belongs to a commit and
 * not to a PR, so it passes only when every open PR with that head does; a PR
 * that closed leaves the verdict to the others.
 */
export async function checkPr(number, deps) {
  const raw = deps.read(`repos/${HOME_REPO}/pulls/${number}`);
  if (!raw?.head?.sha) throw new Error(`could not read PR #${number}`);
  const own = raw.state === "open" && raw.base.ref === MAIN_BRANCH ? [number] : [];
  const head = raw.head.sha;
  let why;
  try {
    const sharing = openPrs(deps.read).filter((pr) => pr.head.sha === head && pr.number !== number);
    const all = [...own, ...sharing.map((pr) => pr.number)];
    if (!all.length) return `PR #${number} is not an open one into ${MAIN_BRANCH}.`;
    for (const n of all) why = (await judge(n, head, deps)) ?? why;
  } catch (e) {
    deps.post(head, status("error", "Could not be judged: re-run the failed Merge gate workflow."));
    throw e;
  }
  deps.post(head, why ? status("pending", why) : status("success", "It has the review its merge needs."));
  return oneLine(why ?? `${head}, the head of PR #${number}, has the review it needs.`);
}

function realDeps() {
  const cwd = path.resolve(import.meta.dirname, "..");
  const read = ghReader(cwd);
  const home = { env: { GH_REPO: HOME_REPO } };
  return {
    cwd,
    read,
    wait: sleep,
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
