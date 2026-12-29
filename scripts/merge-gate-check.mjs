/**
 * Posts the `Merge gate` check that the rulesets on `master` (#2011) and on
 * `release/*` (#2113) require: whether a PR has the review its merge needs at its current head, as
 * `reviewVerdict` in `claude-hooks/merge-gate.mjs` says. Run by
 * `.github/workflows/merge-gate.yml` from `master`'s copy, never the PR's.
 *
 * It is a commit status, not a check run: the newest status of a name is the one
 * that counts, so a later verdict replaces an earlier one, while GitHub does not
 * say that a finished check run can be opened again. It is pending while the
 * review is missing, which holds a merge back as a red one does without the PR
 * reading as broken, and red only when the PR could not be judged.
 *
 * Specs: `docs/superpowers/specs/2026-12-25-issue-2011-protect-master.md` and
 * `docs/superpowers/specs/2026-12-28-issue-2113-release-branches.md`.
 */
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { isReleaseBranch } from "./claude-hooks/branch-merge.mjs";
import { commentsRead } from "./claude-hooks/coderabbit-summary.mjs";
import { gh, MAIN_BRANCH } from "./claude-hooks/lib.mjs";
import {
  baseChangedSince,
  fixSize,
  prChangedFiles,
  prComments,
  replayRebase,
} from "./claude-hooks/merge-gate-reads.mjs";
import { fixEvidence, ghReader, readPr } from "./claude-hooks/merge-gate-rest.mjs";
import { MERGE_GATE_CHECK, passedText, reviewVerdict, speaksAgainst } from "./claude-hooks/merge-gate.mjs";
import { HOME_REPO } from "./claude-hooks/rules-post.mjs";

const PER_PAGE = 100;
/** The longest description GitHub takes on a status. */
const DESCRIPTION_MAX = 140;
/** Attempts at a verdict whose reads failed, and the wait between them. */
const TRIES = 3;
const RETRY_MS = 10_000;

/** Whether a PR into `base` is judged. */
const isJudgedBase = (base) => base === MAIN_BRANCH || isReleaseBranch(base);

/** Every open PR into `master` or a release branch, as the REST API lists them: it filters by one exact base only. */
function openPrs(read) {
  const found = [];
  for (let page = 1; ; page++) {
    const got = read(`repos/${HOME_REPO}/pulls?state=open&per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(got)) throw new Error(`could not read page ${page} of the open pull requests`);
    found.push(...got);
    if (got.length < PER_PAGE) return found.filter((pr) => isJudgedBase(pr.base.ref));
  }
}

/**
 * What an event asks to be judged: the heads, and its own PR's number where it
 * names one. A `workflow_run` goes by its head: it names a PR only when the
 * branch is in this repository, and may name a fork's. The head a push left is
 * not judged again: a PR gone from it can only have made its verdict too strict,
 * and the hourly run puts that right for another PR still there. A run on the
 * schedule, for a push to a branch PRs go into or by hand with no number is about
 * every open PR into `master` or a release branch.
 */
export function eventHeads(event, read) {
  const run = event.workflow_run;
  if (run) {
    const pr = run.pull_requests?.find((p) => p.head.sha === run.head_sha && p.base.repo.id === event.repository.id);
    return { own: pr?.number, heads: [run.head_sha] };
  }
  const own = Number(event.issue?.number ?? event.inputs?.pr) || undefined;
  if (own) {
    const head = read(`repos/${HOME_REPO}/pulls/${own}`)?.head?.sha;
    if (!head) throw new Error(`could not read PR #${own}`);
    return { own, heads: [head] };
  }
  if (!("inputs" in event) && !event.schedule && !event.after) throw new Error("the event names no pull request");
  return { heads: [...new Set(openPrs(read).map((p) => p.head.sha))] };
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
 * Whether PR `number` may merge at `head`: `{ why }`, null or the reason it may
 * not, or `undefined` for one no longer open at that head into a branch judged here, which
 * has no say in the head's check. The gate takes a read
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
    const { replayRebase, fixSize, fixEvidence, prChangedFiles, baseChangedSince, prComments } = deps.gate;
    try {
      const pr = await deps.readPr(number);
      if (!pr) throw new Error("GitHub's answers about it were incomplete");
      if (pr.state !== "OPEN" || !isJudgedBase(pr.baseRefName) || pr.headRefOid !== head) return undefined;
      const gate = {
        replayRebase: noting(replayRebase, (r) => r?.ok),
        fixSize: noting(fixSize, (r) => r?.ok),
        fixEvidence: noting(fixEvidence, (r) => r !== undefined),
        prChangedFiles: noting(prChangedFiles, (r) => r?.ok),
        baseChangedSince: noting(baseChangedSince, (r) => r !== undefined),
        prComments: noting(prComments, commentsRead),
      };
      const why = reviewVerdict(pr, gate, deps.cwd);
      if (why && failed.length) throw new Error(failed.join("; "));
      return { why, number, baseRefName: pr.baseRefName };
    } catch (e) {
      if (--left === 0) throw new Error(`could not judge PR #${number}: ${e.message}`, { cause: e });
    }
  }
}

