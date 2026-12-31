/**
 * The merge gate's PR reads over GitHub's REST API (#2004), for
 * `scripts/merge-pr.mjs`: `gh pr view` and the gate's timeline and comment
 * reads are GraphQL, which a cloud thread is refused. Each returns what its
 * GraphQL counterpart gives `merge-gate.mjs`, so the gate judges both alike,
 * and every uncertain or partial read is `undefined`, which the gate refuses.
 */
import { setTimeout as sleep } from "node:timers/promises";

import { ghJson } from "./lib.mjs";
import {
  isCodeRabbits,
  isSettled,
  MERGE_GATE_CHECK,
  readEvidence,
  reviewDecision,
  reviewedText,
} from "./merge-gate.mjs";

const PER_PAGE = 100;
/** Pages read before a list is taken as too long to read whole. */
const MAX_PAGES = 10;
/** Reads of a PR whose merge state GitHub is still working out, and the wait between them. */
const MERGE_STATE_TRIES = 5;
const MERGE_STATE_WAIT_MS = 3_000;

/** Reads of a list of several pages before it is taken as one that keeps changing. */
const MAX_READS = 4;

/**
 * Every item of a paged list, `pick` taking them out of a page, or `undefined`
 * when any page cannot be read. One that goes from an earlier page between two
 * requests moves the rest up, and the first of the next page is never seen, so
 * a list of several pages counts only once two reads in a row give the same.
 */
function allPages(read, path, pick = (page) => page) {
  let before;
  for (let tries = 0; tries < MAX_READS; tries++) {
    const items = onePass(read, path, pick);
    if (!items || items.length < PER_PAGE) return items;
    const ids = items.map(({ id }) => id).join();
    if (ids === before) return items;
    before = ids;
  }
  return undefined;
}

/** {@link allPages} read once, from the first page to the last. */
function onePass(read, path, pick) {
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

/** The newest commit status named `context` on `head`, `null` where there is none and `undefined` where it could not be read. */
function newestStatus(read, repo, head, context) {
  // GitHub lists them newest first.
  const statuses = allPages(read, `repos/${repo}/commits/${head}/statuses`);
  return statuses && (statuses.find((s) => s?.context === context) ?? null);
}

/** The permissions of someone who may push; `maintain` reads as `write` here. */
const WRITERS = new Set(["admin", "write"]);

/**
 * The PR's comments that `scripts/fix-evidence.mjs` wrote as `context` evidence
 * at `head` (#2213), newest first, each `{ id, said, edited }`, or `undefined`
 * where they could not be read. Comments and not commit statuses, since a cloud
 * thread may write only the first (#2220). Anyone may comment on a public
 * repository, so one by someone who may not push to it is left out. Asked of the
 * permission rather than `author_association`, which can hide a private
 * membership of the organization.
 */
export function evidenceComments(read, repo, number, head, context) {
  const comments = allPages(read, `repos/${repo}/issues/${number}/comments`);
  if (!comments) return undefined;
  const found = comments.flatMap(({ id, user, body, created_at, updated_at }) => {
    const evidence = readEvidence(body);
    if (evidence?.context !== context || evidence.head !== head || !user?.login) return [];
    return [{ id, said: evidence.said, edited: created_at !== updated_at, login: user.login }];
  });
  const writers = whoMayPush(read, repo, found);
  // GitHub lists them oldest first.
  return writers && found.filter(({ login }) => writers.has(login)).toReversed();
}

/** The logins among `people`, each `{ login }`, who may push to the repository, or `undefined` where one could not be read. */
function whoMayPush(read, repo, people) {
  const writers = new Set();
  for (const login of new Set(people.map((p) => p.login))) {
    const permission = read(`repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`)?.permission;
    if (!permission) return undefined;
    if (WRITERS.has(permission)) writers.add(login);
  }
  return writers;
}

/** Whether a reply in a thread was edited. CodeRabbit edits the finding that starts one only to mark it as addressed. */
const isEdited = (comment) => !!comment.in_reply_to_id && comment.updated_at !== comment.created_at;
/** When a comment got the text it has. */
const saidAt = (comment) => (isEdited(comment) ? comment.updated_at : comment.created_at);
/** The comment's number, with the time of its last edit in seconds where it has one, so that another edit makes another. */
const version = (comment) =>
  isEdited(comment) ? `${comment.id}-${Date.parse(comment.updated_at) / 1000}` : String(comment.id);

/**
 * The comments with which CodeRabbit has the last word in a review thread of
 * the PR (#2237), each `{ id, url }` with the {@link version} as `id`, or
 * `undefined` where they could not be read. Resolved threads too, since we resolve a thread before CodeRabbit
 * answers. A reply that settles the finding is left out, and an answer counts
 * only from someone who may push, as anyone may comment, and only as a new
 * comment: an edit of an older answer can be a typo. A bot's is passed
 * over, since GitHub gives no permission of one.
 */
export function openReplies(read, repo, number) {
  const comments = allPages(read, `repos/${repo}/pulls/${number}/comments`);
  if (!comments) return undefined;
  const unsettled = [];
  for (const thread of Map.groupBy(comments, (c) => c.in_reply_to_id ?? c.id).values()) {
    const last = thread
      .filter(isCodeRabbits)
      .toSorted((a, b) => (saidAt(a) < saidAt(b) ? -1 : saidAt(a) > saidAt(b) ? 1 : a.id - b.id))
      .at(-1);
    if (!last || isSettled(last)) continue;
    const isLater = (c) => (isEdited(last) ? c.created_at > saidAt(last) : c.id > last.id);
    const later = thread.filter((c) => isLater(c) && c.user?.login && c.user.type !== "Bot");
    unsettled.push({ last, answers: later.map((c) => c.user) });
  }
  const writers = whoMayPush(
    read,
    repo,
    unsettled.flatMap(({ answers }) => answers),
  );
  return (
    writers &&
    unsettled
      .filter(({ answers }) => !answers.some(({ login }) => writers.has(login)))
      .map(({ last }) => ({ id: version(last), url: last.html_url }))
  );
}

/**
 * What the newest of the {@link evidenceComments} says: `null` where there is
 * none or it was edited since, `undefined` where they could not be read. A
 * deleted one leaves no trace, but the script strikes out the older ones before
 * it records another, so none of them counts in its place.
 */
export function fixEvidence(read, repo, number, head, context) {
  const comments = evidenceComments(read, repo, number, head, context);
  return comments && (comments[0] && !comments[0].edited ? comments[0].said : null);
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
