/**
 * The merge gate's PR reads over GitHub's REST API (#2004), for
 * `scripts/merge-pr.mjs`: `gh pr view` and the gate's timeline and comment
 * reads are GraphQL, which a cloud thread is refused. Each returns what its
 * GraphQL counterpart gives `merge-gate.mjs`, so the gate judges both alike,
 * and every uncertain or partial read is `undefined`, which the gate refuses.
 */
import { setTimeout as sleep } from "node:timers/promises";

import { ghJson } from "./lib.mjs";
import { evidencePr, MERGE_GATE_CHECK, reviewDecision, reviewedText } from "./merge-gate.mjs";

const PER_PAGE = 100;
/** Pages read before a list is taken as too long to read whole. */
const MAX_PAGES = 10;
/** Reads of a PR whose merge state GitHub is still working out, and the wait between them. */
const MERGE_STATE_TRIES = 5;
const MERGE_STATE_WAIT_MS = 3_000;

/** Every item of a paged list, `pick` taking them out of a page, or `undefined` when any page cannot be read. */
function allPages(read, path, pick = (page) => page) {
  const items = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const got = pick(read(`${path}${path.includes("?") ? "&" : "?"}per_page=${PER_PAGE}&page=${page}`));
    if (!Array.isArray(got)) return undefined;
    items.push(...got);
    if (got.length < PER_PAGE) return items;
  }
  return undefined;
}

/** A user as `gh pr view --json author` names one: a GitHub App is `app/<slug>` with `is_bot`. */
const prAuthor = (user) =>
  user?.type === "Bot"
    ? { is_bot: true, login: `app/${String(user.login).replace(/\[bot\]$/, "")}` }
    : { is_bot: false, login: user?.login };

/**
 * The PR as `gh pr view --json …` gives it to the gate, or `undefined`. Waits
 * for GitHub to work out whether the PR can merge, and gives up on one it has
 * not: `UNKNOWN` would hide a BLOCKED or DIRTY PR from the gate. `read` takes
 * an API path and returns its JSON; `wait` is injected for the tests.
 * `reviewOnly` leaves out the merge state and the checks, which the review's
 * half of the gate never reads, so neither can make the PR unreadable.
 */
export async function readPr(read, repo, number, { wait = sleep, reviewOnly = false } = {}) {
  let pr;
  for (let i = 0; i < MERGE_STATE_TRIES; i++) {
    if (i) await wait(MERGE_STATE_WAIT_MS);
    pr = read(`repos/${repo}/pulls/${number}`);
    if (!pr?.head?.sha || !pr.base?.sha) return undefined;
    if (reviewOnly || pr.state !== "open" || (pr.mergeable_state && pr.mergeable_state !== "unknown")) break;
  }
  const state = pr.merged ? "MERGED" : String(pr.state).toUpperCase();
  const mergeState = pr.mergeable_state ?? "unknown";
  if (!reviewOnly && state === "OPEN" && mergeState === "unknown") return undefined;
  const head = pr.head.sha;
  const reviews = allPages(read, `repos/${repo}/pulls/${number}/reviews`);
  const checks = (at, pick) => (reviewOnly ? [] : allPages(read, `repos/${repo}/commits/${head}/${at}`, pick));
  const runs = checks("check-runs?filter=latest", (page) => page?.check_runs);
  const statuses = checks("status", (page) => page?.statuses);
  if (!reviews || !runs || !statuses) return undefined;
  const views = reviews.map((r) => ({
    author: { login: r.user?.login },
    authorAssociation: r.author_association,
    state: r.state,
    body: r.body,
    submittedAt: r.submitted_at,
    commit: { oid: r.commit_id },
  }));
  return {
    number: pr.number,
    url: pr.html_url,
    title: pr.title,
    state,
    author: prAuthor(pr.user),
    headRefOid: head,
    headRefName: pr.head.ref,
    // A fork that was deleted leaves no repository on the head.
    isCrossRepository: !pr.head.repo?.full_name || pr.head.repo.full_name !== pr.base.repo?.full_name,
    baseRefName: pr.base.ref,
    baseRefOid: pr.base.sha,
    reviewDecision: reviewDecision(views),
    isDraft: pr.draft === true,
    mergeStateStatus: mergeState.toUpperCase(),
    statusCheckRollup: [
      ...runs.map((r) => ({
        __typename: "CheckRun",
        name: r.name,
        status: String(r.status ?? "").toUpperCase(),
        conclusion: String(r.conclusion ?? "").toUpperCase(),
      })),
      ...statuses.map((s) => ({
        __typename: "StatusContext",
        context: s.context,
        state: String(s.state ?? "").toUpperCase(),
      })),
    ],
    reviews: views,
  };
}

