# Why the gates exist, and how to pass them

Beside the `issue-lead` skill; the `cloud-thread` skill points here too. The order of work and its gates are the table in `.claude/rules/issue-workflow.md`; the number in each heading is the table's step.

## Milestone and assignee wait for implementation (1)

Filing an issue does not assign it or milestone it. Both are signals that work is *starting*, not that an idea has been captured — so they go on when the issue is picked up, alongside the worktree, not when it is written.

Filing early and often is the point: an issue is a place to put a decision so it stops living in a conversation. Milestoning it at that moment makes a promise about a release nobody has planned yet, and assigning it makes a promise about who is doing it. A backlog of unassigned, unmilestoned issues is the correct shape for work that is understood but not scheduled.

The hooks pin both ends of that: `gh issue create` is refused when it carries `--milestone` or `--assignee`, and `git worktree add ../ir-<n>` moves the card to `In progress` — which is the moment to set them. Niklas may milestone an issue earlier, when he plans a release; setting a milestone moves a `Backlog` card to `Planned` (#1574).

Labels are different — the issue templates apply `bug` / `enhancement` automatically, and those stay. Do not add `type:` labels to issues; those are for PRs, where they drive release notes.

## The spec never goes on the implementing branch (2)

Where a spec is required — `issue-workflow.md` lists the exemptions — it reaches `master` on its own, as a commit or a spec pull request, and never on the branch implementing it. `specs-and-plans.md` gives three reasons. A fourth belongs here, because it is about this sequence: step 7 needs the spec readable **before** the PR exists, since it is what tells a reviewer whether the implementation matches the intent.

## Issues are worked in a worktree (3)

Settled by the maintainer: an issue is solved in a sibling worktree, never inside the repo directory, and nobody asks which mode to use (`@.claude/rules/build-and-commit.md`).

## Nothing verifies your work but you (5)

**Assume nothing is watching, confirm, then run everything yourself.** The repo does ship watchers and one may be running against a linked worktree, so check before firing a full build into a tree something else is writing.

The green set is the CI set plus the pre-commit checks: `install`, `build`, `typecheck`, `format`, `lint`, `test`. CI runs format, lint and test as **separate** jobs, so a clean `lint` proves nothing about `format`. Read the build output rather than its exit code — `@.claude/rules/build-and-commit.md` explains why that distinction bites here.

**A green PR check is not a statement about the merged result.** It proves something about your branch merged against the master that existed when the check ran. Under squash-merge the commit that lands is a tree nothing has ever built or tested, and when two PRs are in flight the gap opens silently — both green, the merge textually clean, and nothing red anywhere to notice. Since #1070 all four CI workflows also run on pushes to `master` and `release/*`, so the merged result is checked too — but *after* the merge, not before it. That is what step 12 is for.

## If a user can see it, the website describes it (6)

A feature that ships undocumented is a feature nobody finds. Website documentation is part of the change, in the same PR — not a follow-up issue. Same for the changelog when the change is user-facing.

## Prefer the thorough solution (4)

SOLID over quick wins. A shortcut that leaves tech debt is not a saving; it is a loan against the next person to open the file. Build the thorough option and report what it cost; never offer the maintainer a cheaper, worse option to choose.

## Niklas hears every clip and sees every icon (4)

No clip is generated or regenerated before he approves its text, since generating costs ElevenLabs credit, and no clip or icon design is committed before he approves it on a review page (`review-page` skill). These and the manual test are the approvals he wants; product decisions and releases are the only other things he is asked.

## The code review: the issue lead runs it (7)

Nobody is asked whether to run it: the issue lead runs it at the level from the table in the `review-process` skill and says which row the change landed in. Target the worktree explicitly, in the form that skill prescribes — the hook now refuses an untargeted call. A session in the `master` checkout that is careless here reviews the wrong tree, and one once wrote eight files of edits into `master`. Afterwards, check every worktree is still clean, not just the target.

Findings are candidates: verify each against the code, fix the ones that hold and are worth it (*Which findings are fixed* in the `review-process` skill), and say which you declined and why — after a fresh judge has ruled on each decline (`review-process` skill).

Some diffs then get the second read, on the code with those findings applied. the `review-process` skill says which, and why it is not a second full review. Every branch then gets the CodeRabbit CLI round, which that skill also covers; it may overlap the manual test, but the head the PR opens at must be one it reviewed.

Run the code review and the second read before **manual testing**, not after, because a finding can change what there is to test.

## Manual testing gates the PR (8)

**Do not open a PR until the maintainer has tested the change** (dev tooling: its `qa` agent, below). Hardware, sim and deck-host behaviour are not knowable from the diff, and a PR opened before testing is one the maintainer may have to unwind.

**Dev tooling is tested by the issue's `qa` agent instead** (Niklas, 2026-10-30: "Yes, agents test tooling", #1532). When the manual test is commands and their output — Claude Code hooks, repo scripts, the commit hook, build or CI tooling — `qa` runs the script end to end for real: the real commands, the real hook firing in a live session, real commits, not the unit harness, with evidence per step. Its pass is the manual-test pass, at the head sha it ran against. An agent runs such steps more exactly than a person, and a by-hand run misleads easily: #1526's hook test, run in a plain terminal where no Claude Code hook fires, read as a failure. Anything Niklas sees or hears — a deck, the sim, the settings window, the website, clips, icons — stays his test, on a tooling issue too.

For a change with nothing runnable to test — a website or other user-facing docs change — the gate does not disappear, it changes shape: show the drafted text **in full** and get it approved before opening the PR. "There was nothing to test" is not an exemption. Rule and `CLAUDE.md` prose is the one exception: it is written for Claude, and its size is held by the budget test and the architecture reviews, so it needs no draft approval.

Once the test passes, the issue lead pushes and opens the PR without asking, with `--label no-coderabbit` when it qualifies under *PRs that skip CodeRabbit* (`review-process` skill); on any other PR it comments `@coderabbitai review` at once, since no review starts by itself. In the integration build (`scripts/integration-build.mjs`) he passes or fails each issue, and the pass belongs to the issue at the head sha the build merged.

## Babysit the review (10)

CodeRabbit is the reviewer. **Do not wait for a human code review** — the maintainer is the tester and the approver, not a second reviewer.

Poll the PR, dispose of every finding by *Which findings are fixed* in the `review-process` skill, and answer every thread: cite the fix commit where you applied it, the reasoning where you did not. CodeRabbit reviews a PR only when asked, the first time too, because every review spends the shared allowance of the account that asks (`review-process` skill): ask `@coderabbitai review` when the PR opens, then once per round, after pushing its fixes together, unless the round is a small fix that merges on `@coderabbitai approve` (*Small fixes skip the second PR review*, same skill); a pure rebase needs no ask. A clean incremental review only updates its summary comment. A summary that says CodeRabbit was **rate limited** means it was not reviewed: wait for the limit to reset, then ask again. Stop polling once the review is done. A `no-coderabbit` PR (prose only, same section) gets no PR review at all.

The table in *Which findings are fixed* (`review-process` skill) decides, not the label CodeRabbit gives a finding: "it's only a nitpick" is not a reason to skip one, and it is not a reason to apply one that is wrong either.

**Rejecting a finding is a normal outcome.** A review can be confidently wrong, right in general and wrong for this project, or right about something that will not happen. Reject it in the thread with the reasoning stated, once the judge has upheld the rejection — the same standard the `review-process` skill sets for the local reviewer. What is not acceptable is silently ignoring one.

One trap with no other home: `gh pr checks` exits non-zero (8) while any check is still pending, so a non-zero exit there is not a failure.

## Merging (11)

Once CodeRabbit has approved and the checks are green, **the issue lead merges** — the maintainer is not a second reviewer to wait for. A *review* step never merges; that separation is what `pull-requests.md` beside this file protects, and it owns the merge mechanics, the `no-coderabbit` exception included. Merging includes the issue's Roadmap card moving to `Testing` — the post-merge hook does that and reports when it could not, in which case make the move by hand (#1065, 2026-09-05); `roadmap-board.md` has the lanes.

**An approval and a green check are both head-specific.** Neither travels with a push, while the PR still displays the old approval beside the new head, so the merge hook judges both at the **current** head. Each refusal names the condition that failed and what to add or ask for. A `mergeStateStatus` of `BLOCKED` while you believe everything is green means the hook will refuse, unless the only block is a `no-coderabbit` PR's missing approval.

Issue work reaches a target branch only through an approved PR, or a `no-coderabbit` PR the merge hook has judged prose-only. Two documented paths do not: a maintainer-directed **Master** work mode, and a release **back-merge**. Neither is an excuse to skip the PR on issue work.

## The merge is not finished until the post-merge run is (12)

Since #1070 every CI workflow also runs on pushes to `master` and `release/*` — the only thing that ever checks the tree a squash-merge actually produces. That signal is worth nothing if nobody is looking at it, which is how a new check gets added and quietly ignored. A push that changes only spec documents (`docs/superpowers/specs/**.md`) runs none of them (#1466): no step reads a spec, and the one that scanned them, the control-byte test, runs on staged specs in the husky pre-commit hook instead (`scripts/check-staged-spec-bytes.mjs`). A merge gets all four, unless it is a spec pull request's.

**Niklas owns a red master.** The agent that merged is the instrument that watches and reports; it does not own the outcome and does not decide what to do about one.

- **Whoever merges watches all four runs to completion** (a spec pull request starts none). Start the watch from the `master` checkout, not from the worktree — a `gh run list` loop whose cwd is the tree you remove in step 13 dies with "not a git repository" and the watch ends unnoticed. `ci-format`, `ci-lint`, `ci-test` and `ci-typecheck` are four separate workflows on the same push, so one green run answers for one of them and nothing else — and the first thing to check is that all four appeared at all (the post-merge hook lists them). Pressing the merge button does not end the step.
- **A red result goes to the PO immediately, and the PO takes it to Niklas.** No agent decides on its own to fix it, revert it, or let it stand.
- **If the merging session ends before the run finishes, the watch passes to the PO** — the one party that outlives an issue lead.

There is deliberately no flake caveat here. `gh run list` reports a run at its latest attempt, so a failure that passed on a re-run counts as a success — a green history (58 of 60 `ci-test` runs on 2026-09-01, while #1088's flake hid inside it twice) is evidence that the instrument cannot tell, not that reds are usually spurious. Treat a red as real until shown otherwise, and re-run to diagnose rather than to clear.

Then the worktree goes — removed by the PO once the lead's session is closed (step 13), and not while a deck host is linked to it. **Never relink a host on your own, not even back to `master`** (Niklas, 2026-09-25): the link is his to point, and a relink swaps the plugin out from under whatever he or another session is testing. Leave the link and the worktree as they are and tell him; removing the tree under a live link would silently break his installed plugin, which is why the hook refuses it.
