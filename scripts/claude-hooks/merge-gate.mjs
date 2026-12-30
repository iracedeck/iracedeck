/**
 * The merge gate (#1307, #1386, #1393, #1634, #1648), split out of
 * `rules-bash.mjs` in #1659: the verdict on a `gh pr merge`, the gate's own
 * reading of the merge command, and the CodeRabbit, Dependabot and status-check
 * judgements it rests on. Pure, like the rules: every git and gh read reaches
 * it through the context (`merge-gate-reads.mjs` and `lib.mjs` supply them in
 * `pre-bash.mjs`), so its tests hand in a fake one. `rules-bash.mjs` keeps the
 * rule's entry, in its place in the rule order, and delegates to
 * {@link mergeGateVerdict}; `post-bash.mjs` reads its trigger, {@link firstMerge}.
 */
import { isAlwaysReviewPath } from "./always-review-paths.mjs";
import {
  BACK_MERGE,
  branchMergeKind,
  isReleaseBranch,
  isSyncBranch,
  RELEASE_MERGE,
  SYNC,
  syncBranchFor,
} from "./branch-merge.mjs";
import { FULL_SHA, rangeChain, readCoverage, readSummary } from "./coderabbit-summary.mjs";
import { MAIN_BRANCH } from "./lib.mjs";
import { frontmatterChanged, hasConfigFrontmatter, isNoReviewPath, NO_REVIEW_PATHS } from "./no-review-paths.mjs";
import { assignedGhRepo, HOME_REPO, isHomeRepo, mergeRepo, repoOfUrl } from "./rules-post.mjs";
import {
  BAR,
  cdsAhead,
  CHAIN_AND_BACKGROUND,
  CLOBBER_BAR,
  cmd,
  COMMAND_LEAD,
  envMask,
  has,
  inNonPosixString,
  literal,
  matchesAt,
  pipeReading,
  plainValue,
  programStart,
  ranges,
  readByNonPosixShell,
  segmentTokens,
  stringEnd,
  trustedIn,
  trustedMask,
  view,
} from "./shell-lexer.mjs";

/** CodeRabbit's login as `gh` reports it — exact, so a look-alike account cannot stand in for it. */
const CODERABBIT = /^coderabbitai(\[bot\])?$/i;

/**
 * The CodeRabbit reviews that say what it SAW. GitHub files a thread reply as
 * a COMMENTED review with an empty body, at whatever commit the PR head was
 * when the reply landed — counting one would mark an unreviewed commit as
 * reviewed (#1307 review, PR #1300's reply review 5395629514).
 */
export const coderabbitReviews = (reviews) =>
  (reviews ?? []).filter(
    (r) => CODERABBIT.test(r.author?.login ?? "") && !(r.state === "COMMENTED" && !(r.body ?? "").trim()),
  );

/**
 * A review that does not itself show CodeRabbit read the commit (#2213): one
 * that found nothing approves with an empty body, and so does
 * `@coderabbitai approve`, at whatever the head is by then. A dismissal changes
 * the state and not what it shows, so the state is not asked. PR 2207 passed the
 * gate on one of a head nobody had reviewed. {@link provenReviews} tells them apart.
 */
const saysNothing = (r) => !(r.body ?? "").trim();

/**
 * CodeRabbit's reviews that show it read their commit: `{ reviews }`, those
 * that say something and the others of a commit its summary comment
 * says it reviewed (`readCoverage`). `reason` says why the summary proved none.
 */
function provenReviews(bot, comments) {
  if (!bot.some(saysNothing)) return { reviews: bot };
  const coverage = readCoverage(comments);
  const reviews = bot.filter((r) => !saysNothing(r) || (coverage.ok && coverage.commits.has(r.commit?.oid)));
  return { reviews, reason: coverage.reason };
}

/** Who may stand behind an approval: someone with a role in the repository, or CodeRabbit. */
const APPROVERS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const mayApprove = (r) => APPROVERS.has(r.authorAssociation) || CODERABBIT.test(r.author?.login ?? "");

/**
 * GitHub's `reviewDecision` worked out from the PR's reviews, oldest first, for
 * where GitHub gives none: REST never does, and a base branch whose rules ask
 * for no approval leaves it empty (#2011). Each reviewer's last review that is
 * no plain comment counts. Stricter than GitHub where the two could differ: a
 * request for changes by anyone stands, and an approval counts only from
 * {@link mayApprove}.
 */
export function reviewDecision(reviews) {
  const last = new Map();
  for (const r of reviews ?? [])
    if (r.state !== "COMMENTED" && r.state !== "PENDING") last.set(r.author?.login ?? null, r);
  const standing = [...last.values()];
  if (standing.some((r) => r.state === "CHANGES_REQUESTED")) return "CHANGES_REQUESTED";
  return standing.some((r) => r.state === "APPROVED" && mayApprove(r)) ? "APPROVED" : "REVIEW_REQUIRED";
}

/** The newest of a non-empty list: gh lists reviews oldest first, and `submittedAt` decides when both carry it. */
const newestReview = (reviews) => reviews.reduce((a, b) => ((b.submittedAt ?? "") >= (a.submittedAt ?? "") ? b : a));

/**
 * The required check `scripts/merge-gate-check.mjs` posts, the job in `merge-gate.yml` that runs it, and the
 * empty one in `merge-gate-review.yml` that starts it.
 */
export const MERGE_GATE_CHECK = "Merge gate";
export const MERGE_GATE_JOB = "Judge the review";
export const MERGE_GATE_SIGNAL = "Signal the merge gate";
/** What `scripts/fix-evidence.mjs` records a run of the CodeRabbit CLI as, in a comment on the PR (#2213, #2220). A copy from before #2220 posts a commit status of the name. */
export const LOCAL_REVIEW = "CodeRabbit CLI";
/** What it records the fix judge's answer as. */
export const FIX_JUDGE = "Fix judge";
/**
 * What the `Merge gate` check says of the PRs whose head it took as reviewed, each
 * `{ number, baseRefName }`: a status belongs to a commit, which another PR can
 * have too. A PR it passed on a small fix's evidence is not among them, since
 * `merge-pr.mjs` can read that evidence itself, and as it stands by then.
 */
export const reviewedText = (prs) =>
  `Has the review its merge needs: ${prs.map((pr) => `#${pr.number} into ${pr.baseRefName}`).join(", ")}`;
/** How each of the two starts for a small fix that may merge without another PR review. */
const WANTED = { [LOCAL_REVIEW]: "0 findings", [FIX_JUDGE]: "simple" };
/**
 * The comment that records `said` as the `context` evidence at `head` (#2220).
 * An `@` in it would mention someone, and `@coderabbitai review` spend a review.
 */
export const evidenceComment = (context, head, said) =>
  `\`${context}\` at ${head}: ${said.replace(/[\p{Cc}\p{Zl}\p{Zp}@]+/gu, " ").trim()}\n\nRecorded by \`scripts/fix-evidence.mjs\` for the merge gate, which does not count it once it is edited.`;
/**
 * What an {@link evidenceComment} records, `{ context, head, said }`, or `undefined` for any other comment, one
 * that only starts with a copied first line included. GitHub or a tool may add lines below it.
 */
