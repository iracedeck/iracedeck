# Release branches: merges in both directions, and protection

> **Issue:** [#2113](https://github.com/iracedeck/iracedeck/issues/2113) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Decisions

1. **One function names a branch merge:** `branchMergeKind(pull request)` answers `back-merge` (`release/*` into `master`), `sync` (`master` into `release/*`), `resolved-sync` (below) or nothing. It looks at both branches and at whether both are in this repository. The gate, `merge-pr.mjs`, `pr-rules.mjs` and the Merge gate check on GitHub all ask it.
2. **A sync is merged with a merge commit**, never squashed. Its checks must be green and the merge names the reviewed commit, as every merge does. It needs no CodeRabbit review: its head is `master` itself, and all of it was reviewed on the way there. That is the rare case, because the version numbers nearly always conflict. **A sync with conflicts resolved** comes from a branch in this repository with a fixed name, `sync/master-into-<x.y>`, which `branchMergeKind` answers as `resolved-sync`. It gets an ordinary review, since the resolution is new, and is merged with a merge commit too. The gate refuses to squash either kind.
3. **A back-merge as a pull request is refused**, with the way to do it: a local merge pushed over `trunk` from Niklas's PC. GitHub allows only squash merges into `master`, so a pull request can't carry one (#2011).
4. **The Merge gate check also judges pull requests into `release/*`.** An ordinary fix there needs what it needs on `master`. Three places name `master` alone today: `openPrs` and `judge` in `merge-gate-check.mjs`, and the workflow's push trigger.
5. **GitHub protects `release/*`:** changes through a pull request, the same required checks as `master`, no deletion and no force push, squash and merge commits allowed. The deploy key gets past it, since a release is pushed from a branch as well. Niklas turns it on, after decision 4 is on `master` and the trial under *Testing* has passed, or every pull request there would wait for a check that never comes.
6. **`release/3.12` gets its half too**, as a fix of its own: the workflow that signals the gate (`merge-gate-review.yml`), which GitHub takes from the pull request's branches, and the changed scripts and hooks, which a session there runs from its own checkout. The workflow that judges always runs `master`'s copy.
7. **Voice pack versions go to #2106:** the step that cuts a release branch raises every unreleased pack version on `master` to the next minor, so 3.13's clips never use a number 3.12 publishes. The next patch number is not enough: a 3.12.1 with new clips would take it. Its spec is amended.

## Sim boundary

None.

## Rejected

- **Telling people to use the right button.** `merge-pr.mjs` picks the method itself today, and picks squash.
- **Allowing merge commits on `master`.** One pull request per commit is what makes its history and the release notes readable.

## Out of scope

- The older release branches' content. The protection covers their names too.
- What the command guards read (#1897, #1910, #1949).

## Testing

- Each caller with both directions, a fork whose branch is called `release/x`, and an ordinary fix into a release branch.
- Before the rules are turned on, an agent opens a real sync and an ordinary fix into a throwaway `release/` branch, sees the check judge both, closes them unmerged and removes the branch.
- By hand: Niklas turns the rules on and sees a direct push refused.