/**
 * Judges the open PRs into `master` or a release branch that have `head` and posts the check on it;
 * returns the line to log. A status belongs to a commit and not to a PR, so it
 * passes only when each of them does. `own` is the event's PR, which GitHub's
 * list may not show yet. A verdict the head already shows is not posted again,
 * since GitHub keeps at most 1000 of a name on one commit. `deps` holds the
 * reads, `post` and `wait`.
 */
export async function checkHead(head, own, deps) {
  const readStatuses = () =>
    deps.read(`repos/${HOME_REPO}/commits/${head}/status?per_page=${PER_PAGE}`)?.statuses ?? [];
  const against = (statuses) =>
    statuses
      .filter(speaksAgainst)
      .map((s) => s.updated_at)
      .join();
  let verdicts;
  let statuses = readStatuses();
  let left = TRIES;
  let seen;
  try {
    // Evidence against a fix that came in while it was judged may not have been read, so it is judged again.
    do {
      if (left-- === 0) throw new Error(`the evidence on ${head} kept changing`);
      seen = against(statuses);
      verdicts = [];
      const listed = openPrs(deps.read).filter((pr) => pr.head.sha === head);
      for (const n of new Set([...(own ? [own] : []), ...listed.map((pr) => pr.number)])) {
        const verdict = await judge(n, head, deps);
        if (verdict) verdicts.push(verdict);
      }
      statuses = readStatuses();
    } while (against(statuses) !== seen);
  } catch (e) {
    deps.post(head, status("error", "Could not be judged: re-run the failed Merge gate workflow."));
    throw e;
  }
  if (!verdicts.length) return `No open pull request into ${MAIN_BRANCH} or a release branch has ${head}.`;
  const why = verdicts.find((v) => v.why)?.why;
  const verdict = why ? status("pending", why) : status("success", passedText(verdicts));
  const shown = statuses.find((s) => s.context === MERGE_GATE_CHECK);
  // `gateCheckPassed` takes no verdict older than evidence against the fix, so the same one is said again after it.
  const overtaken = statuses.some((s) => speaksAgainst(s) && s.updated_at >= shown?.updated_at);
  if (shown?.state !== verdict.state || shown.description !== verdict.description || overtaken)
    deps.post(head, verdict);
  return oneLine(why ?? `${head} has the review its merge needs.`);
}

function realDeps() {
  const cwd = path.resolve(import.meta.dirname, "..");
  const read = ghReader(cwd);
  const home = { env: { GH_REPO: HOME_REPO } };
  return {
    cwd,
    read,
    wait: sleep,
    judged: (head) => appendFileSync(process.env.GITHUB_ENV, `JUDGED=${head}\n`),
    readPr: (number) => readPr(read, HOME_REPO, number, { reviewOnly: true }),
    gate: {
      replayRebase,
      fixSize,
      fixEvidence: (repo, head, context) => fixEvidence(read, repo, head, context),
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

/**
 * Judges every head of the event, each whether or not another failed, and
 * returns whether all were judged. `deps.judged` is told of the event's first
 * head once its verdict stands, so that the workflow's last step, which posts
 * an error over a verdict that never came, leaves it alone.
 */
export async function judgeEvent(event, deps, log = console.log) {
  const { own, heads } = eventHeads(event, deps.read);
  let all = true;
  for (const head of heads) {
    try {
      log(await checkHead(head, head === heads[0] ? own : undefined, deps));
      if (head === heads[0]) deps.judged(head);
    } catch (e) {
      log(`::error::${oneLine(e.message)}`);
      all = false;
    }
  }
  return all;
}

async function main() {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  if (!(await judgeEvent(event, realDeps()))) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
