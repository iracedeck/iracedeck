/**
 * Records, in comments on a pull request that name its head, what lets a small
 * fix merge on `@coderabbitai approve` (#2213, `needsReviewAgain` in
 * `claude-hooks/merge-gate.mjs`), so the approval is asked for after both:
 *
 * - `node scripts/fix-evidence.mjs <pr>` runs the CodeRabbit CLI on the fix the
 *   pull request got after its last review, as `CodeRabbit CLI`.
 * - `node scripts/fix-evidence.mjs judge <pr> simple|not-simple "<reason>"`
 *   records what the fix judge of the `review-process` skill said, as `Fix judge`.
 *
 * The CLI reads from the last commit CodeRabbit's reviews say something about, which
 * is never newer than the one the gate measures the fix from, or the whole
 * branch where that commit is gone from it or the base was merged in since.
 * `--fresh` matters: without it the CLI reads only what changed since its last
 * run here, so a finding nobody fixed would be missing from the next result.
 *
 * Every finished run is recorded, with findings too. A run that did not finish
 * or missed a file records nothing. Either way the older results of its kind at
 * this head are struck out, before the run and again after it for one that ran
 * beside it, so that none counts again should a newer one be deleted. A comment
 * and not a commit status, which a cloud thread may not write (#2220). Anyone
 * who can write to the repository can forge either; it is there to stop a mistake.
 *
 * Both but a `not-simple` stop first at the review threads where CodeRabbit has
 * the last word (#2237), and list them, until each reply's number follows as read. The judge's record
 * names those numbers, and the gate refuses a reply that is not among them.
 *
 * Spec: `docs/superpowers/specs/2026-12-29-issue-2213-skip-second-review.md`.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { gh, git, run } from "./claude-hooks/lib.mjs";
import { evidenceComments, ghReader, openReplies, readPr } from "./claude-hooks/merge-gate-rest.mjs";
import {
  coderabbitReviews,
  evidenceComment,
  FIX_JUDGE,
  LOCAL_REVIEW,
  readReplies,
} from "./claude-hooks/merge-gate.mjs";
import { HOME_REPO } from "./claude-hooks/rules-post.mjs";

const USAGE =
  'Usage: node scripts/fix-evidence.mjs <pr number> [<reply number>...]\n       node scripts/fix-evidence.mjs judge <pr number> simple|not-simple "<reason>" [<reply number>...]';
const NUMBER = /^[1-9]\d{0,8}$/;
/** The CLI takes up to 15 minutes. */
const TIMEOUT_MS = 20 * 60_000;

/**
 * What a finished run of `coderabbit review --agent` says: `{ findings }`, or
 * `{ reason }` for one that did not finish or did not read every one of `files`.
 */
export function readRun({ ok, out }, files) {
  if (!ok) return { reason: "it did not exit cleanly" };
  let last;
  try {
    last = JSON.parse(out.trim().split("\n").at(-1));
  } catch {
    return { reason: "its last line is no JSON" };
  }
  if (last?.type !== "complete" || last.outcome !== "completed" || !Number.isSafeInteger(last.findings))
    return { reason: `it ended with ${last?.outcome ?? last?.type ?? "no result"}` };
  // It names the binaries apart, as it reads none. One in the fix itself the gate refuses.
  const read = new Set([...(last.reviewedFiles ?? []), ...(last.excludedBinaryFiles ?? [])]);
  const missed = files.filter((f) => !read.has(f));
  if (missed.length) return { reason: `it did not read ${missed.join(", ")}` };
  // Findings it could not verify are counted apart, and are findings to dispose of all the same.
  return { findings: last.findings + (last.unverifiedFindings ?? 0) };
}