export function readEvidence(body) {
  const [, context, head, said] = /^`([^`]+)` at ([0-9a-f]{40}): (.+)/.exec(body ?? "") ?? [];
  if (!Object.hasOwn(WANTED, context ?? "") || !body.startsWith(evidenceComment(context, head, said))) return undefined;
  return { context, head, said };
}
/** What the fix judge's result ends in where CodeRabbit had the last word in a review thread: the ids of the replies it read (#2237). */
export const readReplies = (ids) => (ids.length ? ` (replies read: ${ids.join(", ")})` : "");
/** The ids {@link readReplies} wrote at the end of `said`. */
const repliesRead = (said) => (/ \(replies read: ([\d-]+(?:, [\d-]+)*)\)$/.exec(said ?? "")?.[1] ?? "").split(", ");
/** How CodeRabbit ends a reply that withdraws its finding or takes it as fixed. */
const SETTLED =
  /\n\nReview thread resolved\.\s+<sub><i>You are interacting with an AI system\.<\/i><\/sub>\s+<!-- This is an auto-generated reply by CodeRabbit -->\s*$/;
/** Whether a review comment, as REST gives it, is CodeRabbit's. */
export const isCodeRabbits = (comment) => CODERABBIT.test(comment.user?.login ?? "");
/** Whether CodeRabbit's `comment` leaves nothing open in its thread. */
export const isSettled = (comment) => SETTLED.test(comment.body ?? "");
/** The most lines a fix may add and remove, together, and still merge without another PR review (#2213). */
export const SMALL_FIX_LINES = 100;
/** What this gate never waits for, nor takes for a check that ran: it judges the same itself, and a job that failed once stays red beside a later pass. */
const OWN_CHECKS = new Set([MERGE_GATE_CHECK, MERGE_GATE_JOB, MERGE_GATE_SIGNAL, LOCAL_REVIEW, FIX_JUDGE]);

/** The `run-name` `ci-test.yml` gives its run of a pull request, by which {@link untestedSync} knows it. */
export const testRunName = (number, base, tip) => `Tests of #${number} into ${base} at ${tip}`;

const NO_BACK_MERGE_PR =
  "a release branch goes into `master` by a local merge pushed over `trunk` from Niklas's PC, never as a pull request, which GitHub would squash (*Back-merging a release branch* in the `release` skill)";

/**
 * Why a branch merge of this `kind` never goes through its pull request, or
 * `undefined` (#2113). Its start has to say it: a check shows 140 characters.
 */
function noPullRequest(kind, pr) {
  if (kind === BACK_MERGE) return NO_BACK_MERGE_PR;
  if (kind === RELEASE_MERGE)
    return `GitHub would delete \`${pr.headRefName}\` after the merge: merge it on the branch \`${syncBranchFor(pr.baseRefName, pr.headRefName)}\` and open that (the \`release\` skill)`;
  if (!kind && !pr.isCrossRepository && isReleaseBranch(pr.baseRefName) && isSyncBranch(pr.headRefName))
    return `\`${pr.headRefName}\` is no sync branch of ${pr.baseRefName}, so its history would be squashed: name it as in \`${syncBranchFor(pr.baseRefName)}\` (the \`release\` skill)`;
  return undefined;
}

/**
 * What the PR's reviews lack for a merge, and whether the head still has to be
 * shown reviewed, by the summary or as a pure rebase ({@link unreviewedHeadVerdict}).
 * A {@link saysNothing} at the head does not show it.
 */
function reviewProblems(pr, bot) {
  const problems = [];
  if (pr.reviewDecision !== "APPROVED")
    problems.push(`reviewDecision is ${pr.reviewDecision ?? "unset"}, not APPROVED`);
  if (bot.length === 0) {
    problems.push(`no CodeRabbit review at head ${pr.headRefOid.slice(0, 9)}`);
    return { problems, rebaseCheck: false };
  }
  const newest = newestReview(bot).state;
  if (!bot.some((r) => r.state === "APPROVED")) problems.push("CodeRabbit has never approved this PR");
  // An approval survives a push, so it must not carry a later review that withheld one, whatever was pushed since.
  else if (newest !== "APPROVED")
    problems.push(
      `CodeRabbit's newest review is ${newest}, not an approval (answer its points and ask \`@coderabbitai review\`; where that posts no approval, ask \`@coderabbitai approve\`)`,
    );
  return { problems, rebaseCheck: !bot.some((r) => r.commit?.oid === pr.headRefOid && !saysNothing(r)) };
}

/**
 * Whether the PR has the review its merge needs at its current head, for the
 * required `Merge gate` check (`scripts/merge-gate-check.mjs`, #2011): `null`,
 * or the reason it has not. This is the review half of {@link mergeGateVerdict}
 * from the same parts, so the check passes nothing the gate refuses. A PR
 * nobody can approve ({@link adminQualifies}) needs none, judged by its files.
 * An ask is a no, since a check has nobody to ask. A sync of `master` into a
 * release branch needs no review, since all of it had one on the way to `master` (#2113).
 */
export function reviewVerdict(pr, ctx, dir) {
  const at = `PR #${pr.number} at ${pr.headRefOid.slice(0, 9)}`;
  const kind = branchMergeKind(pr);
  const never = noPullRequest(kind, pr);
  if (never) return `${at}: ${never}.`;
  if (pr.reviewDecision === "CHANGES_REQUESTED") return `${at}: a review asked for changes.`;
  if (kind === SYNC) return null;
  const q = adminQualifies(pr, ctx, kind, dir);
  if (q.ok) return null;
  const bot = coderabbitReviews(pr.reviews);
  const { problems, rebaseCheck } = reviewProblems(pr, bot);
  if (problems.length)
    return `${at}: ${problems.join("; ")}; and it is not a PR that needs no approval, since ${q.why}.`;
  const verdict = rebaseCheck ? unreviewedHeadVerdict(pr, bot, ctx, kind, dir) : null;
  return verdict?.ask ?? verdict;
}

/**
 * Why a sync's merge result is not shown to be tested, or `undefined` (#2113).
 * Its head is `master`'s own commit, so the checks on it may be `master`'s push
 * run's, or those of another pull request of the same commit, and neither another
 * base nor a push to the base starts new tests. So the newest test run named after
 * this pull request, this base and the commit it is at now has to be green. The other CI workflows start on the
 * same events, and the rollup has already shown all of them green.
 */
function untestedSync(pr, ctx, dir) {
  const read = ctx.testRuns?.(HOME_REPO, pr.headRefOid, pr.baseRefName, dir) ?? {
    ok: false,
    reason: "the test runs were not read",
  };
  if (!read.ok) return `whether the merge itself was tested is unknown: ${read.reason}`;
  const name = testRunName(pr.number, pr.baseRefName, read.tip);
  const run = read.runs.find((r) => r.title === name);
  if (run?.status === "completed" && run.conclusion === "success") return undefined;
  if (run) return `the run "${name}" is ${run.conclusion ?? run.status}, not green`;
  return `no tests have run on the merge itself: there is no run "${name}". Wait for it, or close the pull request and open a new one where ${pr.baseRefName} has moved since, or it once had conflicts or another base`;
}

/** A `gh pr merge` in the masked text: where the gate reads the repository and directory from. */
export const GH_PR_MERGE = /\bgh\s+pr\s+merge\b/;
/**
 * What runs a command beside the merge rather than before or after it: a pipe
 * (`|`, `|&`, not `||`, nor the `|` of a `>|` redirection, #1821, whose `>||`
 * is `>|` and a pipe), or a lone `&` that backgrounds one (not `&&`, nor a
 * redirect's `>&`, `<&` or `&>`).
 */
const CONCURRENT = new RegExp(String.raw`(?<!${BAR})${BAR}(?!\|)|(?<![<>&|])&(?![>&])`);
/** A character of one command's own text: no separator, and a `|` only as part of a `>|` redirection (#1821). */
const OWN_CHAR = String.raw`(?:[^;&|\n]|${CLOBBER_BAR})`;
/**
 * A merge with a flag ahead of `merge` (`gh pr -R o/r merge`) or ahead of
 * `pr` (`gh -R o/r pr merge`), which the gate's shape never reads (#1393);
 * read past a `>|` redirection as past `>` (#1821).
 */
const FLAG_BEFORE_MERGE = cmd(new RegExp(String.raw`gh\s+pr\s+-${OWN_CHAR}*?\bmerge\b`));
const FLAG_BEFORE_PR = cmd(new RegExp(String.raw`gh\s+-${OWN_CHAR}*?\bpr\b${OWN_CHAR}*?\bmerge\b`));
/** The wrappers a merge's own prefix may carry, without options of their own. */
const MERGE_PREFIX_WORDS = new Set(["!", "command", "env", "exec", "nohup", "time"]);

/**
 * Whether a merge's own prefix — the text between its segment's start and
 * `gh` — is one the gate can read whole (#1393): the wrappers above, `timeout`
 * with a plain duration, and assignments of anything but gh's and git's own
 * variables, `GH_REPO` aside, which the gate reads. An option to a wrapper
 * (`env -C<dir>`, `env -i`, `env -u GH_REPO`) or a `GIT_DIR` can move what gh
 * resolves the merge to, so anything else is refused. Names are compared in
 * any case: Windows hands gh its environment case-blind. A redirection
 * (`2>/dev/null`, `</dev/null`, #1606 review) moves nothing gh reads, so it is
 * read too, unless its target runs a command (`>(…)`, a backtick).
 */
