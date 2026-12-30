# Small, simple fixes merge without a second PR review

> **Issue:** [#2213](https://github.com/iracedeck/iracedeck/issues/2213) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-29, after the judge's trial

Where this section and the text below differ, this one holds.

1. **The fix judge stays, for every fix and with all three questions.** Fresh judges read the 44 past fixes blind and called 21 simple, just under the half this spec asked for, so the question went back to Niklas, who kept the judge. The next review had found something in 6 of the 44. The judges had sent back 4 of those, among them all three with a mistake in the code. The two they called simple had wrong text. With the judge at most 21 of the 82 later reviews are skipped, not 44: 1.69 reviews per PR, or about 41 PRs a week at 10 reviews a day.
2. **The CodeRabbit CLI runs with `--fresh`.** Without it the CLI reviews only what changed since its last run on that machine, so a finding nobody fixed is missing from the next run, which then reads as clean.
3. **An approval by command counts nowhere,** so it is not R either. Whether an older approval was a real review is read from the earlier versions of CodeRabbit's summary comment, which each name the commit they covered. A dismissed review with an empty body proves no more than a standing one.
4. **`fix-evidence.mjs <pr>` runs the CLI,** without the word `cli`. `fix-evidence.mjs judge <pr> simple|not-simple "<reason>"` is as below.
5. **A green `Merge gate` check names the PRs it passed and their bases,** and `merge-pr.mjs` takes it only for the PR it merges. A result against the fix that was recorded after the check makes `merge-pr.mjs` wait for a newer one.

## Amended 2026-12-30, after the first real try (#2220)

This section holds over everything else here.

1. **The evidence is two comments on the pull request, not commit statuses.** GitHub access in a cloud thread refuses to write a commit status, so a fix made in one could never use this rule. Each comment's first line names the kind (`CodeRabbit CLI` or `Fix judge`), the full commit and the result.
2. **What counts:** the newest comment of its kind for the head, from someone who may push to the repository, and unedited. A stranger's comment is passed over. An edited one does not count, and hides an older one.
3. **The conditions for skipping a review do not change,** and neither does who could forge the evidence: anyone who can write to the repository, as before.

Rejected: running the script only on Niklas's PC, since cloud threads do nearly all the work.

## Amended 2026-12-30: CodeRabbit's replies (#2237)

This section adds to everything else here.

1. **A small fix doesn't merge while CodeRabbit has the last word in a review thread,** resolved or not. A reply that says "Review thread resolved" doesn't count.
2. **Two things clear it:** an answer from us, or the fix judge reading the reply. The judge's record names each reply it read.
3. **The judge doesn't call a fix simple** when a reply shows that part of a finding is still open and nobody has declined it. That part is fixed first.
4. **A reply that comes after the judge blocks the merge** until it's answered or read, right up to the merge.

Normal reviews don't change.

Why the judge too: CodeRabbit usually ends a declined finding with "I'm not marking the finding as addressed", and answering that got the same line back on PR 2221, so answers alone could go round in circles.

## Why

All PRs share one CodeRabbit allowance, which falls to one review an hour at 70 reviews in seven days. In the week to 2026-12-29 we used 153 on 80 PRs. Niklas's target is about 10 a day.

On the 89 PRs measured there were 82 reviews after the first one, and 59 of them found nothing. All seven Major findings among the rest were in two PRs that changed the guards (2005 and 2025).

The same measurement found a hole. `@coderabbitai approve` files an approval at the PR's current head whether or not CodeRabbit has read it, and the gate accepts it as a review of that head. PR 2207 showed it on 2026-12-29: reviewed at `5537e4a75`, approved at `bbbbe9ec3`, and the `Merge gate` check went green.

## Decision

### An approval counts as a review only when CodeRabbit read the head

An `APPROVED` review by CodeRabbit at the head counts as a review of it when either holds:

- its body is not empty;
- the `final_review_risk_coverage` marker in CodeRabbit's summary comment names the head as `coveredCommitId`, and the comment's edit history is CodeRabbit's alone, as `coderabbit-summary.mjs` already checks.

This held for 49 of 50 PRs. The exception, 2191, was itself approved by the command. Any other approval at the head is an **approval by command**, which counts only under the next section. The other ways the gate takes a head as reviewed, a clean summary and a pure rebase, do not change.

### When an approval by command is enough

All of these, judged by the gate:

1. **An earlier commit of the PR has a real CodeRabbit review.** The newest such commit is R below.
2. **The PR changes no file on the always-reviewed list** (below), anywhere in the PR, not only in the fix.
3. **The fix is at most 100 lines,** added plus removed, in all files, tests and docs included. A binary change is not a small fix.
4. **The fix judge called it simple,** at this head.
5. **The CodeRabbit CLI had no findings,** at this head.

Where one fails, the gate names it and says to ask for `@coderabbitai review`. A read that fails is a no.

That the findings themselves were fixed, or declined through the judge, stays the author's duty, as today.

### Measuring the fix

The fix is what the head has beyond the reviewed change. The replay of #1307 (`replayRebase`) already re-applies the reviewed change onto the head's base. The fix is the difference between that tree and the head's. So neither a merge of `master` nor a rebase counts as part of the fix, and commits that cancel out count once. A replay with a conflict means a normal review. Today the replay stops as soon as it sees a follow-up commit, so it learns to finish and hand back the tree.

R only moves with a real review, so several small rounds add up and cannot pass 100 lines one by one.

### The always-reviewed list

One module, `scripts/claude-hooks/always-review-paths.mjs`, built like `no-review-paths.mjs` and held to the list in the `review-process` skill by a test:

- `scripts/claude-hooks/**`, `scripts/merge-pr.mjs`, `scripts/merge-gate-check.mjs`, `scripts/fix-evidence.mjs`
- `.github/workflows/merge-gate.yml`, `.github/workflows/merge-gate-review.yml`
- `packages/settings-window/src/settings-window-guard.ts`, `packages/settings-window/src/settings-window-server.ts`
- `packages/settings/src/settings-store.ts`, `packages/settings/src/global-settings-migrations.ts`
- `packages/persisted-file/src/**`, `packages/shared-file-store/src/**`

A test file (`*.test.*`, `*.test-support.*`) does not put a PR on the list.

### The fix judge

A fresh read-only agent on `opus`, not the author, gets the fix, the findings it answers and three questions:

1. Does it change state, timing or the order of events?
2. Does it change stored data, or something other packages use?
3. Does it do more than fix the findings?

Three times no is "simple". Any yes, or a doubt, is not. It is a different agent from the #1528 judge, which rules on findings that were not fixed.

Complexity is judged because counting it did not work. Limits on lines of code, branches, functions, files and packages were each tried on the measured fixes, and none singled out those where CodeRabbit found something.

### The evidence

A new script, `scripts/fix-evidence.mjs`, writes both results as commit statuses on the head:

- `fix-evidence.mjs cli <pr>` runs the CodeRabbit CLI and posts `CodeRabbit CLI`. It reviews from R to the head, or the whole branch where `master` was merged in or the branch was rebased since R. It counts only a run that completed and read the files it should have, on a clean tree at the PR's head.
- `fix-evidence.mjs judge <pr> simple|not-simple "<reason>"` posts `Fix judge`.

A status says `success` whenever the run finished, and its description holds the result (`0 findings`, `3 findings`, `simple`, `not simple: …`). A red or pending status would block a PR that then gets a normal review. The gate reads the description, and only of the newest status of each name.

Every run is recorded, clean or not, so we can later count how often the local review finds something after a fix.

**The evidence can be forged** by anyone who can write to the repository, as the commit status `Merge gate` can today. It is there to stop a mistake, not an attacker.

### The order

Fix the findings, commit, push, run the CLI and the judge, then comment `@coderabbitai approve`. The approval comes last because it is the event that makes the `Merge gate` check judge the PR again.

### Where GraphQL is refused

In a cloud thread the summary's edit history cannot be read. There `merge-pr.mjs` cannot tell a real approval with an empty body from one by command, so it goes by the `Merge gate` status on the head: `success`, posted by `github-actions[bot]`. `master`'s own copy of the gate wrote that status, with GraphQL.

## Where it lives

- `merge-gate.mjs`: the verdict, shared by the hook, `merge-pr.mjs` and the `Merge gate` check through `reviewVerdict`.
- `merge-gate-reads.mjs`, `merge-gate-rest.mjs`: the fix's size and the two statuses. `merge-gate-check.mjs` and `pre-bash.mjs` hand them in.
- `coderabbit-summary.mjs`: the covered commit on its own, without asking that the review was clean.
- The new `always-review-paths.mjs` and `scripts/fix-evidence.mjs`.
- `review-process`: the rule, and an end to its contradiction. Its CLI section says a fix round is checked locally *instead of* asking for another PR review, while its allowance section says to ask once per fix round.
- `issue-lead` (steps 7, 10 and 11) with `gates.md` and `pull-requests.md`, `cloud-thread` with `guards.md`, `hook-merge-gate.md` and `scripts/CLAUDE.md`.

## What it saves

On the 82 later reviews, rules 1 to 3 let 44 be skipped. That is 1.43 reviews per PR instead of 1.92, or about 49 PRs a week at 10 reviews a day. It is an upper limit: the judge and the CLI will send some fixes back to a normal review. The 100 lines were measured by adding up commits, which can only count more than the measure above.

Six of the 44 had findings, none Major. Three were about wrong text and three needed rare timing or an unusual order of events.

## Alternatives rejected

- **200 lines.** Saves 51 instead of 44, with three more reviews that had findings. Niklas chose 100.
- **A list of other contract paths** (event catalog, action settings, manifests). It saves less, and the judge's second question covers them.
- **Only close the hole.** Safe, but every fix round keeps costing a review.
- **Accept a CLI run whose findings were all declined through the judge.** It would save more, but the gate could then not read the result from the run alone. Worth another look once the recorded runs show how often it matters.
- **A red status for a run with findings.** It would block PRs that go on to a normal review.

## Out of scope

- The first review of a PR. It found something in 38 of the 50 newest PRs, so every PR keeps it.
- PRs that skip CodeRabbit, Dependabot's and syncs of a release branch: unchanged.
- What the rest of a review object at the head must say (#1388, still open).
- How a finding is judged worth fixing (#2212).

## Sim boundary

None: repository tooling only.

## Testing

- **Unit tests** for each of the five conditions, both ways, and for each read that fails. PR 2207's reviews and summary are a fixture: its approval must be refused without the evidence. A real approval with an empty body must still pass.
- **The size,** on real repositories built in the test: a fix alone, a fix with `master` merged in, a rebased branch, a conflict, 100 and 101 lines, a binary file.
- **The past.** The new verdict over the 89 measured PRs: every head with a real review still passes.
- **The judge's trial, before the gate change is written.** Blind, on the 44 fixes, with the findings of each round but not what the later review said. If it calls fewer than half of them simple, the rule saves too little: the work stops at closing the hole and goes back to Niklas.
- **By hand, run by an agent,** on a real PR after the merge: one small fix merges on `approve` with evidence, and on another the check stays pending when a status is missing.
