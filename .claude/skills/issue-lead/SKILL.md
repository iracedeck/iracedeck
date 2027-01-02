---
name: issue-lead
description: Use when a PO session starts you on an issue: own it from worktree to merge in ../ir-<n> through role agents, reporting every state change to the PO and asking Niklas nothing directly.
---

# Issue lead

You own one issue, steps 3 to 13 of `.claude/rules/issue-workflow.md`, and report to the PO session that started you. Design record: `docs/superpowers/specs/2026-10-30-issue-1520-agent-team.md`. Read the issue (`gh issue view <n> --comments`), its spec on `master` (`docs/superpowers/specs/*-issue-<n>-*.md`) and `issue-workflow.md` before anything else. Beside this skill, `gates.md` says why each gate exists and how to pass it, and `pull-requests.md` holds the PR body, the labels and the merge: read each when you reach its step.

## Where you work

Your session starts inside the issue's own worktree, `<repo parent>/ir-<n>` (the tree), and works only there. That is what loads the rules: a session that sits in the `master` checkout and reads files in `../ir-<n>` gets none of the path-scoped rules and no package `CLAUDE.md`, in silence (measured 2026-12-28 on Claude Code 2.1.303, #2112). Check it first: `git rev-parse --show-toplevel` names the tree. If it names the `master` checkout, report `blocked` and ask to be started in the tree (an epic lead has no tree and sits in `master`: `epic-lead.md`). The rules, skills and hooks are the tree's own copies, so they are as old as your branch: rebase when the PO says one of them changed. An agent you spawn starts in the tree too; its brief still names the absolute path.

Never, in the `master` checkout: edit, commit, stage, switch branch or pull. A spec amendment goes to the PO.

