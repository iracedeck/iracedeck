---
name: cloud-thread
description: Use when working on this repository in a claude.ai project thread (a cloud container), before the first change: what differs from the issue workflow on Niklas's PC, and what does not protect you there.
---

# Working on an issue in a cloud thread

The workflow is the one in `.claude/rules/issue-workflow.md`, with the same gates; the mechanics of each step are in the `issue-lead` skill, with `gates.md` and `pull-requests.md` beside it. This skill is only what differs in the cloud (#2004). The thread's own instructions (which branch to push, who to ask) win over both.

## 1. No guard runs: hold the rules yourself

A project thread runs no Claude Code hook, the repository's or the user's. `scripts/cloud-setup.mjs` writes the guards into the user settings, but a thread started from that setup on 2026-12-25 was refused nothing: the hook answers when called by hand, and Claude Code does not call it. Every "the hook refuses" in the rules is therefore yours to check before the command: read `guards.md` beside this skill before your first change, above all its rows on merges, PR titles, specs, filing an issue and tags.

- **An "ask" row means stop.** No prompt appears, so ask Niklas in the thread and run the command only after his answer. `issue-lead`'s `waiting-prompt`, which reports and then runs the command, does not apply.
- **Nothing runs after an edit.** Run the generator of an edited source yourself (`scripts/CLAUDE.md`), and `pnpm generate:changelog-data` after a changelog fragment, which is its validation.

One command tells whether that has changed:

```bash
jq --version
```

It prints a version while no guard runs. A refusal, "jq is not installed here", means they do again: say so in the thread, so this section gets corrected. The *iRaceDeck* environment is for project threads only: a plain Claude Code on the web session runs the repository's hooks itself, and there every hook would run twice.

`node -v` must match `.nvmrc`. If it does not, the environment did not set the container up: run `node scripts/cloud-setup.mjs --cloud`, which fixes the tools at once.

## 2. Who and what replaces what

| On the PC | In a cloud thread |
| --- | --- |
| The PO session and `SendMessage` | The project's coordinator; ask Niklas in the thread itself |
| `gh pr …`, `gh issue …`, GraphQL | `gh api` (REST); the rest is refused |
| `gh pr merge` | `node scripts/merge-pr.mjs <pr>`: the same gate, then the merge. `--check` only judges |
| Hooks move the Roadmap card | They cannot (GraphQL). Tell the coordinator the issue number at the start and after the merge |
| `mcp__ccd_pr__*` monitor | `subscribe_pr_activity` |
| CodeRabbit CLI before the PR | `issue-lead` step 7's command plus `--api-key "$CODERABBIT_API_KEY"` (below) |
| Deck hosts, the sim, audio, voice clips | None here. Niklas tests on the PC, from the pushed branch |

**CodeRabbit's key** is an Agentic API key in the environment, never in the chat, a file or a commit. `CODERABBIT_API_KEY` holds it as a variable, or a placeholder when the real key is a network secret (header `x-coderabbitai-api-key`, for `app.coderabbit.ai` and `cli.coderabbit.ai`); `CODERABBIT_API_KEY_HEADER_ONLY=1` then has to be set too. The review needs only `cli.coderabbit.ai` allowed; `coderabbit doctor` also fails on `app.coderabbit.ai`, which a review with a key runs without. The network secret route is untested (2026-12-25). Where the variable is missing or a run fails, say in the PR body that the round did not run.

## 3. The worktree

Still `../ir-<n>`, so the reviews and the role agents work unchanged. The thread's branch is checked out in the main checkout, so free it first:

```bash
git fetch --unshallow origin   # the clone starts shallow; plain `git fetch origin` once it is complete
git switch --detach origin/master
git worktree add ../ir-<n> <the thread's branch>
cd ../ir-<n>
```

Stay in the tree from then on: reading a file there with the Read tool loads its rules, although the session started in the main checkout (seen 2026-12-28 on Claude Code 2.1.358; on the PC, on 2.1.303, it does not, so there a session starts in the tree).

One issue per thread and branch. Merge `origin/master` in or rebase onto it first if the branch is behind. Then `pnpm install` and `pnpm build` in the tree. Set the assignee: `gh api repos/iracedeck/iracedeck/issues/<n>/assignees -f "assignees[]=niklam"`.

The container is thrown away after a while. Push at every stop, not only at the end.

**A spec** goes to `master` alone, through a spec pull request (`specs-and-plans.md`), never by a push to `master` and never beside code. Before the work starts, use the thread's own branch for it, merge it with `node scripts/merge-pr.mjs <pr> --admin`, then `git fetch origin master` and restart the branch from `origin/master`. Once the branch holds code, an amendment or another issue's spec needs a second branch from a freshly fetched `origin/master`; a thread told to push only its own branch asks Niklas first.

## 4. The pull request

The manual-test gate stands: Niklas tests what he can see or hear before the PR opens, dev tooling is tested by an agent run. Then:

```bash
gh api repos/iracedeck/iracedeck/pulls -f title="<type>(<scope>): <description> (#<n>)" -f head=<branch> -f base=master -F body=@<file>
```

That opens it as Niklas. The iRaceDeck app can open one too (#2289), which gains nothing in reviews: CodeRabbit counts those by who asks, not by who opened the PR.

Add `no-coderabbit` in the same step as opening, when the branch qualifies (`review-process` skill, *PRs that skip CodeRabbit*), with `gh api repos/iracedeck/iracedeck/issues/<pr>/labels -f "labels[]=no-coderabbit"`. On any other PR, ask for the first review once it is open, since CodeRabbit starts none by itself: `gh api repos/iracedeck/iracedeck/issues/<pr>/comments -f body="@coderabbitai review"`. That comment spends Niklas's allowance. The app has one of its own and can ask on any PR, whoever opened it; project memory says how to start the workflow that does. Where the coordinator hands out the reviews, wait for its go, which also says who asks.

## 5. The merge

Merge with the main checkout's copy of the gate, brought up to date, never the tree's: the branch's own copy may be old, or changed by the very PR it would judge, and for `release/*` GitHub's rules may not be on (below).

```bash
cd <main checkout> && git fetch origin && git switch --detach origin/master && node scripts/merge-pr.mjs <pr>
```

It refuses what the PC's gate refuses, and three things more:

- **What the PC's hook would ask about** is refused, since a script has no prompt. Niklas merges it.
- **A head CodeRabbit reviewed without filing a review** (a clean incremental review only updates its summary comment) does not count, because the comment's edit history is GraphQL. Comment `@coderabbitai full review`.
- **An approval with an empty body** counts once the `Merge gate` check on the head is green (#2213): GitHub's run reads the history, so wait for it.
- **A merge state GitHub has not worked out** is refused; run it again.

Then watch the four post-merge runs with `gh api "repos/iracedeck/iracedeck/actions/runs?head_sha=<full sha>"`. A merge that brings only specs starts none of them.

## What nothing here stops

- **A push or a merge to `release/*`, unless its rules are on.** On `master` GitHub refuses a direct push and a merge whose required checks, `Merge gate` among them, are not green (since 2026-12-25). The same rules for `release/*` (#2113) are Niklas's to turn on; `gh api repos/iracedeck/iracedeck/rules/branches/release%2F<x.y>` answers `[]` while they are off, and then only this skill holds you back.
- **A bare API call.** `merge-pr.mjs` judges a merge only when it is used; `gh api` or `curl` goes straight through. CI's *PR title and specs* check catches a bad title or a stray spec (after fixing a title, re-run its failed job: `gh api -X POST repos/iracedeck/iracedeck/actions/runs/<id>/rerun-failed-jobs`); nothing catches the rest.
- **A stale environment.** The container is a snapshot, so a change to `scripts/cloud-setup.mjs` reaches it when the environment is next rebuilt.