function plainMergePrefix(prefix) {
  const words = prefix
    .replace(/^[\s($]*/, "")
    .split(/\s+/)
    .filter(Boolean);
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (MERGE_PREFIX_WORDS.has(w)) continue;
    if (w === "timeout" && /^\d+(?:\.\d+)?[smhd]?$/.test(words[k + 1] ?? "")) {
      k++;
      continue;
    }
    const name = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(w)?.[1];
    if (name && (name === "GH_REPO" || !/^(?:GH|GIT)_/i.test(name))) continue;
    const redirect = REDIRECT_WORD.exec(w);
    if (redirect) {
      const target = redirect[1] || words[++k];
      if (target !== undefined && !/[()\x60]/.test(target)) continue;
    }
    return false;
  }
  return true;
}

/** A redirection word: an optional fd and one operator, the target attached in group 1 or in the next word. */
const REDIRECT_WORD = /^\d*(?:<<<|[<>]&|&>>?|>>|>\||<>|<|>)(.*)$/;

/** The other spelling of each boolean `gh pr merge` flag the gate tests, so a false value clears both (#1820). */
const FLAG_SPELLINGS = new Map(
  [
    ["-s", "--squash"],
    ["-m", "--merge"],
    ["-r", "--rebase"],
    ["-d", "--delete-branch"],
  ].flatMap(([a, b]) => [
    [a, b],
    [b, a],
  ]),
);

/** `gh pr merge` flags that take a value, so the value is never read as the PR or as a flag. */
const MERGE_VALUE_FLAGS = new Set([
  "--match-head-commit",
  "--body",
  "-b",
  "--body-file",
  "-F",
  "--subject",
  "-t",
  "--author-email",
  "-A",
  "--repo",
  "-R",
]);

/**
 * The segments of a chained command that are a `gh pr merge`, split at `&&`,
 * `||`, `;`, `|`, `&` and newline in the trusted-masked text: each a
 * `{ raw, flat, trusted }` slice for {@link parseMerge}, `trusted` when the
 * mask stands over that slice (`trustedIn` in `shell-lexer.mjs`, #1607).
 */
export function mergeSegments(command) {
  const lead = new RegExp(String.raw`^[\s($]*${COMMAND_LEAD}gh\s+pr\s+merge\b`);
  const { text, flat } = view(command);
  return ranges(text, CHAIN_AND_BACKGROUND)
    .filter(([a, b]) => lead.test(text.slice(a, b)))
    .map(([a, b]) => ({ raw: command.slice(a, b), flat: flat.slice(a, b), trusted: trustedIn(command, a, b) }));
}

/** A `gh pr merge` at command position, or carried there by a shell or a wrapper ({@link firstMerge}, the merge gate). */
const MERGE_AT = cmd(/gh\s+pr\s+merge\b/);

/**
 * The first `gh pr merge` the command runs, parsed ({@link parseMerge}) and
 * with `index`, where its program word starts; `undefined` when there is
 * none. The post-hook's trigger, which reads the one notion of command
 * position every pre-hook guard reads (`matchesAt` in `shell-lexer.mjs`,
 * #1607, #1634): a `gh pr merge` counts only where `gh` is the program, in
 * masked and raw text alike — after a command boundary and a {@link
 * COMMAND_LEAD} (`timeout 5 gh …`, `GH_REPO=x gh …`, `bash -c 'ls; gh …'`),
 * as the program a `sudo`, `nice`, `stdbuf` or `winpty` runs or after `find
 * -exec`, or as the first word a fed shell runs (`bash -c 'gh pr merge 5'`,
 * `echo 'gh pr merge 5' | bash`). A mention as an argument is none: `echo gh
 * pr merge 1603`, a `git log -- gh pr merge 1603`, or a grep for it beside a
 * `bash $SCRIPT`, which used to move #1603's card.
 *
 * Each merge is read in the reading of the shell that runs it (#1821): one
 * inside a string the command hands to a shell with no `>|` ({@link
 * inNonPosixString}: `cmd /c "… ^>|gh pr merge 7"`) in the reading with
 * every `|` a pipe ({@link pipeReading}), every other one in the typed
 * reading, where bash's own `>|` is a redirection
 * (`>| /dev/null gh pr merge 7; pwsh -c …`). The first merge either finds, by
 * position, is the one; they never claim the same position. Reading the whole
 * command in one of the two once lost the other's merges.
 */
export function firstMerge(typed) {
  const pipes = readByNonPosixShell(typed) ? pipeReading(typed) : undefined;
  const typedMerge = firstMergeIn(typed, (at) => pipes === undefined || !inNonPosixString(typed, at));
  const pipeMerge = pipes === undefined ? undefined : firstMergeIn(pipes, (at) => inNonPosixString(typed, at));
  if (!pipeMerge) return typedMerge;
  return !typedMerge || pipeMerge.index < typedMerge.index ? pipeMerge : typedMerge;
}

/** The first `gh pr merge` of `command` whose program word starts at a view index `mine` accepts ({@link firstMerge}). */
function firstMergeIn(command, mine) {
  const { text, flat } = view(command);
  for (const m of matchesAt(command, MERGE_AT)) {
    // From the start of the program word, so its raw text is read whole (#1606).
    const start = programStart(command, m.program);
    if (!mine(start)) continue;
    const rest = text.slice(start).search(CHAIN_AND_BACKGROUND);
    let end = rest < 0 ? text.length : start + rest;
    // A merge inside a string a shell runs ends at that string's close (#1634).
    const close = stringEnd(command, start);
    if (close !== undefined && close < end) end = close;
    // Through the mask only where it stands over the merge's own text (#1607).
    const merge = parseMerge({
      raw: command.slice(start, end),
      flat: flat.slice(start, end),
      trusted: trustedIn(command, start, end),
    });
    return { ...merge, index: start };
  }
  return undefined;
}

/**
 * The deny for a `gh pr merge` that is not its own command (#1634): the first
 * word of a string a shell runs (`bash -c 'gh pr merge 7'`, `pwsh -Command
 * "…"`), or the program a wrapper runs (`sudo gh pr merge 7`, `nice gh …`),
 * or a later command of such a string (`bash -c 'ls; gh pr merge 7'`, #1646);
 * `eval`, a printer piped into a shell and a here-string are refused before
 * the gate (#1659). Until #1634 no trap saw either,
 * so such a merge passed the gate unread; the gate reads the PR before the command runs and
 * cannot follow what a shell or a wrapper does to the repository, the
 * checkout or the environment in between, so it refuses rather than judge
 * the merge as if typed directly. `m` is the `matchesAt` result.
 */
const carriedMerge = (m) =>
  m.how === "command"
    ? `This \`gh pr merge\` is not its own command: it is a command of a string \`${m.shell}\` runs, and the gate cannot read what that shell does around it — where it runs, what reaches it, what else it runs. Type the merge directly, as its own command: \`gh pr merge <pr> --squash\` (#1634, #1646).`
    : m.how === "shell"
      ? `This \`gh pr merge\` is not its own command: it is the first word of a string \`${m.via}\` runs, and the gate cannot read what that shell does around it — where it runs, what reaches it, what else it runs. Type the merge directly, as its own command: \`gh pr merge <pr> --squash\` (#1634).`
      : `This \`gh pr merge\` is not its own command: it runs under \`${m.via}\`, which can change what gh resolves the PR and the repository to after the gate has read them. Type the merge directly, as its own command, with nothing ahead of it but a plain \`cd <dir> &&\` (#1634).`;

/**
 * Every `gh pr merge` in the RAW text — the backstop for a separator the split
 * does not know, and for a merge the mask hid. It counts raw text so that it
 * shares no blind spot with the mask it backs up (#1321 review), and it is
 * reached only once a merge at command position has matched, so a command that
 * merely mentions one never pays for it. The raw count takes the spellings of
 * the program a bare regex can see (`gh.exe`, `"gh"`, `GH`), and the larger of
 * it and the count in the rewritten text wins (#1606): a quoted path to gh is
 * seen only by the second, a merge inside a string handed to nothing only by
 * the first. Only the program's case is folded: `pr merge` is gh's own
 * subcommand, in lower case, so `GH PR MERGE` in a body is no merge (#1606
 * review).
 */