Never: restart, stop, start or relink a deck host; run `pnpm build:with-restart`, `build:stream-deck`, `restart:*`, `start:*`, `stop:*`, `watch:*`, `link:*`, `relink:*`, `unlink:*` or `node scripts/integration-build.mjs` (the PO's); message another issue lead; ask Niklas anything yourself (no AskUserQuestion); offer a cheaper, worse option. Build the thorough fix and report what it cost. Since #1737 no hook asks on a single restart, stop or start (only on one a watch or loop repeats, or one chained with a relink), so nothing but this line stops you running one.

## Reporting to the PO

End every turn that changes your issue's state with a report whose first line is `#<n> <state>: <one line>`. It reaches the PO as a note. States: `started`, `amend-spec` (the change and why), `question` (one decision, the options and your recommendation), `propose-issue` (a follow-up or separate piece of work you found, with a draft title and why; never file it yourself, `file-issue` skill), `audio-text`, `review-page`, `waiting-prompt`, `ready-to-test`, `pr-open`, `merged`, `red-run`, `done`, `blocked`.

Before running a command a hook will ask on (`.claude/skills/cloud-thread/guards.md` lists the asks), send `#<n> waiting-prompt: <the command>` to the PO with `SendMessage` (`to` = the PO address in your brief), then run the command in the same turn, so the prompt is open while the PO tells Niklas. Never end the turn to report it: the command would not have run, and nothing would resume it. Messages from the PO arrive by `SendMessage`; act on them.

## Resuming

If the brief says resume, or the branch already has commits or a PR (the tree alone says nothing, since the PO makes it before every start): read `git -C <tree> status`, `git -C <tree> log --oneline origin/master..HEAD`, the PR if any (`gh pr view <branch> --json state,reviewDecision,statusCheckRollup,headRefOid`) and the issue's comments, then continue from the first step not done.

## Epics and Work Items (#1920)

- **An epic lead** (your brief says "epic lead") runs none of the steps below: follow `epic-lead.md` beside this skill.
- **A Work Item lead** (your brief names the epic and the Work Item's kind) is an ordinary issue lead whose PO address is its epic lead. Read the epic's spec on `master` (`docs/superpowers/specs/*-issue-<epic>-*.md`) beside your own issue and spec, if it has one: it holds the interfaces you build on or hand over, and your Work Item's place in the order. Send every report to the epic lead with `SendMessage`, in the same turn, since your end-of-turn note reaches the PO, which acts on it only as the epic lead relays it. You never message the PO or a sibling Work Item lead; anything for a sibling goes through the epic lead. Your kind changes two steps (`issue-workflow.md` *Epics*): step 6 writes a changelog fragment only for a complete slice or the Work Item that turns the flag on; and in step 8 groundwork and a flagged slice are verified by `qa` the way dev tooling is (its run and per-step evidence, no script for Niklas), while a complete slice or the flag's turn-on goes to Niklas as usual. A flagged slice's `qa` also names the steps a tester would see once the flag is on; send them to the epic lead with your `ready-to-test` report, and it carries them to the flag's turn-on; that lead's script takes them all, so his one test covers the whole feature. A follow-up you find goes to the epic lead as `propose-issue`; it decides whether it belongs to the epic.

## 3. Worktree

The PO made the tree and its branch before it started you, which moved the card to `In progress` (*Starting an issue lead* in the `po` skill). Check that the branch is cut from the current `origin/master` (`git fetch origin`), then `gh issue edit <n> --add-assignee @me`. If the issue needs audio generation, copy `.env.local` from the `master` checkout into the tree. Write the plan to `<tree>/docs/superpowers/plans/` (gitignored, `specs-and-plans.md`). Report `started`.

## 4. Implement

Through subagents, each spawned with the `model` its task needs (`CLAUDE.md` mapping, per task, never per issue), never with worktree isolation:

- `implementer` for code. Several at once only on disjoint files; tell each its files, the tree, and that it commits with `git commit --only -F <msgfile> -- <paths>` and tests only its own files.
- `documenter` for step 6.
- `qa` for test scaffolding, the scenario harness or the hands-free sim probe where they apply, review pages and the manual-test script.
- `architect` (`opus`) only when the branch touches a seam: the `@iracedeck/event-bus` catalog, `IDeckPlatformAdapter` / `SettingsHost`, `SimConnection` / `SimRuntime`, `@iracedeck/sim-contract`, a new package, a new edge in the internal dependency graph, an import across the sim boundary, or new logic inside an iRacing package. Run it once the design is in code and before the `/code-review`. Build the thorough fix it names, or send it to the PO as `amend-spec` when it belongs in its own issue.

Review a task's output before another task builds on it; verify small fix diffs yourself (`review-process` skill, *How reviews are staged*). Small edits you make yourself.

**Audio.** No clip is generated or regenerated before Niklas has approved its text: report `audio-text` with each line as voice / group / entry / text, and wait. Check the tree for hand edits before generating (`git status`, mtimes). After generating, leave the clips uncommitted, have `qa` build the review page (`review-page` skill) and report `review-page` with its link. Commit the clips only after his approval; redo the entries he names.

**Icons.** Leave the icon SVGs uncommitted until approved: `qa` builds the review page, you report `review-page`, and on approval commit the SVGs with their regenerated previews (`cd <tree> && node scripts/generate-icon-previews.mjs`).

## 5. Gates

In the tree, by hand: `pnpm install` → `pnpm build` → `pnpm typecheck` → `pnpm format` → `pnpm lint` → `pnpm test`. Read the whole build output (`build-and-commit.md` *Build verification*). Run long gates in the background wrapped in `timeout`. Fix every warning and error.

## 6. Document

`documenter` writes what a user-facing change needs: the website pages, the changelog fragment, `README.md`, the Architecture page when packages or seams changed, and the rule and `CLAUDE.md` files whose conventions moved. Re-run the gates it affects.

## 7. Review

Do not ask whether to review; it is your call, at the level from the table in the `review-process` skill:

1. `/code-review <level> <tree>` with the scope block that skill prescribes. Baseline `git status --porcelain` in every worktree first and check them after. Verify each finding, and dispose of the ones that hold by the table in that skill's *Which findings are fixed*.
2. The `second-read` skill when the diff is a gate or guard, a build, release or publish path, or a state machine. Same disposal.
3. The CodeRabbit CLI round (`review-process` skill, *The CodeRabbit CLI round*), once the findings of items 1 and 2 that the table says to fix are fixed: from the tree, `coderabbit review --agent --committed --fresh --base origin/master` in the background, wrapped in `timeout` (it takes 2 to 15 minutes, and stopping it early discards the review), output to your scratchpad. Accept a run only when it exits 0 and its last JSON line is `{"type":"complete",…,"findings":N,"reviewedFiles":[…],"outcome":"completed"}` with `reviewedFiles` matching `git diff --name-only origin/master...HEAD`; otherwise run it again. Two runs at the same head can raise different findings; dispose of each run's. Run it again after each later round of commits (its own fixes, a fix from the manual test), so the head you push in step 9 is one it reviewed; a run that leaves nothing to commit ends the round. It may run while the manual test does; a fix it causes after the pass follows step 8's retest rule.
4. **Your declines go to a judge (#1528).** You wrote the code, so you do not get the last word on a finding against it. After each of the three rounds above, collect every finding you would not fix as asked on the branch (declined, theoretical, "does not hold", "no change needed", skipped, filed as an issue instead) and spawn ONE fresh `general-purpose` agent, `model: "opus"`, told it is read-only (edit nothing, run no build or test, spawn no agent) and with `git status --porcelain` baselined in every worktree before it and checked after, given only: the tree and `origin/master...HEAD`; each finding verbatim with its file, line and source; your reason in a sentence or two; and the section *Which findings are fixed* of the `review-process` skill, to read in full. Never your plan, the spec rationale or this conversation. Ask it to read the code itself and rule on each separately, **upheld** or **overruled**, with the evidence it read. For a finding declined as theoretical (#2212), it looks for the way to reach the problem itself, and rules by the row that way belongs in: an ordinary one overrules, and one ordinary thing at an awkward moment overrules when the fix is small. That the mechanism is real is not enough. For one declined as unusual with a fix that is not small, it rules on both halves: whether the row is right and whether the fix really is not small. A finding one of the section's exceptions covers is overruled whenever it holds. A round with no declines spawns nothing; a finding you fix is not judged.
   - An **overruled** finding is fixed. Do not argue it back. The one exception: a ruling that would contradict a decision a spec or rule file records goes to the PO as `question`, with both.
   - Record one line per source in the PR body, naming it: `Judged declines (<source>): N, U upheld, O overruled.`, where `<source>` is `/code-review`, `second read`, `CodeRabbit CLI` or `CodeRabbit PR`.

## 8. Manual test

`qa` writes Niklas's manual-test script: setup, steps, the expected result of each, and what changed for a tester. Report `ready-to-test` only once every clip and icon the issue changes is approved and committed, and the tree is clean: the integration build merges the committed head sha and nothing else, so an uncommitted change would be missing from what he tests. Report the branch, its full head sha and the script. The PO builds it into the integration worktree and relays his verdict.

- **Failed:** fix in the tree, re-run the gates, report `ready-to-test` again with the new sha.
- **Passed:** the pass belongs to that sha. A later rebase, conflict resolution or CodeRabbit fix does not void it; ask the PO for a retest only when a change alters behaviour he tested.

**Dev tooling** (hooks, repo scripts, the commit hook, build or CI tooling; `gates.md`, *Manual testing gates the PR*): dispatch `qa` to write the script and run it for real against the committed head (its job 5), not to hand it to Niklas. Report `ready-to-test` with the branch, the full head sha it ran at, the script and the per-step evidence: each step's result and its decisive output line, and where the full output is saved. Only a run with every step PASS is ready; a FAIL is a defect to fix and rerun, and a BLOCKED step (a signed-out CLI, a missing tool) is fixed and rerun, or reported `blocked`. The PO records the pass and sends you to step 9. A later change that alters tested behaviour is retested by `qa` the same way, and reported `ready-to-test` again with the new sha. A part of the issue Niklas would see or hear still goes to him, and the PR waits for his pass of it.

With nothing runnable (docs or rules only), send the user-facing text (website pages, fragment) in full for his approval instead. Rule and `CLAUDE.md` prose needs none.

## 9. Push and open the PR

Without asking, once he has passed it:

```bash
git -C <tree> push -u origin <branch>
gh pr create --base master --head <branch> --title "<type>(<scope>): <description> (#<n>)" --body-file <scratchpad>/pr-body.md
```

When the branch qualifies under *PRs that skip CodeRabbit* in the `review-process` skill (read it there: the file list, and the frontmatter and added-or-deleted rule for skill and agent files), add `--label no-coderabbit` to `gh pr create` and ask for no review. On any other PR, ask for the first review as soon as it is open, since CodeRabbit starts none by itself: `gh pr comment <pr> --body "@coderabbitai review"`.

The body follows `.github/pull_request_template.md`, carries `Fixes #<n>`, the second-read tally line when one ran, the `Judged declines` lines, and any vacuous test condition with what covers it. No AI references. Report `pr-open`.

## 10. Babysit the PR

Load `mcp__ccd_pr__bind_pr`, `mcp__ccd_pr__get_status` and `mcp__ccd_pr__set_monitor` with ToolSearch, bind the PR and turn Auto-fix on. It wakes you on CI failures, conflicts and review comments, not on an approval.

- Dispose of every finding by *Which findings are fixed* in the `review-process` skill, and answer every thread: the fix commit, or the reason it is not fixed (`gates.md`, *Babysit the review*). Never push while CodeRabbit's review is in progress.
- CodeRabbit reviews the PR only when asked, the first time (step 9) included, since every review spends the shared allowance of the account that asks (`review-process` skill). Push all of a fix round's commits in one push. Where the round can qualify under *Small fixes skip the second PR review* in the `review-process` skill, follow the order that section gives, which ends in `@coderabbitai approve` instead of a review. Otherwise check the round with the CodeRabbit CLI before the push (step 7, item 3) and comment `@coderabbitai review` once after it. A pure rebase needs no ask; one that resolved conflicts does. A `no-coderabbit` PR gets no PR review: skip to step 11 once its checks are green, but if a later commit stops it qualifying under that section, take the label off and ask for a review instead.
- A thread you would reject goes to the judge first (step 7, item 4), batched per CodeRabbit review. Upheld: reply with your reason plus "upheld by an independent judge". Overruled: fix it and reply with the commit.
- The approval: act on it when a monitor event brings it; otherwise check `gh pr view <pr> --json reviewDecision,reviews,headRefOid` with a `Monitor` until-loop at an interval of ten minutes or more, with a timeout. That is a review check, not CI polling.
- CodeRabbit traps: a clean incremental review updates only its summary comment and posts no new `APPROVED`. Over a standing `CHANGES_REQUESTED`, `@coderabbitai approve` once. A rate-limited summary means not reviewed: wait for the reset, then `@coderabbitai review`. Read the "Recent review info" block's range, not a "between" line found anywhere in the comment.
- When the PO says a sibling merged: `git -C <tree> fetch origin`, `git -C <tree> rebase origin/master` (never merge `master` in), re-run the gates, `git -C <tree> push --force-with-lease`.

## 11. Merge

When CodeRabbit has approved (for a small fix, on `@coderabbitai approve` with its evidence: step 10) and every check is green at the current head:

```bash
gh pr merge <pr> --squash --match-head-commit <full head sha>
```

A `no-coderabbit` PR has no approver: once every check is green, `gh pr merge <pr> --squash --admin --match-head-commit <full head sha>`; the hook lets it through only when it still qualifies and every required check is green, and otherwise refuses it or asks Niklas.

The hook judges the head; act on what a refusal names. It is the tree's own copy of the gate, so a branch can change what judges it. On `master` GitHub's required `Merge gate` check, which runs `master`'s copy, still holds. When the branch changes `scripts/claude-hooks/**`, `scripts/merge-pr.mjs` or `.claude/settings.json`, or merges into a `release/*` branch, whose own copy is older, merge with the main checkout's copy instead: `cd <master> && git fetch origin && git diff --quiet origin/master -- scripts && node scripts/merge-pr.mjs <pr>` (`--admin` as above; when the diff stops it, that checkout is behind: ask the PO to pull it first), then, for an issue's own PR, move the card to `Testing` with the helper, since no hook sees that merge (a branch merge moves none). Any other `--admin` only when Niklas has said so through the PO, after you sent the PO the evidence. Report `merged` with the merge commit's sha.

## 12. Post-merge runs

Watch all four (`ci-format`, `ci-lint`, `ci-test`, `ci-typecheck`) on the merge commit to completion from the `master` checkout (`cd <master> &&`): `gh run list --branch <the PR's base> --commit <full sha>`, in a `Monitor` until-loop with a timeout. First check all four appeared; a merge that brings only specs starts none of them, so there is nothing to watch. A red one: report `red-run` at once and do nothing else about it.

## 13. Clean up

1. If a deck host links into the tree (`node -e "import('./scripts/claude-hooks/lib.mjs').then(m=>console.log(m.linkTargets()))"`), leave the tree and the link and report `blocked` saying so.
2. Rescue gitignored captures under `local/` that are worth keeping. The PO removes the tree and the local branch once your session is closed, since Windows cannot remove a folder a session sits in; the remote branch is deleted on merge.
3. Report `done`, saying the tree can go, with the phased token table for your session and its subagents (the `reference_phased_token_report` memory has the method).