/** Runs the command line and returns the exit code: 0 for no findings or `simple`, 1 for the opposite, 2 for no result. `deps` holds every read and write. */
export async function fixEvidence(argv, deps) {
  const judging = argv[0] === "judge";
  const [number, ...given] = judging ? argv.slice(1) : argv;
  const [answer, reason] = judging ? given.splice(0, 2) : [];
  const judged = /^(?:not-)?simple$/.test(answer ?? "") && reason?.trim();
  const stop = (why) => (deps.log(why), 2);
  if (!NUMBER.test(number ?? "") || (judging && !judged) || !given.every((id) => /^\d+(?:-\d+)?$/.test(id)))
    return stop(USAGE);
  const pr = await deps.readPr(Number(number));
  if (pr?.state !== "OPEN") return stop(`PR #${number} could not be read, or is not open.`);
  const head = pr.headRefOid;
  /** Strikes out the `context` results of the head, but for the newest where that is `own` or came after it; the exit code where it could not, or `undefined`. */
  const strikeOut = (context, own = Infinity) => {
    const old = deps.recorded(pr.number, head, context)?.filter(({ id }, i) => i || id < own);
    if (!old) return stop("The results recorded so far could not be read.");
    for (const { id, said } of old)
      if (!deps.edit(id, `~~\`${context}\` at ${head}: ${said}~~\n\nReplaced by a later run.`).ok)
        return stop(`An earlier result, ${said}, could not be struck out.`);
    return undefined;
  };
  /** Posts what `context` `said` of the head as a comment and returns `code`. */
  const record = (context, said, code) => {
    const posted = deps.post(pr.number, evidenceComment(context, head, said));
    if (!posted.ok) return stop(`The result, ${said}, could not be recorded: ${(posted.err || posted.out).trim()}`);
    const own = JSON.parse(posted.out).id;
    // Again, for a run beside this one that posted since the first time.
    const unstruck = strikeOut(context, own);
    if (unstruck) return unstruck;
    const newest = deps.recorded(pr.number, head, context)?.[0];
    if (!newest || newest.edited || newest.id !== own)
      return stop(
        "The comment is posted, but the merge gate does not go by it: its author may not push here, it was edited, another run posted a newer one, or it could not be read back.",
      );
    deps.log(`Recorded of ${head}: ${said}.`);
    return code;
  };
  const lines = (args) => {
    const r = deps.git(args);
    if (!r.ok) throw new Error(`git ${args[0]} failed: ${r.err.trim()}`);
    return r.out.split("\0").filter(Boolean);
  };
  const atHead = () => deps.git(["rev-parse", "HEAD"]).out.trim() === head;
  if (!atHead()) return stop(`This tree is not at the head of PR #${pr.number}, ${head}: push or check it out first.`);
  if (lines(["status", "--porcelain", "-z"]).length) return stop("This tree has uncommitted changes.");
  const open = deps.openReplies(pr.number);
  if (!open && answer !== "not-simple") return stop("CodeRabbit's replies in the review threads could not be read.");
  const unread = (open ?? []).filter(({ id }) => !given.includes(id));
  // A `not-simple` is always recorded, or an older `simple` would go on counting.
  if (unread.length && answer !== "not-simple")
    return stop(
      `CodeRabbit has the last word in these review threads. Fix what is still open, or have the fix judge read the reply and add its number to the command:\n${unread.map(({ id, url }) => `${id}  ${url}`).join("\n")}`,
    );
  const unstruck = strikeOut(judging ? FIX_JUDGE : LOCAL_REVIEW);
  if (unstruck) return unstruck;
  if (judging)
    return record(
      FIX_JUDGE,
      `${answer}: ${reason.trim()}${readReplies((open ?? []).filter((r) => !unread.includes(r)).map(({ id }) => id))}`,
      answer === "simple" ? 0 : 1,
    );
  const said = coderabbitReviews(pr.reviews).filter((r) => (r.body ?? "").trim());
  const reviewed = said.reduce((a, b) => ((b.submittedAt ?? "") >= (a?.submittedAt ?? "") ? b : a), undefined)?.commit
    .oid;
  const reaches =
    reviewed !== undefined &&
    reviewed !== head &&
    deps.git(["merge-base", "--is-ancestor", reviewed, head]).ok &&
    deps.git(["rev-list", "--merges", "--count", `${reviewed}..${head}`]).out.trim() === "0";
  // By its address: `origin` can be a fork.
  if (!reaches && !deps.git(["fetch", "--quiet", `https://github.com/${HOME_REPO}.git`, pr.baseRefOid]).ok)
    return stop(`The tip of ${pr.baseRefName}, ${pr.baseRefOid}, could not be fetched.`);
  const [from] = reaches ? [reviewed] : deps.git(["merge-base", pr.baseRefOid, head]).out.trim().split("\n");
  if (!from) return stop(`The branch shares no commit with ${pr.baseRefName}.`);
  const range = `${from}..${head}`;
  const files = lines(["diff", "--name-only", "--no-renames", "--diff-filter=d", "-z", range]);
  deps.log(`Reviewing ${range}, ${files.length} file(s). This takes up to 15 minutes.`);
  const result = readRun(deps.review(["--base-commit", from]), files);
  if (result.reason) return stop(`Nothing recorded: the review does not count, because ${result.reason}.`);
  if (!atHead()) return stop("Nothing recorded: this tree got a commit during the review.");
  const read = reaches ? `the fix since ${reviewed.slice(0, 9)}` : "the whole branch";
  return record(LOCAL_REVIEW, `${result.findings} findings: ${read}`, result.findings ? 1 : 0);
}

function realDeps() {
  const cwd = process.cwd();
  return {
    log: console.log,
    readPr: (number) => readPr(ghReader(cwd), HOME_REPO, number, { reviewOnly: true }),
    git: (args) => git(args, cwd),
    review: (range) => {
      const key = process.env.CODERABBIT_API_KEY;
      const args = ["review", "--agent", "--committed", "--fresh", ...range, ...(key ? ["--api-key", key] : [])];
      const res = run("coderabbit", args, { cwd, timeoutMs: TIMEOUT_MS, shim: false, maxBuffer: 64 * 1024 * 1024 });
      console.log(res.out);
      return res;
    },
    openReplies: (number) => openReplies(ghReader(cwd), HOME_REPO, number),
    recorded: (...args) => evidenceComments(ghReader(cwd), HOME_REPO, ...args),
    edit: (id, body) =>
      gh(["api", "-X", "PATCH", `repos/${HOME_REPO}/issues/comments/${id}`, "--input", "-"], cwd, {
        input: JSON.stringify({ body }),
      }),
    post: (number, body) =>
      gh(["api", `repos/${HOME_REPO}/issues/${number}/comments`, "--input", "-"], cwd, {
        input: JSON.stringify({ body }),
      }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await fixEvidence(process.argv.slice(2), realDeps()).catch((e) => {
    console.error(e);
    return 2;
  });
