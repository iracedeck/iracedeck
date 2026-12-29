/**
 * `node scripts/fix-evidence.mjs <pr>`: runs the CodeRabbit CLI on the fix a
 * pull request got after its last review and records the result as the commit
 * status `CodeRabbit CLI` on its head (#2213). Where it finds nothing, the merge
 * gate takes `@coderabbitai approve` for a small fix (`needsReviewAgain` in
 * `claude-hooks/merge-gate.mjs`), so the approval is asked for after it.
 *
 * It reads from the last commit CodeRabbit's reviews say something about, which
 * is never newer than the one the gate measures the fix from, or the whole
 * branch where that commit is gone from it or the base was merged in since.
 * `--fresh` matters: without it the CLI reads only what changed since its last
 * run here, so a finding nobody fixed would be missing from the next result.
 *
 * Every finished run is recorded, with findings too, always as a `success`: a
 * red status would block a PR that goes on to a normal review. A run that did
 * not finish or missed a file records nothing. Anyone who can write to the
 * repository can forge the status; it is there to stop a mistake.
 *
 * Spec: `docs/superpowers/specs/2026-12-29-issue-2213-skip-second-review.md`.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import { gh, git, run } from "./claude-hooks/lib.mjs";
import { ghReader, readPr } from "./claude-hooks/merge-gate-rest.mjs";
import { coderabbitReviews, LOCAL_REVIEW } from "./claude-hooks/merge-gate.mjs";
import { HOME_REPO } from "./claude-hooks/rules-post.mjs";

const USAGE = "Usage: node scripts/fix-evidence.mjs <pr number>";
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
  const read = new Set(last.reviewedFiles ?? []);
  const missed = files.filter((f) => !read.has(f));
  if (missed.length) return { reason: `it did not read ${missed.join(", ")}` };
  // Findings it could not verify are counted apart, and are findings to dispose of all the same.
  return { findings: last.findings + (last.unverifiedFindings ?? 0) };
}

/** Runs the review and records it; returns the exit code: 0 for no findings, 1 for some, 2 for no result. `deps` holds every read and write. */
export async function recordReview(argv, deps) {
  const { log } = deps;
  const stop = (why) => (log(why), 2);
  if (argv.length !== 1 || !/^[1-9]\d{0,8}$/.test(argv[0])) return stop(USAGE);
  const pr = await deps.readPr(Number(argv[0]));
  if (pr?.state !== "OPEN") return stop(`PR #${argv[0]} could not be read, or is not open.`);
  const head = pr.headRefOid;
  const lines = (args) => {
    const r = deps.git(args);
    if (!r.ok) throw new Error(`git ${args[0]} failed: ${r.err.trim()}`);
    return r.out.split("\0").filter(Boolean);
  };
  if (deps.git(["rev-parse", "HEAD"]).out.trim() !== head)
    return stop(`This tree is not at the head of PR #${pr.number}, ${head}: push or check it out first.`);
  if (lines(["status", "--porcelain", "-z"]).length) return stop("This tree has uncommitted changes.");
  const said = coderabbitReviews(pr.reviews).filter((r) => (r.body ?? "").trim());
  const reviewed = said.reduce((a, b) => ((b.submittedAt ?? "") >= (a?.submittedAt ?? "") ? b : a), undefined)?.commit
    .oid;
  const reaches =
    reviewed !== undefined &&
    reviewed !== head &&
    deps.git(["merge-base", "--is-ancestor", reviewed, head]).ok &&
    deps.git(["rev-list", "--merges", "--count", `${reviewed}..${head}`]).out.trim() === "0";
  const base = `origin/${pr.baseRefName}`;
  if (!reaches && !deps.git(["fetch", "--quiet", "origin", pr.baseRefName]).ok)
    return stop(`${base} could not be fetched.`);
  const range = reaches ? `${reviewed}..${head}` : `${base}...${head}`;
  const files = lines(["diff", "--name-only", "--no-renames", "--diff-filter=d", "-z", range]);
  log(`Reviewing ${range}, ${files.length} file(s). This takes up to 15 minutes.`);
  const result = readRun(deps.review(reaches ? ["--base-commit", reviewed] : ["--base", base]), files);
  if (result.reason) return stop(`Nothing recorded: the review does not count, because ${result.reason}.`);
  const from = reaches ? `since ${reviewed.slice(0, 9)}` : "in the whole branch";
  const description = `${result.findings} findings ${from}`;
  const posted = deps.post(head, { context: LOCAL_REVIEW, state: "success", description });
  if (!posted.ok)
    return stop(`The result, ${description}, could not be recorded: ${(posted.err || posted.out).trim()}`);
  log(`Recorded on ${head}: ${description}.`);
  return result.findings ? 1 : 0;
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
    post: (sha, fields) =>
      gh(["api", `repos/${HOME_REPO}/statuses/${sha}`, "--input", "-"], cwd, { input: JSON.stringify(fields) }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  process.exitCode = await recordReview(process.argv.slice(2), realDeps());
