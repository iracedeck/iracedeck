---
name: review-process
description: Use before manual testing or a pull request, whenever a branch, spec or fix is to be reviewed. It says which /code-review level, how to target it, the order of the reviews, which findings are worth fixing, who judges a declined one, the CodeRabbit rounds, and which pull requests skip CodeRabbit.
---

# Code Review

How to run `/code-review` here: which effort level to ask for, what to point it at, and what to check afterwards.

## Pick the effort level from the table — `xhigh` is not the default

The hook refuses an invocation that names no level, because the skill otherwise reuses the last level typed — which is how every review ended up at `xhigh`.

| Level  | When |
|--------|------|
| xhigh  | Authorization, tenancy, credentials — anything whose failure mode is accepting rather than refusing. Published contracts; database constraints, migrations, indexes; and any document that decides one of the above |
| high   | Ordinary domain code |
| medium | Prose that describes rather than decides |
| low    | Comment-only, formatting, mechanical renames |

Two tie-breakers: a diff that spans rows takes the **highest** row any changed file falls into (the level is per review, not per file), and an honest choice between two rows takes the **higher** one.

**`xhigh` is the top level; `max` is not used** (Niklas, 2026-10-17: "The highest level of review should be xhigh, I don't want us to use max anymore. I'm seeing everywhere that max provides not as good results as xhigh."). What used to be the `max` row is reviewed at `xhigh`, and the hook refuses `/code-review max`.

### What each row means in this repo

- **xhigh** — the loopback settings server's request guard (`settings-window/src/settings-window-guard.ts`, `settings-window-server.ts`): token/`Origin`/cookie authorization and static-path confinement, where the failure mode is accepting a request that should have been refused. The settings-store write path (`settings-store.ts` — atomic replace, the corrupt-file aside, the fail-closed unreadable-file load) and `packages/persisted-file/`, whose preserve-aside step and atomic write it and every other store run through (#1741), and `packages/shared-file-store/`, the merge on write over it (#2111), where a wrong decision destroys settings the user cannot get back. The merge gate and the command guards (`scripts/claude-hooks/**`, `scripts/merge-pr.mjs`), which fail by letting something through. And the published contracts: `GlobalSettingsSchema` and its passthrough keys (persisted user data, plus the forward-compat rules in `global-settings.md`), the `@iracedeck/event-bus` sim-event catalog, `IDeckPlatformAdapter` and the `SettingsHost` it extends from `@iracedeck/settings`, action UUIDs and manifest entries, and action settings schemas (a stored setting is a persisted contract). The migration/index analogues are the one-shot settings migrations (`global-settings-migrations.ts`), the host-migration path behind `_migrationPending`, and the changelog parser/generator (`scripts/lib/changelog-parse.mjs` → the shipped `changelog.json`) together with the fragment format, its parser and composer (`changelog-fragments.mjs`, `changelog.d/README.md`) and the stable-release fold (`changelog-fold.mjs`, `release-hooks.mjs`), which writes the dated section a release ships. "Any document that decides one of the above" covers a spec in `docs/superpowers/specs/` settling one of them, and the `.claude/rules/` files that pin a format others must follow (`global-settings.md`, `changelog.md`, `changelog-internals.md`).
- **high** — ordinary domain code: actions and their dial surfaces, the `sim-events-iracing` diff modules, the audio-scenarios catalog, icon assembly, PI templates and `ird-*` components.
- **medium** — prose that describes rather than decides: website docs and action pages, `README.md`, package `CLAUDE.md` overviews, changelog fragment text. (Changing the changelog or fragment **format**, its parser or the fold is xhigh; adding or editing a fragment is medium.)
- **low** — comment-only edits, formatting, mechanical renames, and regenerated artifacts committed unchanged in shape (icon previews, `icon-defaults.json`, `action-comms.json`).


## Report only — `--fix` is not part of the command