/** The issue events of a PR that is given another base, by hand or by GitHub when its base branch goes. */
const BASE_MOVES = new Set(["base_ref_changed", "automatic_base_change_succeeded"]);

/**
 * Whether the PR's base was retargeted or force-pushed after `since`, as
 * `baseChangedSince` in `merge-gate-reads.mjs` answers it; `undefined` when
 * either read fails. REST has the two in different places: a retarget is an
 * issue event, which GitHub documents as absent from the timeline, and a
 * force-push of the base is in the repository's activity, newest first.
 */
export function baseMovedSince(read, repo, number, since) {
  // An entry without a time counts as after: "~" sorts past every date.
  const after = (time) => (time ?? "~") > (since ?? "");
  const events = allPages(read, `repos/${repo}/issues/${number}/events`);
  if (!events) return undefined;
  if (events.some((e) => BASE_MOVES.has(e?.event) && after(e.created_at))) return true;
  const base = read(`repos/${repo}/pulls/${number}`)?.base?.ref;
  if (!base) return undefined;
  const ref = encodeURIComponent(`refs/heads/${base}`);
  const pushes = read(`repos/${repo}/activity?ref=${ref}&activity_type=force_push&per_page=1`);
  return Array.isArray(pushes) ? pushes.some((p) => after(p?.timestamp)) : undefined;
}

/** The newest commit status named `context` on `head` that `counts`, `null` where there is none and `undefined` where it could not be read. */
function newestStatus(read, repo, head, context, counts = () => true) {
  // GitHub lists them newest first.
  const statuses = allPages(read, `repos/${repo}/commits/${head}/statuses`);
  return statuses && (statuses.find((s) => s?.context === context && counts(s)) ?? null);
}

/**
 * What the newest status named `context` on `head` says of PR `number`
 * (#2213), as `scripts/fix-evidence.mjs` wrote it: its description, `null`
 * where there is none or its run did not finish, `undefined` where it could
 * not be read. One about another PR with the same head is passed over; one
 * that names no PR is not, so it hides an older one.
 */
export function fixEvidence(read, repo, head, context, number) {
  const status = newestStatus(read, repo, head, context, (s) => (evidencePr(s.description) ?? number) === number);
  return status && (status.state === "success" ? String(status.description ?? "") : null);
}

/**
 * Whether the `Merge gate` check on `pr`'s head stands at success because
 * it took that head as reviewed, for that PR into its base (#2213): posted by GitHub
 * Actions, and naming the PR ({@link reviewedText}). `merge-gate-check.mjs`
 * judged it with the comment history that REST does not give.
 */
export function headReviewed(read, repo, pr) {
  const { state, creator, description } = newestStatus(read, repo, pr.headRefOid, MERGE_GATE_CHECK) ?? {};
  // `reviewedText`'s start and its list of PRs.
  const [start, own] = reviewedText([pr]).split(/(?<=: )/);
  const listed = description?.startsWith(start) ? description.slice(start.length).split(", ") : [];
  return state === "success" && creator?.login === "github-actions[bot]" && listed.includes(own);
}

/** A reader of API paths with gh, for the functions above. */
export const ghReader = (dir) => (path) => ghJson(["api", path], dir, { maxBuffer: 64 * 1024 * 1024 });
