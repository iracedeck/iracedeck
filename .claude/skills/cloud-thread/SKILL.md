---
name: cloud-thread
description: Use when working on this repository in a claude.ai project thread (a cloud container), before the first change: what differs from the issue workflow on Niklas's PC, and what does not protect you there.
---

# Working on an issue in a cloud thread

The workflow is the one in `.claude/rules/issue-workflow.md`, with the same gates; the mechanics of each step are in the `issue-lead` skill. This skill is only what differs in the cloud (#2004). The thread's own instructions (which branch to push, who to ask) win over both.

## 1. Check that the guards run

A project thread does not run the repository's hooks. The *iRaceDeck* cloud environment installs them as user hooks (`scripts/cloud-setup.mjs`). Use that environment for project threads only: a plain Claude Code on the web session runs the repository's hooks itself, and with it every hook would run twice.

Check once, first:

```bash
jq --version
```

- **Refused, "jq is not installed here":** the guards run (`jq` is there; the refusal is a rule written for the PC). Use `node` or `gh api --jq`.
- **It prints a version:** no guard runs, usually because the project uses another environment. Say so in the thread, and hold every row of the table in `hooks.md` by hand.

`node -v` must match `.nvmrc`. If it does not, the environment did not set the container up: run `node scripts/cloud-setup.mjs --cloud`, which fixes the tools at once. Its hooks count from the next session.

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

Still `../ir-<n>`, so the guards, the reviews and the role agents work unchanged. The thread's branch is checked out in the main checkout, so free it first:

```bash
git fetch --unshallow origin   # the clone starts shallow; plain `git fetch origin` once it is complete
git switch --detach origin/master
git worktree add ../ir-<n> <the thread's branch>
```

One issue per thread and branch. Merge `origin/master` in or rebase onto it first if the branch is behind. Then `pnpm install` and `pnpm build` in the tree. Set the assignee: `gh api repos/iracedeck/iracedeck/issues/<n>/assignees -f "assignees[]=niklam"`.

The container is thrown away after a while. Push at every stop, not only at the end.

**A spec** still goes to `master` alone, never on the branch: `git switch master` in the main checkout, commit it, push it, detach again. A thread told to push only its own branch asks Niklas first.

## 4. The pull request

The manual-test gate stands: Niklas tests what he can see or hear before the PR opens, dev tooling is tested by an agent run. Then:

```bash
gh api repos/iracedeck/iracedeck/pulls -f title="<type>(<scope>): <description> (#<n>)" -f head=<branch> -f base=master -F body=@<file>
```

Add `no-coderabbit` in the same step as opening, when the branch qualifies (`code-review.md`), with `gh api repos/iracedeck/iracedeck/issues/<pr>/labels -f "labels[]=no-coderabbit"`. The review on open may start before the label lands, so open such a PR as a draft (`-F draft=true`), label it, then `gh api -X POST repos/iracedeck/iracedeck/pulls/<pr>/ccr/ready_for_review`.

## 5. The merge

`node scripts/merge-pr.mjs <pr>` refuses what the PC's gate refuses, and three things more:

- **What the PC's hook would ask about** is refused, since a script has no prompt. Niklas merges it.
- **A head CodeRabbit reviewed without filing a review** (a clean incremental review only updates its summary comment) does not count, because the comment's edit history is GraphQL. Comment `@coderabbitai full review`.
- **A merge state GitHub has not worked out** is refused; run it again.

Then watch the four post-merge runs with `gh api "repos/iracedeck/iracedeck/actions/runs?head_sha=<full sha>"`.

## What nothing here stops

- **A push or a merge to `master`.** GitHub's rule for `master` lets Niklas's account through, and the thread acts as that account. The guards and this skill are what hold it back; GitHub does not.
- **A guard's edge.** An API call whose endpoint is wholly in a variable, a request body from a file, `curl` with a token. CI's *PR title and specs* check catches a bad title or a stray spec (after fixing a title, re-run its failed job: `gh api -X POST repos/iracedeck/iracedeck/actions/runs/<id>/rerun-failed-jobs`); nothing catches the rest.
- **A stale environment.** The container is a snapshot. A change to the hook wiring in `.claude/settings.json` reaches it when the environment is next rebuilt; a change to a guard script reaches it when the main checkout moves to a commit that has it.
- **A guard the thread itself changes.** The installed hooks run the main checkout's scripts, not the `../ir-<n>` tree's. To watch a changed guard fire, run `node scripts/cloud-setup.mjs --cloud` in that tree, which points the hooks at it, and run it again in the main checkout before the tree is removed.