The hook refuses `--fix`, because findings are candidates rather than verdicts: a review produces confident-sounding findings about behavior that is deliberate, and an auto-applied one rewrites a decision nobody re-litigated — in whatever tree the run targeted, which is how one bare invocation put eight files of unrelated edits into the `master` checkout. So read the findings, verify each against the code, fix the ones that hold and are worth it (next section) as your own edits, and say which you declined and why. The author of the code never declines a finding alone (#1528): every finding they would not fix goes to one fresh read-only `opus` judge per review round, given only the code, the finding, the reason and the next section, whose ruling binds (brief in the `issue-lead` skill, step 7). Any review-ish subagent gets the same instruction — read-only, report only.

## Which findings are fixed (#2212)

Anything can be broken if someone really tries, so a finding that holds is not yet worth a fix. This goes for every review: `/code-review`, the second read, the CodeRabbit CLI and CodeRabbit on the PR. For a finding about how something behaves, write down the steps by which a user would run into it (for dev tooling, the user is the developer or agent who runs it). The steps pick the row; between two rows, take the more likely one.

| How likely | What we do |
|---|---|
| **Ordinary use:** a normal race, session or settings change | Fix |
| **Unusual, but someone will hit it:** one ordinary thing at an awkward moment | Fix if small (inside the change's scope, no new state), otherwise decline or propose an issue |
| **Theoretical:** several coincidences at once, an exact value only chance produces, a changed PC clock, or code nobody calls that way | Decline in one line: no fix, no issue |

**The exceptions.** A finding about any of these is fixed when it holds, whatever its row and however large the fix, because someone may try on purpose, nobody is watching, or the loss is final:

- a security check, such as the settings window's request guard;
- the merge gate or a command guard;
- a release or publish path;
- anything that could lose a user's settings.

The table is only for findings about behaviour. Every other finding is fixed when it holds: wrong text (in a doc, a rule, a comment or a message a user reads), a test that cannot fail, a missing test or changelog fragment, code in the wrong package.

## Always target the worktree that holds the work

The hook refuses an invocation that names no `ir-<issue>` path, since a session can sit in the `master` checkout, where a bare call would review `master`'s diff. Pass the absolute path plus an explicit scope block:

```text
/code-review high C:/Users/Niklas/Projects/iRaceDeck/ir-<issue>

SCOPE:
- Worktree to review: C:/Users/Niklas/Projects/iRaceDeck/ir-<issue>
- Branch / diff: origin/master..HEAD in that worktree
- Read-only: report findings, edit nothing
- Do NOT read or modify master or any other ir-* sibling worktree
```

Confirm the run echoed the right target before trusting a finding, and cross-check its findings against `git -C ../ir-<issue> diff --stat origin/master...HEAD` — findings naming files outside that set mean it reviewed the wrong tree. Nothing should have been written anywhere, so verify that afterwards with `git status --porcelain` in **every** worktree, not just the target: a dirty tree means the run edited something it was told not to (recover with `git stash push -m "…"` in that checkout, then inspect or drop it). The agent's own account of what it touched is not evidence.

## When to run one

Before manual testing, which comes before the PR. The issue lead runs it without asking (#1520), picks the level from the table at that point, and says in its report which row the change landed in.

## How reviews are staged inside an issue

Decided by Niklas on 2026-09-06 after #1066, whose reviews cost half of its 6.8M agent tokens while its five scoped re-reviews found nothing new.

1. **Review at a consumer seam, before the consumer starts.** A task whose OUTPUT another task builds on — an artifact shape, a public type, a generated file a page renders — gets a task-scoped review as soon as it lands, and the dependent task is dispatched only afterwards. On #1066 the generator's review changed its artifact's shape three times before the page rendering it was written — the one place a staged review paid for itself.
2. **A leaf task gets no review of its own.** Descriptions, prose pages, a linter nobody else consumes, rule edits: their findings surface in the full read at the end a few hours later, and their fixes were small.
3. **Fix diffs are verified by the issue lead, never by a scoped re-review agent.** A fix round is 30–200 lines. Read the diff, run the covering tests, check the finding is gone.
4. **The whole branch gets exactly one full read: the `/code-review`,** at the level from the table above, targeted at the worktree, report-only. It is not optional — on #1066 it found three defects no task review could see, one of which would have failed the release and one of which would have turned `master` red at every bump. But do not run a second full-branch reviewer beside it; the `superpowers` plan-execution skill's own "final review" step is that duplicate, and this rule replaces it. Two named exceptions follow it, neither a second full read by Claude: the second read (below), a different method on the kinds of diff named there, after this read's findings are applied; and the CodeRabbit CLI round (below), CodeRabbit's own review run locally after both, before the PR.
5. **Reviewer models follow the same complexity rule as workers** (`.claude/CLAUDE.md`): a review that must weigh a claim against the code runs on `opus`; a mechanical check runs on `sonnet`; the `/code-review` picks its own.

The repo's skills and the `superpowers` plugin describe a per-task review cadence; this section overrides it for issue work here.

## The second read

Once the `/code-review` findings to fix (*Which findings are fixed*) are fixed, a branch whose diff changes **a gate or guard**, **a build, release or publish path**, or **a state machine** gets one more pass before manual testing: the `second-read` skill, which says what counts as each and carries the reviewer's brief. It is one read-only `opus` agent that puts each changed behaviour through fixed questions about ordering, lifecycle, failure half-way and bad input. That is the class both the full read and CodeRabbit missed on the eleven PRs measured in the #1396 spec, where it found #1390–#1395; it re-found only 5 of CodeRabbit's 18 majors there, so it replaces neither. It does not run on prose, icons, generated artifacts, PI templates or renames.

Say whether a second read applies, and which of the three kinds the diff is, when naming the `/code-review` level. Its findings are candidates like any review's: verify each against the code; dispose of what holds by the table in *Which findings are fixed*; and put the tally in the PR body, counting how many held. After ten runs in which none held, the step is removed — the skill lists every place that names it.

## The CodeRabbit CLI round

Every branch gets the CodeRabbit CLI before its PR (Niklas, 2026-10-17: "We should always remember to run CodeRabbit locally before we create a PR."): `coderabbit review --agent --committed --fresh --base origin/master` from the worktree, in the background — `origin/master`, because the local `master` ref is never pulled from an issue's tree and can lag the base the branch was cut from. `--fresh`, because without it a run reads only what changed since the last one on that machine, so a finding nobody fixed is missing from the next result. It runs once the `/code-review` and second-read findings to fix are fixed, and again after each later round of commits, so the head the PR opens at is one it has reviewed. It is not the duplicate rule 4 forbids: it is not another Claude read of the branch but the PR's own reviewer run early, so its findings land before the push rather than as push-and-wait rounds on the PR, and the reading costs no agent tokens, since CodeRabbit's service does it. Nor does it ever stand in for the `/code-review`. Like any review's, its findings are candidates, and the ones the author declines go to the #1528 judge. The run's mechanics are in the `issue-lead` skill (step 7). It draws on its own CodeRabbit allowance (8 an hour), not the PR one. A fix round on the PR is checked here first too, with `fix-evidence.mjs` where it may stand in for the second PR review (*Small fixes* below).

## PR reviews spend one shared allowance (#1649)

CodeRabbit counts a review against the account that asks for it, whoever opened the PR (seen on PR 2304, 2027-01-02). Two accounts ask here, niklam and the iRaceDeck app, `iracedeck[bot]` (#2289), so many PRs share each allowance (niklam's hourly refill falls to 1 at 70 reviews in 7 days). The app needs a CodeRabbit seat for PRs it opens. CodeRabbit reviews nothing on its own, not even a new PR (`.coderabbit.yaml`, Niklas, 2026-12-27): whoever opens a PR that needs a review comments `@coderabbitai review` right after opening it, and again once per fix round, after pushing the round's commits together, unless the next section spares it. Never push mid-review, which still costs one. A pure rebase needs no ask (#1307).

## Small fixes skip the second PR review (#2213)

The first review of a PR is always asked for, a `no-coderabbit` PR aside (next section). After that, a fix merges on `@coderabbitai approve`, which spends no review, when all of these hold; the merge gate checks each at the head and names the one that fails:

1. An earlier commit of the PR has a real CodeRabbit review.
2. The PR changes no file on the list below, anywhere in it, tests aside.
3. The fix is at most 100 lines, added plus removed, over all files and all rounds since that review, with no binary file. A rebase or a merge of `master` does not count, unless it conflicted.
4. The CodeRabbit CLI found nothing at this head.
5. The fix judge called it simple at this head.
6. CodeRabbit doesn't have the last word in any review thread, resolved or not, or the fix judge read that reply (#2237). A reply that says "Review thread resolved" doesn't count.

The list, whose PRs get a review after every fix:

- `scripts/claude-hooks/**`, `scripts/merge-pr.mjs`, `scripts/merge-gate-check.mjs`, `scripts/fix-evidence.mjs`
- `.github/workflows/merge-gate.yml`, `.github/workflows/merge-gate-review.yml`
- `packages/settings-window/src/settings-window-guard.ts`, `packages/settings-window/src/settings-window-server.ts`
- `packages/settings/src/settings-store.ts`, `packages/settings/src/global-settings-migrations.ts`
- `packages/persisted-file/src/**`, `packages/shared-file-store/src/**`

In this order: fix or decline every finding and answer its thread, commit, push, run `node scripts/fix-evidence.mjs <pr>` from the tree (it runs the CLI and records the result as a `CodeRabbit CLI` comment on the PR; it strikes out the earlier result at that head, and an edited comment does not count), let the fix judge read the fix and record its answer with `node scripts/fix-evidence.mjs judge <pr> simple|not-simple "<reason>"`, then comment `@coderabbitai approve`. Give CodeRabbit time to answer your replies before the script runs: it usually takes a minute or two. The script stops at each reply with which it has the last word and prints its number and link. Fix what the reply shows is still open. One that only repeats that a declined finding isn't addressed needs no answer, since CodeRabbit answers that too: give it to the fix judge, and add its number to the end of both commands. The gate refuses a reply that comes later, so then record the judge's answer again once it has read it. The approval comes last because it makes the `Merge gate` check judge the PR again. Findings of that CLI run are handled like any others and the round starts over; where they are all declined, or any condition fails, ask `@coderabbitai review` instead. An approval by command on a head CodeRabbit has not read counts for nothing else, so never ask for one to get around a review.

**The fix judge** is a fresh read-only agent on `opus`: not the author, and not the judge of declined findings. Its brief is the worktree path, the range of the fix, the findings it answers, the replies with which CodeRabbit has the last word, and these four questions:

1. Does the fix change state, timing or the order of events?
2. Does it change stored data, or something other packages use?
3. Does it do more than fix the findings?
4. Does one of the replies show that part of a finding is still open, without a declined-findings judge having upheld leaving it?

Four times no is `simple`. A yes, or a doubt, is `not-simple`, and the PR gets a review; for a yes to the fourth alone, fix that part and start the round over. It answers with the word and one line of reason, which the author records as given.

The list is `always-review-paths.mjs`, held to this section by its test. Why these five: `docs/superpowers/specs/2026-12-29-issue-2213-skip-second-review.md`.

## PRs that skip CodeRabbit (#1648)

A PR is opened with `--label no-coderabbit` when every file it changes is Claude-facing prose or a spec, a Markdown file on this list:

- `.claude/rules/**/*.md`
- `.claude/skills/**/*.md`
- `.claude/agents/**/*.md`
- `.claude/CLAUDE.md`
- `packages/*/CLAUDE.md`
- `scripts/CLAUDE.md`
- `docs/superpowers/specs/*.md`

A skill's or agent's frontmatter is configuration, so such a file qualifies only while its frontmatter is unchanged, and a new or deleted one never does. Nothing else qualifies: not `.claude/settings.json`, a changelog fragment, website page, `README.md`, script or test. Never ask for a review on such a PR. The label goes on at `gh pr create`: it marks that no review is coming and keeps the PR out of the release notes. A spec pull request (`specs-and-plans.md`) needs no review beyond the one a spec gets anyway. Any other such PR's review is the `/code-review` at the level the table gives (`medium` for most prose, `xhigh` for a rule that pins a format) and the CLI round; nobody can approve it, so it merges with `--admin` as *Merging* in `pull-requests.md` beside the `issue-lead` skill says. The merge gate reads the files itself (`no-review-paths.mjs`, held to this list by its test; `hook-merge-gate.md`), so the label decides nothing there. If a later commit stops the PR qualifying, take the label off and comment `@coderabbitai review`.
