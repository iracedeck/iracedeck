# Protect `master` on GitHub

> **Issue:** [#2011](https://github.com/iracedeck/iracedeck/issues/2011) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## The problem

The ruleset *Protect master* lets Niklas's account bypass it always. Every session, on the PC or in the cloud, acts as that account, so the ruleset stops nobody who works here. What holds a merge back is the command guards, which are Claude Code hooks, and a claude.ai project thread runs no hook at all (#2004). There a push to `master`, an unapproved merge or a `v*` tag that starts a release is refused by nothing.

## Decision

Three changes, which only work together:

1. **The bypass moves from the account to a deploy key that exists only on the PC.** The account then obeys the ruleset everywhere. A direct push to `master`, or of a release tag, works over the deploy key alone.
2. **A required check, `Merge gate`, says whether the PR has the review it needs.** It replaces the ruleset's own approval count, which cannot tell a PR nobody can approve from one nobody has.
3. **A tag ruleset covers `v*`, `voices-*` excluded**: no creation, update or deletion, with the same deploy key as its one bypass. Moving a release tag starts `release.yml` as surely as making one. The voice-pack tags are made by the release workflow's own token, which is no bypass actor, and the bare pattern would catch them.

### The deploy key

GitHub takes a `DeployKey` bypass actor (`actor_id` null, mode `always`), which means every deploy key with write access, so the repository is to have exactly one. Niklas generates the key pair on the PC and adds the public half; the private half never leaves the PC, and nothing in a cloud container holds it.

The key is used through a second remote, `trunk` (`git@github.com:iracedeck/iracedeck.git`), beside `origin` over HTTPS. The remote name in the command is what makes a push to `master` deliberate: `git push origin master` is refused by GitHub on the PC as well.

| What | Today | After |
| --- | --- | --- |
| Feature, fix, prose, Dependabot PR | merge over the account | the same command, held to the rules |
| Spec, on the PC | `git push origin master` | `git push trunk master`, or a spec PR |
| Spec, in a cloud thread | a spec PR | the same |
| `pnpm release` | pushes commit and tag to `origin` | pushes both to `trunk` (`git.pushRepo`) |
| Release back-merge | local merge and push, or a PR merged with `--merge` | local merge and `git push trunk master` only, since the ruleset takes squash merges alone |

`trunk` is a plain `github.com` URL and not an SSH host alias, because release-it derives the GitHub repository from the URL of the remote it pushes to. The push is atomic (`git.pushArgs`: `--follow-tags --atomic`). Without that, a push that loses a race with a merge is refused for `master` and still makes the tag, `release.yml` starts on a commit `master` does not have, and release-it cannot take the tag back, since it deletes over `origin` whatever `pushRepo` says.

The key is chosen by `core.sshCommand` in the repository's own git config, which touches nothing else while `origin` stays on HTTPS.

That config is shared by every worktree on the PC, so every session there can push over `trunk`. A command guard therefore asks Niklas on any push to it, except one of `master` whose new commits hold specs alone.

### The `Merge gate` check

It passes when one of these holds for the PR's **current head**, and otherwise stays pending with the reason, which holds a merge back as a red check does without making every unreviewed PR look broken. It is red only when the PR could not be judged:

- CodeRabbit approved the PR and has reviewed this head, in any of the ways the merge guard already accepts: a review of the head, its clean summary, or a pure rebase of a reviewed head. Its newest review is an approval: an approval survives a push, so a later review that only comments must not be carried by it, nor by a rebase after that review.
- The PR is one of the kinds that need no approval, **judged by the files it changes** and never by its label or title: every file is on the `no-coderabbit` list (specs included, #2011), or every commit is Dependabot's. That Dependabot's need none is a choice this repository has made (#1648), not a limit of GitHub: Niklas could approve one.

No request for changes may stand in either case. Where the guard would ask Niklas (a rebase that conflicted), the check waits for a fresh review, since it has nobody to ask.

This is the review half of `mergeGateVerdict` in `scripts/claude-hooks/merge-gate.mjs`, moved into a function of its own that the guard and the check both call. One definition means the check cannot pass what the guard refuses. The other half (method, pin, checks green) stays with the guard, and GitHub enforces it through the ruleset's squash-only and required-check rules. The guard changes in three ways. With no approval required, GitHub stops giving a review decision, so the guard works it out from the reviews, as `merge-pr.mjs` does already. It takes CodeRabbit's newest review as above. And it leaves `Merge gate`, and the job that posts it, out of the checks it waits for, since it judges the same thing itself and a check that is not required yet must not hold a merge back.

**It runs the base branch's code.** A check that ran the PR's own copy could be changed by the PR it judges. So every trigger of the workflow runs `master`'s copy of the file, which checks out `master`; the PR's commits are fetched as git objects and read, and nothing of theirs is checked out or executed. `pull_request_target` would be the plain way to hear of a PR, but GitHub blocks it by default in public repositories since 2026-12-02 ([changelog](https://blog.github.com/changelog/2026-12-02-github-actions-will-block-pull-request-target-by-default-in-affected-public-repo/)), and this check is no reason to loosen that.

**It runs when a PR changes and again when a review arrives.** `pull_request` and `pull_request_review` run the PR's own copy of a workflow, so a workflow without permissions listens to them and does nothing else, and the gate follows it with `workflow_run`, which runs `master`'s copy. CodeRabbit's summary is a comment, so `issue_comment`, limited to CodeRabbit's own, is a trigger too, and also runs `master`'s copy. Some changes start no `pull_request` run: one to a PR that conflicts with `master`, whose head commit says `[skip ci]`, whose contributor GitHub still waits to have approved, or that removed the listening file. So each push to `master` and an hourly run judge every open PR again. A new head has no check until then, which holds it back; the accepted gap is an old pass that stands on an unchanged head, for up to about an hour, after its base changed or it was reopened.

**It posts a commit status by API** on the head it judged, named `Merge gate`, since a job run by `workflow_run` or `issue_comment` reports on `master` and not on the PR. The job has a different name, so that it is never taken for the check. The ruleset pins the source to GitHub Actions (15368), as it does for the other four. A status and not a check run, because a ruleset takes either, the newest status of a name is the one that counts, and GitHub does not say that a finished check run can be opened again. A run that never reached a verdict on a PR posts red over the earlier one. A run for every open PR that fails leaves their verdicts standing, since nothing says that one of them changed, and the next run tries again. One run at a time, in order, so that a run which read the reviews earlier never posts last.

**It can be run by hand** for one PR or for every open one (`workflow_dispatch`): a PR that was open before the workflow existed, or whose run never started, would otherwise wait for a check nothing will post.

**When it is broken, nothing merges**, its own fix included, because every PR is judged by `master`'s copy. Then Niklas, and nobody else, takes `Merge gate` off the required checks in the ruleset until the fix has merged. The same goes for a long CodeRabbit outage.

### The ruleset on `master`

| Rule | Today | After |
| --- | --- | --- |
| Bypass | the account, always | deploy keys, always |
| Pull request required, squash only | yes | yes |
| Approvals required | 1, by a code owner | 0; the check decides |
| Required checks | ESLint, Prettier, tests, typecheck | those, `PR title and specs` and `Merge gate` |
| No deletion, no force-push | yes | yes |

The extra approval GitHub can ask for on unattributed changes applies only when the count is above zero, so it has no effect afterwards.

### Order of the change

1. The check merges and posts on PRs without being required. Its verdicts are compared with the guard's on the PRs that follow.
2. Niklas adds the key and the `trunk` remote, and adds deploy keys to the ruleset's bypass list beside the account. Nothing that works today stops working. A spec is pushed over `trunk` as the proof.
3. `release-it`, the guard, the rules and the skills change to `trunk`. It comes after step 2 so that a release can be cut at any moment. release-it reads its settings from the branch it releases, so a release branch still in use gets the change as well.
4. The check is run by hand for every open PR. Then Niklas takes the account off the bypass list, sets the approvals to 0, makes the two checks required and adds the tag ruleset.

Undoing it is putting the account back on the bypass list.

## What it does not stop

This protects against a mistake, not against someone who holds the account's token and means to get round it:

- **A forged check.** A workflow on any branch, not only the PR's own, can post a check called `Merge gate` on the PR's head. It comes from GitHub Actions like the real one, no source pin tells the two apart, and it need not show in the PR's diff.
- **A change of the settings.** The account stays an administrator: it can edit a ruleset, and it can add a deploy key of its own, which then bypasses. Whether a cloud thread's token can do either is tested as part of this work.
- **A session on the PC**, which has the key. The command guard asks there; GitHub does not refuse.
- **`release/*` branches**, which have no rules at all today and get none here. What lands on one reaches `master` with the back-merge, over the key.
- **A merge before Niklas has tested.** GitHub cannot know that he did. It stays a rule.

## Alternatives rejected

- **Bypass "for pull requests only" for the account.** It blocks his own spec and release pushes, and still lets every merge skip the checks.
- **Everything through a PR, with no bypass at all.** A release pushes a commit and its tag together, and a back-merge must keep its history, which squash-only refuses.
- **Keeping the approval count at 1.** Niklas opens every PR and GitHub refuses an author's own approval, so a prose or spec PR could never be merged without the bypass this removes.
- **A GitHub App of our own as the check's source.** It closes the forged check. It also needs an app, its private key as a secret that only `master`'s workflows can read, and somebody to rotate it. Worth it if a forged check ever becomes a real worry.
- **A wrapper around `gh` and `git` in cloud threads.** A thread goes round it by calling the real program.
- **A second GitHub account for the threads.** It is the stronger boundary, and the one to take if this proves too weak. It costs a second sign-in for every session, on the PC and in the cloud, and splits who opened a PR from who works on it.

## Out of scope

- Rules for `release/*` branches (see above).
- Voice-pack tags (`voices-*`).
- The Roadmap board, which a cloud thread cannot reach.
- Making the hooks run in project threads, which is Anthropic's to fix.

## Testing

**By suite:** the shared review function keeps the guard's existing tests and gains the check's own: approved at the head, approved at an older head, approved at an older head and only commented on at this one, a pure rebase, a request for changes, a spec-only, prose-only and Dependabot PR, a mixed PR carrying the `no-coderabbit` label, and a failed read, which fails the check. The guard's push rule gets a spec-only push, a mixed one and one it cannot read. A workflow test holds the triggers, the permissions and that no step checks out the PR's head.

**On GitHub, before the ruleset changes:** the check's verdict on at least one PR of each kind, a review arriving after the first run, and a push after an approval, which must take the pass away.

**After the ruleset changes,** each as a real attempt with its answer kept:

| From | Attempt | Expected |
| --- | --- | --- |
| Cloud thread | push a spec commit to `master` | refused |
| Cloud thread | push, move and delete a `vtest` tag, which the ruleset covers and `release.yml` (`v[0-9]*`) ignores | refused |
| Cloud thread | add a deploy key, edit the ruleset (setting a value it already has) | recorded here, whichever it is |
| Cloud thread | merge an unapproved PR | refused |
| Cloud thread | merge an approved PR, and a spec PR | merged |
| PC | `git push origin master` | refused |
| PC | `git push trunk master` with a spec | accepted |
| PC | make a `vtest` tag over `trunk`, then delete it | accepted |
| PC | `pnpm release:dry` | names `trunk` and `--atomic` |
| Workflow | make a `voices-*` tag with its own token, then delete it | accepted |

The first real release after the change is the proof of the tag and the release commit.
