# Epics and Work Items

> **Issue:** [#1920](https://github.com/iracedeck/iracedeck/issues/1920) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

#1814 (opt-in usage data) was one issue and one PR: 287 files, about 31,600 lines added, 143 commits, 8 CodeRabbit runs before the PR, 30 findings on the PR and an 18-step manual test. Nobody reviews that properly, one late finding holds the whole feature back, and the work ran as one long sequence when most of it could have run side by side. The rules had no way to split a feature: one issue was one worktree, one lead and one PR.

Decided with Niklas on 2026-12-06, over a shared draft that went through two models (below).

## Terms

Product terms first; GitHub's terms only where we mean GitHub's mechanics.

- **Epic**: the big goal a user gets, and why. On GitHub: an issue of the Type "Epic" (added to the organization on 2026-12-06), which has sub-issues.
- **Work Item (WI)**: one piece of an epic, worked, reviewed, tested and merged into master on its own. Any kind of work: a feature slice, a fix, a task. On GitHub: a sub-issue of the epic. The term is Atlassian's, chosen because it is not tied to one kind of issue.
- **Interface**: what one Work Item hands another: a data format, a schema, an event, an API. Agreed before the Work Items that share it start.
- **Feature flag**: a build-time switch (`platform-feature-flags.md`) that keeps an unfinished feature out of the shipped plugin while its Work Items land on master.

## Decision

### How an epic runs

1. **The PO starts an epic lead.** It needs no worktree of its own. It writes the epic spec on master: the goal, what the user and we get out of it, the proposed Work Items, the interfaces between them, the kind of each Work Item, which one makes the feature visible, and whether a flag is needed.
2. **Niklas approves the Work Items** through the PO before they are filed as sub-issues.
3. **Interfaces first.** The Work Items others build on merge first. After that the rest run in parallel.
4. **Each Work Item runs the pipeline single issues run today:** its own lead session, its own worktree `../ir-<wi>` cut from master, its own spec when it decides something the epic's spec does not, its own review, and a PR into master.
5. **Work Item leads report to the epic lead** and talk to each other through it. The epic lead reports to the PO; only the PO asks Niklas.
6. **The epic closes when its last Work Item merges.** If it used a flag, a clean-up Work Item that removes the flag follows in the next milestone.

### Every Work Item is one of three kinds

| Kind | Example | Hand test by Niklas | Changelog fragment |
| --- | --- | --- | --- |
| **Groundwork**: nothing a user can see | a schema, an event, a reader, an endpoint nothing calls yet | None: agents verify it (unit tests, the `qa` agent) | None |
| **Complete slice**: a user can see and use it on its own | a callout over an event that already exists | Once, on its own Test Sheet card | Its own, about what it adds |
| **Flagged slice**: part of something that only makes sense finished | the consent screens before collection works | Not alone: once, with the whole feature, when the flag turns on | None; the Work Item that turns the flag on writes the feature's one fragment |

### Rules

1. **The epic holds the big goal; each Work Item holds its own piece.** The epic's spec is the high-level one; a Work Item's spec covers only its own design.
2. **Design the shared parts for any consumer.** A Work Item others build on (a data model, a format, an API) is designed as a contract, the way a public API is, not shaped by the first screen or callout that needs it.
3. **A Work Item has one concern:** one seam or one surface. Size is judged by the concern, never by a line count.
4. **Parallel by default.** A Work Item waits on another only for an interface that is not settled yet, and settling it comes first.
5. **Every merge leaves master releasable.** The three kinds guarantee it: groundwork changes nothing a user sees, a complete slice is finished, and a flagged slice is switched off.
6. **One hand test per thing a user can see.** Groundwork is verified by agents; flagged slices are tested together when the flag turns on. Clips and icons are still approved when they are made.
7. **Only a Work Item a user can see writes a changelog fragment.** Groundwork and flagged slices never touch `changelog.d/`, so Work Items running in parallel never edit the same fragment.
8. **A flag is the exception.** Used only when the feature cannot ship in pieces. The epic spec names it, and a clean-up Work Item removes it after the release that turns it on.
9. **Milestones and the board:** Work Items carry their own milestones and lanes, as single issues do today. The epic's milestone is the release in which its feature is complete.
10. **When to make an epic: at filing.** When the work crosses more than one seam, or would give more than one thing to test. Bugs and small changes stay single issues.
11. **Follow-ups found during an epic** become Work Items of that epic when they belong to its goal. The rest go to a later epic or stay single issues.
12. **An epic is an issue of the Type "Epic"**, beside Bug, Feature and Task, with its Work Items linked as sub-issues.
13. **Every epic has an epic lead,** even when its Work Items run one after another: someone holds the order, the interfaces, the flag and who writes the fragment.
14. **Every running session counts toward the PO's cap,** epic leads and Work Item leads alike. The cap defaults to 4 (it was 3, counting issue leads only).

### Worked example: #1814 as it should have gone

The epic "Opt-in usage data". Its spec: the questions the data must answer, the privacy promises, the Work Items below, and a flag that keeps all of it off until the last one.

- **WI 1, data model and report format** (groundwork). The reports we want, the BigQuery tables and views, retention and erasure. It hands over the report format, the contract everything else builds on. Merges first.
- **WI 2, ingest endpoint and its deploy** (groundwork). Checks requests against the format, writes to BigQuery, keeps no addresses. Live, but nothing sends to it yet.
- **WI 3, collection in the plugin** (flagged). The counters, the session notes, the daily send. With the flag off it collects nothing.
- **WI 4, consent and transparency** (flagged). The settings card, the ask card, the viewer, the Privacy page.
- **WI 5, turn it on** (complete slice). Turns the flag on and writes the fragment: Niklas's one hand test, of the whole feature.
- **WI 6, remove the flag**, in the next milestone.

WI 2, 3 and 4 run at the same time once WI 1 has merged, and each is a PR a reviewer can read in one sitting.

## Alternatives rejected

- **An epic branch that collects the Work Items** (the first draft). Work Items would PR into a long-lived `epic/<n>-…` branch in the epic lead's worktree, the epic would be tested there as a whole and merge into master once, and the epic lead would own the changelog. Rejected by Niklas: every Work Item would be tested on its own and again on the branch, and the point is to get Work Items into master as standalone pieces. It also needed a long-lived branch kept current with master, a merge style for it, CodeRabbit on PRs into a non-default branch, a board lane for "merged but not on master", and an epic-branch case in the worktree, spec, merge and board hooks. The trunk model needs none of these.
- **Sizing Work Items by line count.** Rejected by Niklas: a number leads to odd cuts. The concern (one seam or one surface) is the measure.
- **Sub-issues that ship behind a flag by default.** A flag adds code paths and a clean-up, so it is the exception, used only when a feature cannot ship in pieces; groundwork and complete slices need none.
- **No epic lead for a small epic whose Work Items run in sequence.** Rejected: the coordination (order, interfaces, flag, fragment) is needed whatever the epic's size.
- **A cap that counts epics only.** Rejected: every session costs the same, so every session counts.

## Out of scope

- **The epic's own card on the Roadmap board**: whether it follows its Work Items' lanes or only the Work Items are on the board. Left open by Niklas; until it is decided, the epic's card follows the board's existing hooks like any issue.
- **Applying the model to 3.11.0's open issues** (#943 + #1756, #623, #1864, #1863, #1742, #1794): the PO proposes those splits separately, each filing approved by Niklas.
- **#1814 itself**: too far along to split; PR #1918 merges as it is, and its follow-ups are linked to it as sub-issues, each a single issue.
- Any change to branches, merges, CodeRabbit or the board's lanes: the trunk model keeps them as they are.

## Testing

- `scripts/claude-rules-frontmatter.test.mjs` and `scripts/claude-on-demand-load.test.mjs` stay green: the always-loaded rules stay under their budget after the edits.
- The spec gate on `git worktree add` gets unit tests: a Work Item whose epic has a spec on `origin/master` passes without a spec of its own; a Work Item with neither is asked on, as today.
- The issue's `qa` agent runs the gate for real (dev tooling, #1532): a live `git worktree add` for a test Work Item in a Claude Code session, with the hook firing.
- The first epic filed under these rules is the end-to-end check: the epic lead's spec, the Work Item filing with sub-issue links and the Epic Type, the cap counting every session, and only user-visible Work Items writing fragments.