const mergeMentions = (command) =>
  Math.max(
    (command.match(/\b[Gg][Hh](?:\.[Ee][Xx][Ee])?\b["']?\s+pr\s+merge\b/g) ?? []).length,
    (view(command).text.match(/\bgh\s+pr\s+merge\b/g) ?? []).length,
  );

/**
 * One `gh pr merge` segment's own arguments: the PR ref, the boolean flags and
 * the `--match-head-commit` value (the last one, as gh's flag parser takes
 * it), and whether they were `readable`. Read from the segment's words, so a
 * flag inside `--body "…"`, after a `#`, behind a redirection or in another
 * command of the chain is not taken for the merge's own.
 *
 * With a trusted mask the words are the `flat` text's: a quoted value is one
 * word however many newlines, `;` or `--admin` it carries, and only a word
 * whose raw text equals its flat shape — a plain literal — is taken as the PR
 * or the pin. A quoted or substituted PR is unreadable, and the gate refuses
 * it rather than judging the current branch's PR in its place; a quoted pin
 * reads as no pin, which checks more, never less. A flag is read by its
 * shape, which for a quoted plain word is the token the shell hands gh
 * (`"--admin"` is `--admin`, #1877). Without a trusted mask the raw segment is
 * split by `words` in `shell-lexer.mjs`, as before #1321.
 *
 * `repo` is the `--repo` / `-R` value (the last one), for the post-hook's
 * board moves (#1527): a literal or a quote that expands nothing, `null` when
 * the flag is there but its value is not readable, `undefined` without it.
 */
export function parseMerge({ raw, flat, trusted }) {
  const tokens = segmentTokens({ raw, flat, trusted });
  const at = tokens.findIndex((t, k) => t.shape === "merge" && tokens[k - 1]?.shape === "pr");
  const flags = new Set();
  // A boolean flag, bare or with the value pflag reads after its `=` (#1820):
  // set in its typed spelling, or cleared in both spellings when false, since
  // the last one gh reads wins (`--squash -s=false` is no squash). False when
  // the value is not one strconv.ParseBool takes, which gh refuses, or not a
  // plain literal, which may be either.
  const setBool = (name, t, from) => {
    if (t !== undefined) {
      const value = t.shape.slice(from);
      if (t.word.slice(from) !== value) return false;
      if (/^(?:0|f|F|FALSE|false|False)$/.test(value)) {
        flags.delete(name);
        flags.delete(FLAG_SPELLINGS.get(name));
        return true;
      }
      if (!/^(?:1|t|T|TRUE|true|True)$/.test(value)) return false;
    }
    flags.add(name);
    return true;
  };
  let ref;
  let pin;
  let repo;
  let positional = false;
  let readable = at >= 0;
  for (let k = at + 1; readable && k < tokens.length; k++) {
    const t = tokens[k];
    if (t.word.startsWith("#")) break;
    if (/^\d*[<>]/.test(t.shape)) {
      // A redirection; a bare operator, `>|` included (#1821), takes the next word as its target.
      if (/^\d*(?:[<>]{1,3}-?|[<>]&|>\|)$/.test(t.shape)) k++;
      continue;
    }
    if (!t.shape.startsWith("-")) {
      if (!positional) {
        positional = true;
        if (literal(t)) ref = t.word;
        else readable = false;
      }
      continue;
    }
    if (/^-[^-]./.test(t.shape)) {
      // gh's short flags as pflag reads them (#1393): combined (`-ds`,
      // `-dR owner/repo`), with the value of the first one that takes one
      // attached (`-Rowner/repo`, `-R=owner/repo`) or in the next word.
      for (let j = 1; j < t.shape.length; j++) {
        const name = `-${t.shape[j]}`;
        if (!MERGE_VALUE_FLAGS.has(name)) {
          // pflag takes `-s=false` as the last short flag's value (#1820).
          if (t.shape[j + 1] === "=") {
            if (!setBool(name, t, j + 2)) readable = false;
            break;
          }
          setBool(name);
          continue;
        }
        const rest = t.shape.length - (j + 1);
        const from = rest > 1 && t.shape[j + 1] === "=" ? j + 2 : j + 1;
        const value = rest > 0 ? { word: t.word.slice(from), shape: t.shape.slice(from) } : tokens[++k];
        if (name === "-R") repo = plainValue(value);
        break;
      }
      continue;
    }
    const eq = t.shape.indexOf("=");
    const name = eq > 0 ? t.shape.slice(0, eq) : t.shape;
    if (!MERGE_VALUE_FLAGS.has(name)) {
      if (!(eq > 0 ? setBool(name, t, eq + 1) : setBool(name))) readable = false;
    } else {
      const value = eq > 0 ? { word: t.word.slice(eq + 1), shape: t.shape.slice(eq + 1) } : tokens[++k];
      if (name === "--match-head-commit") pin = literal(value) ? value.word : undefined;
      else if (name === "--repo" || name === "-R") repo = plainValue(value);
    }
  }
  return { ref, flags, pin, repo, readable };
}

const names = (paths, mark = () => "") =>
  paths
    .slice(0, 5)
    .map((p) => p + mark(p))
    .join(", ") + (paths.length > 5 ? `, and ${paths.length - 5} more` : "");

/**
 * The verdict for a head whose review objects do not show that CodeRabbit read
 * it. `null` when it has an approval and the summary comment says that head was
 * reviewed (#2213, {@link provenReviews}); where comments cannot be read whole
 * (`merge-pr.mjs`), the `Merge gate` check on the head answers for it, since
 * `master`'s copy of the gate read them. An approval by command does not count
 * as a review, neither at the head nor as the reviewed commit the rest starts
 * from; at the head it is enough for a small fix ({@link needsReviewAgain}).
 *
 * Otherwise `null` when CodeRabbit's summary comment says the head was reviewed clean
 * (#1386) or the head is a pure rebase of the commit CodeRabbit last saw
 * (#1307), an ask when the rebase conflicted and only a human can judge the
 * resolution, and a deny otherwise. Called only once every cheap check has
 * passed. A clean incremental review files no review object at the new head,
 * and CodeRabbit does not review a rebase at all, so without this every such
 * PR stalled behind an `@coderabbitai review` or an `--admin`. Every read runs
 * in `dir`, where the merge runs once a chained `cd` has moved it — the
 * directory the PR was read in, never the session cwd (#1820).
 *
 * Refused before anything is read: a branch merge (`kind`), whose commits land
 * one by one. A merge not pinned to this exact head never gets here: every
 * merge carries the pin (#1820, {@link mergeGateVerdict}), which matters most
 * on this path, whose verdict is about one sha read from state that keeps
 * moving. Then a base retargeted or force-pushed since the newest review object's
 * `submittedAt`, on every path, the summary's included: either makes commits
 * that were base-side at review time look like part of the reviewed change.
 *
 * Then the summary (`readSummary` in `coderabbit-summary.mjs`). Its recent
 * review of `from..S` counts only once `from` is traced back to the newest
 * review object's commit R ({@link traceSummary}). When S is the head, the
 * head is reviewed. When S is older and the comment was written after the
 * newest review object, S is what CodeRabbit last saw and the replay starts
 * from it; otherwise R is the start, as before.
 *
 * The replay (`replayRebase` in `merge-gate-reads.mjs`): the reviewed change re-applied
 * onto the head's base must give the head's exact tree. Every file the
 * replay reports as conflicted gets a line check, and a line match still only
 * earns the ask — it cannot see where a line sits. A follow-up push is refused
 * from inside it. Every uncertain path refuses. Specs:
 * `docs/superpowers/specs/2026-10-03-issue-1307-merge-gate-pure-rebase.md` and
 * `docs/superpowers/specs/2026-10-10-issue-1386-changelog-fragments-merge-gate.md`.
 */
function unreviewedHeadVerdict(pr, bot, ctx, kind, dir) {
  const head = pr.headRefOid;
  // Asked of the repository the PR's URL proved, never whatever the cwd's
  // checkout or an inherited GH_REPO resolves `{owner}/{repo}` to: another
  // repository's PR of the same number has its own timeline (#1393 review).
  const repo = repoOfUrl(pr.url);
  const bare = bot.some(saysNothing);
  if (bare && ctx.headReviewed?.(repo, pr, dir)) {
    // The check does not judge again when the base moves, so its word is good only until then.
    if (ctx.baseChangedSince?.(pr.number, newestReview(bot).submittedAt, dir, repo) === false) return null;
    return `Not merging PR #${pr.number}: the \`${MERGE_GATE_CHECK}\` check took its head as reviewed, but its base branch was retargeted or force-pushed after the newest review, or gh could not read whether it was — ask \`@coderabbitai review\` if it was.`;
  }
  // Read once, and for a branch merge only where an approval has to be proven.
  const comments = bare || !kind ? ctx.prComments?.(pr.number, dir, repo) : undefined;
  const proven = provenReviews(bot, comments);
  if (proven.reviews.some((r) => r.commit?.oid === head)) return null;
  const approvedUnread = bot.some((r) => r.commit?.oid === head);
  const byCommand = approvedUnread
    ? `, and the approval there does not show that CodeRabbit read it (${proven.reason ?? "its summary comment does not name that commit as reviewed"}), as \`@coderabbitai approve\` files one unread`
    : "";
  // Another review would only approve the same way where the proof itself could not be read.
  const reviewAgain =
    approvedUnread && proven.reason
      ? `see what the \`${MERGE_GATE_CHECK}\` check on the head says once it has run, and only where that finds no review ask \`@coderabbitai review\`; where the comment stays unprovable, a new pull request from the same branch gets a fresh one`
      : "ask `@coderabbitai review`";
  if (!proven.reviews.length)
    return `Not merging PR #${pr.number}: no CodeRabbit review at head ${head.slice(0, 9)}${byCommand} — ${reviewAgain}.`;
  const newest = newestReview(proven.reviews);
  const lastObject = newest.commit?.oid ?? "";
  const notAtHead = `Not merging PR #${pr.number}: no CodeRabbit review at head ${head.slice(0, 9)}${byCommand}`;
  if (kind)
    return `${notAtHead} — the newest one is at a previous head ${lastObject.slice(0, 9) || "(no commit)"}, and a branch merge lands its commits one by one, so its tip needs a review of its own — ask \`@coderabbitai full review\`.`;
  const summary = readSummary(comments, head);
  const moved = ctx.baseChangedSince?.(pr.number, newest.submittedAt, dir, repo);
  if (moved !== false) {
    const atNewest = `${notAtHead} — the newest one is at a previous head ${lastObject.slice(0, 9) || "(no commit)"}`;
    return moved
      ? `${atNewest}, and the PR's base branch was retargeted or force-pushed after that review — ${reviewAgain}.`
      : `${atNewest}, and gh could not read whether the base branch moved since that review.`;
  }
  const replay = (reviewed, target) => ctx.replayRebase?.({ reviewed, head: target, base: pr.baseRefOid, dir });
  // The summary names an older commit: it is the replay's start only when the
  // comment was written after the newest review object, so it is the newer word.
  const editedAt = Date.parse(summary.editedAt ?? "");
  const objectAt = Date.parse(newest.submittedAt ?? "");
  const newer = Number.isFinite(editedAt) && Number.isFinite(objectAt) && editedAt > objectAt;
  const traced = summary.ok && (summary.atHead || newer) ? traceSummary(summary, lastObject, replay) : undefined;
  if (traced?.ok && summary.atHead) return null;
  const fromSummary = !!traced?.ok;
  const reviewed = fromSummary ? summary.reviewed : lastObject;
  let why;
  if (!summary.ok) why = `; its summary comment does not count, because ${summary.reason}`;
  else if (traced && !traced.ok) why = `; its summary comment does not count, because ${traced.reason}`;
  else if (fromSummary) why = " (read from its summary comment)";
  else if (Number.isFinite(editedAt) && Number.isFinite(objectAt) && editedAt < objectAt)
    why = `; its summary comment's recent review ends at ${summary.reviewed.slice(0, 9)} and was written before that review`;
  else
    why = `; its summary comment's recent review ends at ${summary.reviewed.slice(0, 9)}, but the gate could not establish that the summary is newer than that review (${
      !summary.editedAt
        ? "the comment carries no edit time"
        : !Number.isFinite(editedAt)
          ? "the comment's edit time is unreadable"
          : !newest.submittedAt
            ? "the review carries no time"
            : !Number.isFinite(objectAt)
              ? "the review's time is unreadable"
              : "both carry the same time"
    })`;
  const stale = `${notAtHead} — the newest one is at a previous head ${reviewed.slice(0, 9) || "(no commit)"}${why}`;
  const v = replay(reviewed, head);
  if (!v?.ok) return `${stale}, and ${v?.reason ?? "the rebase check could not run"}.`;
  // An approval by command is enough for a small fix (#2213). A pure rebase needs none, and one that conflicted a human judges.
  const fixed = v.followUp || (v.differing.length && !v.conflicted.length);
  const again = approvedUnread && fixed ? needsReviewAgain(pr, reviewed, ctx, dir) : undefined;
  if (again === null) return null;
  if (again) return `${stale}, and that approval is not enough: ${again} — else ${reviewAgain}.`;
  if (v.followUp)
    return `${stale}, and the head adds ${v.followUp} commit(s) after it, which is a follow-up push, not a rebase — wait for CodeRabbit's review of them.`;
  const conflicted = new Set(v.conflicted);
  const refused = [...new Set([...v.differing.filter((p) => !conflicted.has(p)), ...v.lineMismatch])].sort();
  if (refused.length)
    return `${stale}, and the head is not a pure rebase of it (changed: ${names(refused, (p) => (conflicted.has(p) ? " (conflicted)" : ""))}) — ${reviewAgain}.`;
  if (conflicted.size)
    return {
      ask: `PR #${pr.number}'s head ${head.slice(0, 9)} is a rebase of the CodeRabbit-reviewed ${reviewed.slice(0, 9)}, but the rebase conflicted in ${names([...conflicted])}. Their added and removed lines match the reviewed change; a line match cannot see where a line sits, so the maintainer confirms the resolution.`,
    };
  return null;
}

/**
 * Why the fix after the reviewed commit needs a CodeRabbit review of its own,
 * or `null` where an approval by command is enough (#2213): the PR changes no
 * file on the always-reviewed list, the fix is small, the CodeRabbit CLI found
 * nothing at this head, the fix judge called it simple, and it read each reply
 * with which CodeRabbit has the last word in a thread (#2237). A read that fails is
 * a no. That the review's findings were fixed or declined through the judge is
 * the author's duty.
 */
function needsReviewAgain(pr, reviewed, ctx, dir) {
  const head = pr.headRefOid;
  const changed = ctx.prChangedFiles?.({ head, base: pr.baseRefOid, dir });
  if (!changed?.ok) return `the files the PR changes could not be read (${changed?.reason ?? "the read did not run"})`;
  const listed = changed.files.filter(isAlwaysReviewPath);
  if (listed.length) return `the PR changes ${names(listed)}, which CodeRabbit reviews again after every fix`;
  const fix = ctx.fixSize?.({ reviewed, head, base: pr.baseRefOid, dir });
  if (!fix?.ok) return `the size of the fix could not be read (${fix?.reason ?? "the read did not run"})`;
  if (fix.conflicted.length) return `the reviewed change conflicts with the base in ${names(fix.conflicted)}`;
  if (fix.binary.length) return `the fix changes a binary file (${names(fix.binary)})`;
  if (fix.lines > SMALL_FIX_LINES) return `the fix is ${fix.lines} lines, more than ${SMALL_FIX_LINES}`;
  const [local, judged] = [LOCAL_REVIEW, FIX_JUDGE].map((context) =>
    ctx.fixEvidence?.(repoOfUrl(pr.url), pr.number, head, context, dir),
  );
  /** Why `said`, the newest `context` comment, does not speak for the fix, or `null`. */
  const lacks = (context, said, how) => {
    if (said === undefined) return `the PR's \`${context}\` comment could not be read`;
    if (said === null)
      return `the PR has no unedited \`${context}\` comment for the head: ${how}, then ask \`@coderabbitai approve\` again`;
    const wanted = WANTED[context];
    return said === wanted || said.startsWith(`${wanted}:`)
      ? null
      : `the \`${context}\` comment for the head says "${said}"`;
  };
  const lacking =
    lacks(
      LOCAL_REVIEW,
      local,
      `run \`node scripts/fix-evidence.mjs ${pr.number}\`, \`master\`'s copy where the branch has one from before #2220`,
    ) ?? lacks(FIX_JUDGE, judged, "let the fix judge of the `review-process` skill read the fix");
  if (lacking) return lacking;
  const open = ctx.openReplies?.(repoOfUrl(pr.url), pr.number, dir);
  if (!open) return "CodeRabbit's replies in the review threads could not be read";
  const read = repliesRead(judged);
  const unread = open.filter(({ id }) => !read.includes(id));
  return unread.length
    ? `CodeRabbit has the last word in ${unread.length} review thread(s): ${unread.map(({ url }) => url).join(", ")} — fix what is still open, answer it, or let the fix judge read it and record its answer with the reply's number (by \`master\`'s \`fix-evidence.mjs\` where the branch has one from before #2237), then ask \`@coderabbitai approve\` again`
    : null;
}

/**
 * Whether gh's `author` of a PR is Dependabot: `gh pr view --json author`
 * reports a GitHub App as `is_bot: true` with the login `app/<slug>`, and a
 * user login cannot hold a `/`.
 */
const isDependabot = (author) => author?.is_bot === true && author?.login === "app/dependabot";

/** Dependabot's commit author line, as GitHub writes it on every commit it makes. */
export const DEPENDABOT_COMMIT_AUTHOR = "dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>";

/** The committer line GitHub writes on Dependabot's commits; a local amend or rebase replaces it. */
export const GITHUB_COMMITTER = "GitHub <noreply@github.com>";

/**
 * Whether an `--admin` merge is one the bypass is for (#1648): `{ ok: true }`,
 * or `{ ok: false, why, offList }` with the reason, and whether files off the
 * list are part of it. It is when Dependabot opened the PR and made every
 * commit on it — Dependabot's author line and GitHub's committer line, so an
 * edit amended or rebased into Dependabot's own commit, which keeps the
 * author, is caught too — or when every file the PR changes is Claude-facing
 * prose (`NO_REVIEW_PATHS`) and no skill's or agent's frontmatter, which is
 * configuration, changed between the merge-base and the head (an added or
 * deleted skill or agent file counts as changed). All of it is read with git
 * at the head (`prChangedFiles` in `merge-gate-reads.mjs`), never from the `no-coderabbit`
 * label, which only decides whether CodeRabbit spends a review. A Dependabot
 * PR carrying anyone else's commit is judged on its files like any PR. A read
 * that fails is a no, never a pass, and a branch merge (`kind`) is never one:
 * the bypass keeps `--squash`.
 */
function adminQualifies(pr, ctx, kind, dir) {
  if (kind) return { ok: false, why: `a branch merge (${kind}) never is` };
  const read = ctx.prChangedFiles?.({ head: pr.headRefOid, base: pr.baseRefOid, dir });
  if (!read?.ok)
    return {
      ok: false,
      why: `the gate could not read the files it changes: ${read?.reason ?? "the read did not run"}`,
    };
  const byDependabot = isDependabot(pr.author);
  const commits = Array.isArray(read.commits) ? read.commits : [];
  if (
    byDependabot &&
    commits.length &&
    commits.every((c) => c?.author === DEPENDABOT_COMMIT_AUTHOR && c?.committer === GITHUB_COMMITTER)
  )
    return { ok: true };
  const off = read.files.filter((f) => !isNoReviewPath(f));
  // A missing pair reads as a change: `frontmatterChanged` takes an absent side as one.
  const config = read.files.filter(
    (f) =>
      isNoReviewPath(f) && hasConfigFrontmatter(f) && frontmatterChanged(read.blobs?.[f]?.base, read.blobs?.[f]?.head),
  );
  if (off.length === 0 && config.length === 0) return { ok: true };
  const why = [];
  if (off.length) why.push(`it changes ${names(off)}, off the prose list`);
  if (config.length)
    why.push(
      `the frontmatter of ${names(config)} changed, or the file is new or deleted, and a skill's or agent's frontmatter is configuration`,
    );
  const foreign = byDependabot ? " (Dependabot opened it, but not every commit on it is Dependabot's own)" : "";
  return { ok: false, why: why.join("; ") + foreign, offList: true };
}

/**
 * The verdict for a merge under `--admin` (#1648), called once every check
 * the gate makes of any `--admin` merge has passed: `null`, an ask, or a deny.
 * `--admin` skips the review checks, so it would merge a head CodeRabbit never
 * reviewed (an approval survives a push here); every such merge is therefore
 * judged for whether it qualifies (`adminQualifies`), whatever GitHub's
 * `mergeStateStatus` says — an unapproved PR reads `UNKNOWN` while GitHub
 * computes it.
 *
 * - **Changes requested:** refused first, qualifying or not and whatever the
 *   merge state, since no prompt stands in for answering a review.
 * - **Not qualifying:** refused while it is BLOCKED (an unapproved PR off the
 *   list has no business merging), otherwise an ask, so it runs only on
 *   Niklas's word. Either way what disqualified it is named.
 * - **Qualifying:** every status check the base branch's rules require must
 *   be reported green at the head (`requiredStatusChecks` in
 *   `merge-gate-reads.mjs`), since BLOCKED, which the bypass sets aside for
 *   the missing approval, also stands for a required check that never
 *   reported. A rule set the gate cannot read refuses; one that requires no
 *   check (a `release/*` base today) passes, unless the PR is BLOCKED, where
 *   an empty set contradicts the block. A rule that names its check's source,
 *   a GitHub App, is met only by a check run from that app
 *   ({@link requiredCheckGreen}, #1820), read with the app that made it
 *   (`ctx.checkRuns`), since the rollup names none.
 *
 * The files are read at the head the merge is pinned to, which every merge
 * must be before this runs ({@link mergeGateVerdict}, #1820), so a push
 * between the read and the merge cannot slip a file in.
 *
 * Every read runs in `dir`, where the merge runs once a chained `cd` has
 * moved it, as the PR read does (#1820).
 *
 * Spec: `docs/superpowers/specs/2026-11-07-issue-1648-no-coderabbit-admin-merge.md`.
 */
function adminVerdict(pr, ctx, kind, dir) {
  const head = pr.headRefOid;
  const at = `PR #${pr.number} at ${head.slice(0, 9)}`;
  if (pr.reviewDecision === "CHANGES_REQUESTED")
    return `Not merging ${at}: a review asked for changes (CHANGES_REQUESTED), which \`--admin\` never passes.`;
  const list = `${NO_REVIEW_PATHS.join(", ")}; .claude/skills/review-process/SKILL.md, "PRs that skip CodeRabbit"`;
  const q = adminQualifies(pr, ctx, kind, dir);
  if (!q.ok) {
    if (pr.mergeStateStatus === "BLOCKED")
      return `Not merging ${at}: it is BLOCKED for want of an approval (REVIEW_REQUIRED), and \`--admin\` passes that only for a PR whose every file is Claude-facing prose (${list}) or one Dependabot wrote whole — ${q.why}${
        q.offList
          ? ", so it needs CodeRabbit's review and an approval: take any `no-coderabbit` label off and ask `@coderabbitai review`"
          : ""
      }.`;
    return {
      ask: `${at} merges under \`--admin\`, which skips CodeRabbit's review at the head, and it is not a PR the bypass is for (${list}) — ${q.why}. An \`--admin\` merge off the prose list runs only on Niklas's word: the maintainer confirms.`,
    };
  }
  const base = pr.baseRefName ?? "the base branch";
  const repo = repoOfUrl(pr.url);
  const required = ctx.requiredChecks?.(repo, pr.baseRefName, dir);
  if (!required?.ok || !Array.isArray(required.checks))
    return `Not merging ${at}: the gate could not read the status checks ${base} requires (${required?.reason ?? "the read did not run"}), and \`--admin\` must not skip one.`;
  // The gate's own check is a commit status, which names no app, and says only what was judged above.
  const checks = required.checks.filter((c) => !OWN_CHECKS.has(c.context));
  if (required.checks.length === 0 && pr.mergeStateStatus === "BLOCKED")
    return `Not merging ${at}: it is BLOCKED, yet the rules of ${base} require no status check, so the gate cannot tell what blocks it beyond the missing approval.`;
  // The head's check runs, which name their app, read only when some rule names one.
  const sourced = checks.filter((c) => c.integration_id != null);
  let runs = [];
  if (sourced.length) {
    const read = ctx.checkRuns?.(repo, head, dir);
    if (!read?.ok || !Array.isArray(read.runs))
      return `Not merging ${at}: ${base} requires ${names(sourced.map(requiredCheckLabel))}, and the gate could not read the head's check runs (${read?.reason ?? "the read did not run"}), so it cannot tell which app reported them; \`--admin\` must not skip a required check.`;
    runs = read.runs;
  }
  const missing = checks.filter((c) => !requiredCheckGreen(c, pr.statusCheckRollup ?? [], runs));
  if (missing.length)
    return `Not merging ${at}: ${base} requires ${names(missing.map(requiredCheckLabel))}, not reported green at the head, and \`--admin\` must not skip a required check.`;
  return null;
}

/** A required check as a refusal names it: its name, and the app its rule takes it from. */
const requiredCheckLabel = (c) =>
  c.integration_id == null ? c.context : `${c.context} (from app ${c.integration_id})`;

/**
 * Whether one required check (`{ context, integration_id }`, from
 * `requiredStatusChecks`) is reported green at the head. A rule that takes it
 * from any source is met by a green `rollup` entry of that name, a check run
 * or a commit status alike. A rule that names its source (#1820) is met only
 * by the head's check `runs` (`headCheckRuns` in `merge-gate-reads.mjs`) of
 * that name from that app, each completed and green as {@link classifyCheck}
 * reads a check run: a commit status never shows its source, and a same-named
 * run from another app is one GitHub would not count. Every run of the pair
 * must be green, not just one, so a second workflow's red job of the same
 * name refuses rather than hiding behind a green one.
 */
function requiredCheckGreen(check, rollup, runs) {
  if (check.integration_id == null)
    return rollup.some((x) => checkName(x) === check.context && classifyCheck(x) === "ok");
  const mine = runs.filter((r) => r?.name === check.context && r.appId === check.integration_id);
  const asCheckRun = (r) => ({
    __typename: "CheckRun",
    status: String(r.status ?? "").toUpperCase(),
    conclusion: String(r.conclusion ?? "").toUpperCase(),
  });
  return mine.length > 0 && mine.every((r) => classifyCheck(asCheckRun(r)) === "ok");
}

/**
 * Whether an accepted summary's recent review of `from..S` reaches back to
 * `anchor`, the newest review object's commit: `{ ok: true }`, or `{ ok:
 * false, reason }`. A recent review covers only the commits after `from`, so
 * `from` must itself have been reviewed: it is `anchor`, or an earlier
 * version of the comment reviewed up to it, walked back the same way
 * (`rangeChain`), or — for any start that walk visited — it is a clean pure
 * rebase of `anchor` by the #1307 replay. Only a clean replay counts: one that
 * conflicted, which earns an ask on the replay path, is a refusal here, since
 * the rest of the chain would then stand on a resolution nobody confirmed.
 */
function traceSummary(summary, anchor, replay) {
  const chain = rangeChain(summary, anchor);
  if (chain.reached) return { ok: true };
  // Oldest first: the start nearest the review object is the likeliest rebase of it.
  for (const start of [...chain.starts].reverse()) {
    const v = FULL_SHA.test(anchor) ? replay(anchor, start) : undefined;
    if (v?.ok && !v.followUp && !v.differing?.length && !v.conflicted?.length && !v.lineMismatch?.length)
      return { ok: true };
  }
  const back =
    chain.starts.length > 1
      ? ` (traced back through ${chain.starts.length - 1} earlier review(s) to ${chain.starts.at(-1).slice(0, 9)})`
      : "";
  return {
    ok: false,
    reason: `its recent review of ${summary.reviewed.slice(0, 9)} starts at ${summary.from.slice(0, 9)}${back}, which the gate cannot trace back to the reviewed ${anchor.slice(0, 9) || "(no commit)"}: it is not that commit, no earlier version of the comment reviewed up to it, and it is not a clean rebase of it`,
  };
}

/**
 * The verdict of the rule `gh pr merge: approval and checks are verified at
 * the current head` in `rules-bash.mjs` on the command `c`: a deny string,
 * `{ ask }`, or `null`. Every git and gh read goes through `ctx`.
 */
export function mergeGateVerdict(c, ctx) {
  // `--repo` / `-R` is a flag of `gh pr` itself, so cobra also takes it
  // ahead of `merge`, and even ahead of `pr`, where the shape below never
  // matches (#1393).
  if (has(c, FLAG_BEFORE_MERGE) || has(c, FLAG_BEFORE_PR))
    return "Write a merge as `gh pr merge <pr> …`, with every flag after `merge`: a flag between `gh` and `merge` hides the merge from this gate (#1393).";
  if (!has(c, MERGE_AT)) return null;
  // One merge per command, judged on its own words: the rule used to read
  // the first merge of a chain and honour `--admin` anywhere in the string.
  const segments = mergeSegments(c);
  if (segments.length !== 1 || mergeMentions(c) !== 1) {
    if (segments.length > 1 || mergeMentions(c) > 1)
      return "One `gh pr merge` per command: each merge is checked on its own, so run them one at a time.";
    // No segment starts with the merge: it is the first word of a string a
    // shell runs, or the program a wrapper runs (#1634), named as such.
    const carried = [...matchesAt(c, MERGE_AT)].find((m) => m.how !== "command" || m.shell);
    if (carried) return carriedMerge(carried);
    return "Could not isolate the `gh pr merge` in this command; run it on its own.";
  }
  const merge = parseMerge(segments[0]);
  if (!merge.readable)
    return "Could not read this `gh pr merge`'s own arguments (a quoted or substituted PR, or a merge inside a substitution or heredoc); run it on its own with the PR number or URL as a plain word.";
  const ref = merge.ref;
  // The gate judges a PR of HOME_REPO only, and the PR it reads must be the
  // one gh will merge (#1393): reading this repository's PR of the same
  // number is how a merge in another repository passed on checks nobody ran
  // there. The gate reads before the command runs, so nothing may come ahead
  // of the merge that could change what gh resolves it to — an export, a
  // branch switch, a `pushd` — but a plain `cd <dir>`, which it follows, and
  // nothing may run beside it (a pipe, a background `&`).
  const ahead = cdsAhead(c, GH_PR_MERGE, ctx.cwd, ctx.shell);
  const masked = trustedMask(c);
  // Where the program word starts, not where its rewritten name does (#1606).
  const at = programStart(c, GH_PR_MERGE.exec(masked)?.index ?? c.length);
  if (!ahead || CONCURRENT.test(masked))
    return "Run `gh pr merge` as its own command, with nothing ahead of it but a plain `cd <dir> &&` and no pipe or background `&` in the command: anything else could change which repository or PR gh merges after this gate has read it (#1393).";
  // Read in the rewritten text, where a wrapper spelled with a path is its
  // plain name and a quoted assignment one word.
  if (!plainMergePrefix(masked.slice(ahead.start, at)))
    return "This `gh pr merge` carries a prefix the gate cannot read whole — a wrapper's option, or a GH_* or GIT_* variable other than GH_REPO — which can move what gh merges; name the repository with `-R` on the merge, or leave it out (#1393).";
  // The repository in gh's order — a PR URL, then `--repo` / `-R`, then a
  // `GH_REPO` — refused before gh is asked when it is not HOME_REPO or
  // cannot be read.
  // Before the argument rewrite, so a quoted mention is no assignment ({@link envMask}).
  const named = mergeRepo(merge, assignedGhRepo(c.slice(0, at), envMask(c).slice(0, at)));
  if (named === null)
    return `Could not read the repository this \`gh pr merge\` names (a \`--repo\` / \`-R\` or \`GH_REPO\` that is not a plain value); the merge gate judges ${HOME_REPO} PRs only, so name it as a plain word or leave it out.`;
  if (named && !isHomeRepo(named))
    return `This \`gh pr merge\` targets ${named}, not ${HOME_REPO}. The merge gate can judge only ${HOME_REPO} PRs, and agents here merge nothing else (#1393).`;
  // Read where the merge runs (the chained `cd`s move it) with the repository
  // it names, so a branch's PR is the branch the merge sees.
  const read = ctx.prView(ref, ahead.dir, named && !repoOfUrl(ref) ? named : undefined);
  // GitHub gives no decision where the base branch's rules ask for no approval (#2011).
  const pr = read && { ...read, reviewDecision: read.reviewDecision || reviewDecision(read.reviews) };
  if (!pr)
    return `Could not read the PR${ref ? ` "${ref}"` : " for this branch"} with gh; refusing to merge blind. Where GitHub refuses \`gh pr\` itself (a cloud thread), merge with \`node scripts/merge-pr.mjs <pr>\`.`;
  // Whatever gh resolved the repository from — a checkout the chain moved
  // into, an inherited GH_REPO — the URL it returns says which PR it read.
  const prRepo = repoOfUrl(pr.url);
  if (!isHomeRepo(prRepo))
    return `PR ${pr.url ?? `#${pr.number}`} is in ${prRepo ?? "an unknown repository"}, not ${HOME_REPO} (a checkout of another repository, or an inherited GH_REPO). The merge gate can judge only ${HOME_REPO} PRs, and agents here merge nothing else (#1393).`;
  if (pr.state !== "OPEN") return `PR #${pr.number} is ${pr.state}, not OPEN.`;
  const kind = branchMergeKind(pr);
  const never = noPullRequest(kind, pr);
  if (never) return `Not merging PR #${pr.number}: ${never}.`;
  const problems = [];
  const flag = (...f) => f.some((x) => merge.flags.has(x));
  const squash = flag("--squash", "-s");
  const rebase = flag("--rebase", "-r");
  const regular = flag("--merge", "-m");
  // It keeps the source's history (#1820, #2113): a rebase rewrites its
  // commits as surely as a squash flattens them, and a merge naming no method
  // leaves it to gh, which refuses or prompts, so only `--merge` passes.
  if (kind && (squash || rebase))
    problems.push("a branch merge into a release branch is a regular merge (--merge), never a squash or a rebase");
  else if (kind && !regular) problems.push("a branch merge into a release branch is a regular merge: add `--merge`");
  if (!kind && !squash) problems.push("feature/fix PRs are squash-merged (--squash)");
  if (!kind && (regular || rebase)) problems.push("feature/fix PRs are squash-merged, not --merge/--rebase");
  // Both live on, whatever they are merged into.
  if ((pr.headRefName === MAIN_BRANCH || isReleaseBranch(pr.headRefName)) && flag("--delete-branch", "-d"))
    problems.push(`\`--delete-branch\` would delete \`${pr.headRefName}\`, so leave it out`);
  // Every verdict below is about the head gh reported, read before the command
  // runs, so every merge carries that head as its pin (#1820): a push between
  // the read and the merge then makes gh refuse rather than merge a head no
  // check saw. Only the full sha, the last one given, as gh's flag parser takes
  // it: GitHub refuses a prefix, so a prefix pins nothing it could merge.
  if (!FULL_SHA.test(merge.pin ?? "") || merge.pin !== pr.headRefOid)
    problems.push(
      `it is not pinned to the head the gate judged, so pin it: add \`--match-head-commit ${pr.headRefOid}\``,
    );
  const admin = flag("--admin");
  // #1648: `--admin` skips the review checks; whether the PR is one the
  // bypass is for is judged last (`adminVerdict`), since it costs git and
  // gh work. The one block it may then pass is the missing approval itself,
  // which only GitHub's own decision says is what blocks it.
  const unapproved = admin && !kind && pr.mergeStateStatus === "BLOCKED" && read.reviewDecision === "REVIEW_REQUIRED";
  const bot = coderabbitReviews(pr.reviews);
  // Set when the head has no review object of its own but an older one exists:
  // the summary (#1386) and pure-rebase (#1307) checks, run last because they
  // are the ones that cost a gh read and git work.
  let rebaseCheck = false;
  if (kind === SYNC) {
    // Reviewed on its way to `master`; a review here that asks for changes is still answered.
    if (!admin && pr.reviewDecision === "CHANGES_REQUESTED") problems.push("a review asked for changes");
  } else if (!admin) {
    const review = reviewProblems(pr, bot);
    problems.push(...review.problems);
    rebaseCheck = review.rebaseCheck;
  }
  const rollup = (pr.statusCheckRollup ?? []).filter((x) => !OWN_CHECKS.has(checkName(x)));
  const pending = rollup.filter((x) => classifyCheck(x) === "pending").map(checkName);
  const bad = rollup.filter((x) => classifyCheck(x) !== "pending" && classifyCheck(x) !== "ok").map(checkName);
  if (rollup.length === 0) problems.push("no checks reported at all");
  if (pending.length) problems.push(`checks still pending: ${pending.join(", ")}`);
  if (bad.length) problems.push(`checks not green: ${bad.join(", ")}`);
  if (pr.mergeStateStatus === "DIRTY" || (pr.mergeStateStatus === "BLOCKED" && !unapproved))
    problems.push(
      `mergeStateStatus is ${pr.mergeStateStatus}${
        admin && pr.mergeStateStatus === "BLOCKED" && pr.reviewDecision === "CHANGES_REQUESTED"
          ? " (CHANGES_REQUESTED: a review asked for changes, which `--admin` never passes)"
          : ""
      }`,
    );
  if (kind === SYNC && pr.mergeStateStatus === "DIRTY")
    problems.push(
      `a sync with conflicts is resolved on the branch \`${syncBranchFor(pr.baseRefName)}\`, in a pull request of its own (the \`release\` skill)`,
    );
  if (problems.length === 0) {
    // After every check that costs nothing, since it costs a read, and under
    // `--admin` too: that skips a review, never the tests.
    const untested = kind === SYNC && untestedSync(pr, ctx, ahead.dir);
    if (untested) return `Not merging PR #${pr.number} at ${pr.headRefOid.slice(0, 9)}: ${untested}.`;
    if (admin) return adminVerdict(pr, ctx, kind, ahead.dir);
    return rebaseCheck ? unreviewedHeadVerdict(pr, bot, ctx, kind, ahead.dir) : null;
  }
  if (unapproved)
    problems.push(
      "mergeStateStatus is BLOCKED (REVIEW_REQUIRED; whether `--admin` may merge it unapproved — only Claude-facing prose or a PR Dependabot wrote whole — is read once the rest is green)",
    );
  if (rebaseCheck)
    problems.push(
      "the head has no CodeRabbit review of its own (the summary and pure-rebase checks run once the rest is green)",
    );
  return `Not merging PR #${pr.number} at ${pr.headRefOid.slice(0, 9)}: ${problems.join("; ")}.`;
}

/**
 * Classifies one `statusCheckRollup` entry. The array MIXES two node types:
 * GitHub Actions jobs are `CheckRun` (status/conclusion) while CodeRabbit is a
 * `StatusContext` (state) whose absent fields are omitted, not null — so the
 * test is on `__typename`, and an unknown type fails closed.
 */
export function classifyCheck(c) {
  switch (c.__typename) {
    case "CheckRun":
      return c.status !== "COMPLETED"
        ? "pending"
        : ["SUCCESS", "NEUTRAL", "SKIPPED"].includes(c.conclusion)
          ? "ok"
          : "bad";
    case "StatusContext":
      return ["PENDING", "EXPECTED"].includes(c.state) ? "pending" : c.state === "SUCCESS" ? "ok" : "bad";
    default:
      return "unknown";
  }
}

const checkName = (c) => c.name ?? c.context ?? c.__typename ?? "?";
