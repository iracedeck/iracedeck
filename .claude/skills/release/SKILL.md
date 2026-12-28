---
name: release
description: Use when cutting a release, back-merging a release branch into master, or syncing master and a release branch. Holds the facts that are easy to get wrong, and the steps nothing automates.
---

# Releases and release branches

## Back-merging a release branch

A release branch (e.g. `release/1.21`) collects fixes through its own PRs, then is merged **back into `master`** so master picks them up. Unlike a feature PR, this is a **regular merge, never a squash** — squashing would flatten the release branch's whole history into one commit and re-introduce its entire diff, breaking the next sync. Do it locally, on Niklas's PC, since `master`'s rules refuse a merge commit from a PR and let only the deploy key behind the `trunk` remote push one (#2011). The push hook asks him, as the merge brings code:

```bash
git checkout master
git fetch origin
git merge --no-ff origin/release/<x.y>     # regular merge; resolve conflicts (usually version strings only)
pnpm install && pnpm build && pnpm test   # verify the merge result before pushing
git push trunk master
```

What to get right:

- **Version conflicts resolve in master's favour.** The release branch carries its release version (e.g. `1.21.0-rc.1`) while master is on the next dev version (e.g. `1.22.0-dev.0`), so every `package.json` / `manifest.json` conflict is version-only — keep master's. Strip the conflict markers **in place** (don't `git checkout --ours` the whole file) so any non-version content the release branch added stays merged.
- **Closing keywords must reach the default branch to auto-close issues.** A PR merged into `release/<x.y>` does **not** auto-close its `Fixes #N` issue — GitHub only honours closing keywords on merges into the **default branch** (`master`). So when back-merging, put `Closes #<issue>` (one per issue arriving on master through this merge) in the **merge commit message**. Otherwise close those issues manually after pushing.
- **Fragment deletions arrive with the dated section.** The release branch's stable bump folded every fragment it held into `## <x.y.z>` and deleted them — its own fixes' and those inherited from `master` at the branch point, which did ship in that release — so the back-merge brings `master` the dated section plus those deletions. Fragments added on `master` after the branch point are not on the release side and survive as `master`'s next version (as `## Unreleased` while `master` still names the released version, #1398), and since `master`'s `changelog.mdx` does not change between releases the dated section lands cleanly. The one conflict is **modify/delete**: a fragment edited on `master` after the branch point and folded on the release branch. Resolve it by deleting the fragment (`git rm`), carrying the edit into the dated section if it matters — keeping it would ship the bullet twice. A cherry-picked fix leaves the same shape without a conflict, and the composer refuses a fragment whose bullet repeats a dated one, so the build names the fragment to delete.
- **Screenshot conflicts take one side whole.** In `packages/website/src/assets/settings-window/`, the side whose `capture.json` version is higher wins: take its whole folder, never mix files.
- **Do not delete the release branch on back-merge.** It stays alive to cut the actual release; the back-merge only forwards its commits to master.

## Syncing `master` into a release branch

Rare, since a release branch takes its own fixes. It is a pull request from `master` into `release/<x.y>`, merged with a **merge commit** (#2113): `node scripts/merge-pr.mjs <pr>` picks that itself, and the gate refuses a squash. It needs green checks and no review, because `master` was reviewed on the way there; never ask CodeRabbit for one.

Nearly always it needs a branch of its own, with this exact name, which is how the gate knows it. Either something conflicts, or git silently takes `master`'s version numbers: it does that without a conflict while the release branch has not changed its own since it was cut, and the *PR title and specs* check then refuses the pull request.

```bash
git fetch origin
git switch -c sync/master-into-<x.y> origin/release/<x.y>
git merge --no-ff --no-commit origin/master
# resolve the conflicts, and give every version file the release branch's version back, conflict or not
git diff --cached -G'"[Vv]ersion": ' --stat -- '*package.json' '*manifest.json'
git commit
pnpm install && pnpm build && pnpm test
git push -u origin sync/master-into-<x.y>
```

Its pull request into `release/<x.y>` gets an ordinary CodeRabbit review, since the resolution is new, and is merged the same way. After a later push ask `@coderabbitai full review`: the gate takes only a review of the head itself there. If CodeRabbit refuses it for having too many files, Niklas pushes the merge over `trunk` himself, as for a back-merge; no gate is loosened for it.

A merge of one release branch into another is made the same way on `sync/<from>-into-<to>`, such as `sync/3.12-into-3.13`, conflicts or not: GitHub deletes the branch of a merged pull request, so the release branch itself is never the one opened, and the gate refuses it.

A pull request from `master` itself is refused once the release branch has moved, or when it was given another base, since GitHub runs no new tests for either. Close it and open a new one.

## Releasing

The procedure lives in `README.md` under **Releasing** (release-it via `pnpm release`, the `v*` tag push that runs `release.yml`). Facts about it that are easy to get wrong:

- **The release is pushed over `trunk`** (#2011): `.release-it.json` sends the branch and the tag there in one atomic push, with the deploy key that GitHub's rules on `master` and the `v*` tags let through, so it runs only on Niklas's PC. When `master` moved meanwhile the push takes neither, and release-it undoes its commit and tag. A release branch cut before that setting needs it added first.
- **A stable bump folds the changelog fragments** (#1386). The `before:bump` hook (`scripts/release-hooks.mjs`, `scripts/lib/changelog-fold.mjs`) composes every fragment in `changelog.d/` into a `## X.Y.Z` section of `changelog.mdx` dated today, deletes the fragments and stages both in the `chore(release)` commit. It validates everything before writing — a malformed or uncommitted fragment aborts the release with a clean tree — and `pnpm release:dry` prints the section it would write. A pre-release skips the fold, so an `-rc` build shows the fragments as the Unreleased release; a stable version with no fragments gets no section. Fragments merged before the next version bump compose as `## Unreleased` and fold into the next stable release (#1398).
- **A stable bump captures the Settings-window screenshots** (#1536): the `after:bump` hook (`scripts/release-capture.mjs`) builds the plugin and captures into the `chore(release)` commit. It needs a Chromium browser, the native toolchain and `IRACEDECK_DEV_VOICES` unset; see `website-screenshots.md`.
- **Voice packs are published by the tag workflow, never by hand** (#1116), and only by a final version's tag (#2106), each verified against its committed catalog entry and pack record; a pack shipped between releases is sealed and published from `master` without deploying it, and every website deploy refuses a catalog that names a live pack lower or drops one (#1613). Mechanics: `voice-pack-releases.md`, which loads with the workflows, the release and voice-pack scripts and the catalog.
- **Closing the loop on the board (2026-09-05).** After the `v*` tag run has published a non-pre-release release, close that version's milestone and move every card of the milestone from `Testing` to `Done` on the Roadmap project (the lane meanings are in `roadmap-board.md`), with `setBoardStatus(<n>,'Done',process.cwd())`, which takes a card into `Done` from `Testing` only (#1574). Until this is automated in the release hooks it is a manual step of the release, done by whoever cuts it; a card left in `Testing` after its release is stale, not shipped-twice.
