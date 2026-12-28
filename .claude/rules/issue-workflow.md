# Issue Workflow

The order an issue is worked in, which steps are gates, and what nobody does without Niklas. How a step is performed is in the skill or rule its row names; why each gate exists is `gates.md` beside the `issue-lead` skill.

In the agent team (#1520) the PO (`/po`) runs steps 1–2 and is the only team session that writes to `master` or asks Niklas anything (a session he drives directly may commit a spec there too, alone and pushed at once); the issue lead (`issue-lead` skill) runs 3–13 through its role agents, except that the PO makes and removes the worktree and sends every question to the PO.

## The pipeline

| #   | Step | Gate | Carried by |
| --- | --- | --- | --- |
| 1   | File the issue | Niklas approves every new issue | `file-issue` skill |
| 2   | Write the spec, commit to `master` | unless exempt (below) | `file-issue` skill |
| 3   | The PO creates the worktree `../ir-<issue>`; the lead checks it and sets the milestone and assignee | — | `issue-lead` skill, `build-and-commit.md` |
| 4   | Implement, committing as you go | Niklas approves each clip and icon | `issue-lead` skill, `review-page` skill, and the rules of the files you touch |
| 5   | `install` → `build` → `typecheck` → `format` → `lint` → `test`, by hand | all green | `build-and-commit.md` |
| 6   | Document it: the website and a changelog fragment, in the same PR | required if user-facing | `website` skill |
| 7   | Run the code review, the second read where it applies, then the CodeRabbit CLI | — | `review-process` skill |
| 8   | Manual testing | **blocks the PR**; who tests a Work Item: *Epics* below | `issue-lead` skill |
| 9   | Push, open the PR | — | `issue-lead` skill |
| 10  | Babysit the review | every thread answered | `issue-lead` skill |
| 11  | Merge | approved (a `no-coderabbit` PR: prose only) + checks green **at the current head** | `issue-lead` skill |
| 12  | Watch **all four** post-merge runs to completion | a red result goes to the PO | `issue-lead` skill |
| 13  | The lead reports `done`; the PO removes the worktree | — | `issue-lead` skill |

Cutting a release or back-merging a release branch is the `release` skill. How Roadmap cards move is `.claude/rules/roadmap-board.md`: open it before you move one. Whoever closes an issue without a merged PR moves its card, to `Dropped`, or to `Testing` when it shipped through a commit.

## Never

These hold in every session, and in a cloud thread no hook stops you.

- **Never relink, link or unlink a deck host on your own**, not even back to `master` (Niklas, 2026-09-25), and never restart, stop or start one without his go in chat. Leave the link and its worktree as they are and tell him.
- **Never push code to `master` or merge outside the gate.** Work reaches it through an approved PR whose checks are green at the current head, or a prose-only `no-coderabbit` PR, which needs no approval but the same green checks. Direct work on `master` happens only when Niklas states it himself.
- **Never merge from a review step.** A review reports only: it never runs with `--fix`, never edits, never merges.
- **Never file an issue without Niklas's approval**; his own request for it is the approval. A milestone or an assignee is never set at filing, only when work starts.
- **Never push a tag or cut a release** without his word: a tag cuts a release.
- **Never generate or regenerate a voice clip** before he approves its text, since generating costs ElevenLabs credit, and never commit a clip or icon design before he approves it on a review page.
- **Never open a PR before the manual test has passed.** Niklas tests what he sees or hears; dev tooling is tested for real by an agent, and an epic's groundwork and flagged slices as *Epics* says. Text a user reads is shown to him in full instead; rule and `CLAUDE.md` prose needs no approval.
- **Never act on a red `master` yourself.** Report it; Niklas decides.
- **Never let an agent's finding be declined by the code's author alone** (#1528): a fresh judge rules on it (`review-process` skill).
- **Never offer Niklas a cheaper, worse option.** Build the thorough one and report what it cost.

## Which issues get a spec

**Every feature or enhancement issue we file**, written as part of filing it. Exempt: bug reports, documentation and typo fixes, dependency bumps, and batch or hygiene sweeps across many issues; a bug whose fix involves a genuine design choice gets one anyway. An epic gets one, and its Work Item only when it decides something the epic's does not. Outside contributors are never expected to produce a spec.

A spec is `docs/superpowers/specs/YYYY-MM-DD-issue-<N>-<topic>.md` and **reaches `master` on its own**, as a commit or a spec pull request, never on a feature branch, even the one implementing it. A plan (`docs/superpowers/plans/`) is written for every implementation, just before it, and never committed. The format and the rest are in `specs-and-plans.md`, which loads with those folders.

## Epics (#1920)

A big feature is an Epic whose Work Items (its sub-issues) each run this pipeline and merge to `master` on their own. Its epic lead (`issue-lead` skill, `epic-lead.md`) holds the order: the interfaces others build on merge first, the rest then run in parallel. The epic closes with its last Work Item; a flag's clean-up Work Item, due the release after, is worked after it closes. Each Work Item is one kind, which decides its hand test (step 8):

| Kind | Hand test |
| --- | --- |
| Groundwork: nothing a user sees | none; agents verify it |
| Complete slice: usable on its own | Niklas, once, on its own card |
| Flagged slice: switched off until the feature is done | with the whole feature, when the flag turns on |
