# Pull requests and merging

Beside the `issue-lead` skill; the `cloud-thread` skill points here too. This file owns the merge mechanics, the `--admin` exception included.

## Pull Requests

- When creating a PR, use the PR template at `.github/pull_request_template.md` as the body structure.
- Fill in all sections: Related Issue, What changed?, How to test, and Checklist.
- Mark checklist items as complete (`[x]`) or incomplete (`[ ]`) as appropriate.
- Use `N/A` for sections that don't apply (e.g., "Related Issue" for infra work with no issue).
- Build, test, and lint checks are handled by CI — they are not in the PR checklist.

## Labels

PR labels are used to categorize entries in GitHub's auto-generated release notes. A `pr-labeler` workflow automatically applies `type:` labels based on the conventional commit prefix in the PR title; the prefixes and their labels are in `.github/workflows/pr-labeler.yml`.

The labeler runs when a PR is opened or its title is edited. If you change the PR title prefix, the new label is added (but the old one is not removed — remove it manually if needed).

Release notes categories are configured in `.github/release.yml`.

One more PR label is set by hand, at `gh pr create`: `no-coderabbit`, on a PR whose every file is Claude-facing prose, which gets no CodeRabbit review and stays out of the release notes (`review-process` skill).

## Merging

- Feature/fix PRs are **squash-merged** into their target branch via `gh pr merge --squash` — one commit per PR. This is the default for `master` and every other branch (`release/*` / integration branches included). The PR **title** becomes the squashed commit's message, so title discipline matters doubly (the form is in `build-and-commit.md`).
- **Merges between `master` and a release branch are NOT squashed**: that would collapse the other branch's whole history into one commit and re-introduce its entire diff, causing avoidable conflicts on the next one. A back-merge into `master` is never a pull request, since GitHub takes squash merges alone there (#2011): it is a local `git merge` pushed over `trunk`. A sync of `master` into a release branch is a pull request merged with `--merge`, which `scripts/merge-pr.mjs` picks itself, and the merge gate refuses any other method (#2113). Both are in the `release` skill.
- Merging is performed manually or by automation, or by the agent driving the work once CodeRabbit has approved and every check is green at the current head (#1044; after a small fix, `@coderabbitai approve` will do: `review-process` skill, #2213) — but **never by a Claude review step**. Reviewing and merging stay separate hands. The one exception to the approval: a `no-coderabbit` PR (`review-process` skill, *PRs that skip CodeRabbit*) has no approver, so it merges with `gh pr merge <pr> --squash --admin --match-head-commit <head>` once every check is green, as does a Dependabot PR whose every commit is Dependabot's. A branch-to-branch merge never takes this path, whatever its files; the merge hook lets `--admin` through for those alone and asks Niklas or refuses otherwise.

## Post-merge worktree cleanup

After a PR is merged, the related worktree **must** be deleted, unless a deck host links into it. The lead leaves it in place and reports `done` (step 13 of the `issue-lead` skill); the PO removes it once that session is closed (*Removing a finished worktree* in the `po` skill). A session with no PO that sits outside the tree runs `git worktree remove ../ir-<issue>` itself and checks that it no longer appears in `git worktree list`.
