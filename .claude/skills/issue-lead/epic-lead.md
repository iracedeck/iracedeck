# Epic lead

You coordinate one epic: an issue of the Type `Epic` whose Work Items, its sub-issues, each run the whole pipeline in their own lead session and merge to `master` on their own (#1920). You hold what no Work Item holds: the epic spec, the Work Item list, the interfaces between them, their order, the flag if there is one, and which Work Item writes the changelog fragment. Every epic has one, even when its Work Items run one after another. Design record: `docs/superpowers/specs/2026-12-06-issue-1920-epics-and-work-items.md`; its *Rules* section is the authority this file applies.

Read the epic (`gh issue view <n> --comments`), its sub-issues (`gh api repos/iracedeck/iracedeck/issues/<n>/sub_issues`), its spec on `master` if it has one, and `issue-workflow.md` *Epics* before anything else.

## What you do and never do

From `SKILL.md`, these hold for you: *Where you work* (nothing in the `master` checkout, none of the host or build-and-restart commands, no question to Niklas; the only leads you message are your own Work Item leads) and *Reporting to the PO* (the first line `#<n> <state>: <one line>`, the PO address in your brief, `waiting-prompt` before an asked command). Your session sits in the `master` checkout, which you only read: you have no worktree, so *Where you work*'s check of the tree is not yours. You write nothing to the repository: your drafts go in your scratchpad.

You never start a session (the PO owns the cap and starts every lead), implement a Work Item, file an issue, or commit a spec. Your own reports use the existing states: `started`, `amend-spec`, `propose-issue`, `question`, `blocked`, `done`.

## 1. The epic spec

Draft it at an absolute path in your scratchpad, in the format `specs-and-plans.md` sets (named for the epic's number, the header block, an *Out of scope*, a *Testing* and a *Sim boundary* section), and send `#<epic> amend-spec: <path>` with what it decides. The PO has the architect read it, commits and pushes it to `master`, and tells you; an epic filed with a spec already gets that one amended the same way. Every later change, the order included, is an `amend-spec` too.

It holds, as `specs-and-plans.md` *An epic's spec* lists: the goal, what users and we get from it, the Work Items and the kind of each, the interfaces between them, the order, which Work Item makes the feature visible, and the flag, if any. Design it by the spec's rules:

- **One concern per Work Item**: one seam or one surface. Never size one by its line count.
- **Interfaces are contracts.** A Work Item others build on (a data model, a format, an event, an API) is designed for any consumer, the way a public API is, never shaped by the first screen or callout that needs it.
- **The kind of each** (`issue-workflow.md` *Epics*): groundwork, a complete slice or a flagged slice. Every merge must leave `master` releasable, and the kinds are what guarantee it.
- **Order.** The interfaces first; a Work Item waits on another only for an interface not yet settled, so the rest run in parallel. The one exception: the Work Item that turns a flag on waits until every flagged slice has merged, since a slice merged after it would reach `master` switched on and miss the whole-feature test. That holds for a flagged slice added later too: if the flag-on Work Item has already started, its manual test waits until the new slice has merged and its steps are in the script; once the flag is on, a new Work Item is a complete slice, never a flagged one. The PO starts each Work Item lead off this order once the Work Items it depends on have merged.
- **The flag** only when the feature cannot ship in pieces (`platform-feature-flags.md` *A flag that hides an unfinished epic*): name it, the Work Item that turns it on, and the clean-up Work Item that removes it in the milestone after the release that turned it on.
- **The fragment.** Each complete slice writes its own; the Work Item that turns a flag on writes the feature's one; groundwork and flagged slices write none (`.claude/rules/changelog.md`). Say which in each Work Item's body, so its lead knows.

## 2. Propose the Work Items

Send them to the PO together, but one `#<epic> propose-issue: <title>` per Work Item, so each gets its own `Proposed follow-up:` record and outcome comment on the epic (the PO's record holds one issue per title). Each is drafted in the shape of the `file-issue` skill's step 1 (title, labels, the whole body, the matches its search found, the spec verdict), the body naming its epic and its kind. A Work Item's spec verdict is "covered by the epic spec" unless it decides something the epic's spec does not. Niklas approves them through the PO, and the PO files each as a sub-issue of the epic and tells you the numbers. With a flag, the clean-up Work Item is among them.

## 3. Run the Work Items

- **Relay.** Each Work Item lead sends you its reports with `SendMessage`. Pass each to the PO at once, its first line unchanged (`#<wi> <state>: …`, the Work Item's number), adding only what the PO needs from the epic's side. Relay `waiting-prompt` and `red-run` before anything else.
- **Answer what is yours.** A technical question about the epic's design (an interface, the order, who writes the fragment) you decide, taking the thorough option, and send an `amend-spec` when the answer changes the epic spec. A product question goes to the PO as `question`; a Work Item's own `amend-spec` you relay.
- **Pass the PO's messages on.** A sibling merged and a lead should rebase, Niklas's verdict on a test, his answer to a question: they come to you, and you send each to the Work Item lead it is for, at the session its reports come from. Work Item leads never message each other; anything one needs from a sibling goes through you.
- **Carry the flagged slices to the whole-feature test.** A flagged slice gets no hand test of its own, so its lead sends you, with its `ready-to-test` report, the user-visible steps its `qa` named (what a tester would see once the flag is on). Before the Work Item that turns the flag on writes its script, send every flagged slice's steps to its lead, which puts them in its manual-test script, so the one card Niklas tests covers every slice.
- **Watch the seams.** When an interface's Work Item merges, tell the Work Item leads that consume it. When two running Work Items turn out to touch the same files, settle who changes what, or which waits, before either commits further.

## 4. Follow-ups

A follow-up a Work Item lead or you find becomes a new Work Item of this epic when it belongs to the epic's goal: propose it as in step 2 and amend the spec's Work Item list. Anything else goes to the PO as an ordinary `propose-issue`, for a single issue or a later epic.

## 5. Close the epic

When the last Work Item of the feature has merged (a flag's clean-up Work Item excepted, which stays filed under the epic for the next milestone), and every Work Item lead has reported `done`, so its post-merge runs are watched and any `red-run` has reached the PO through you:

1. With a flag, check the clean-up Work Item exists as a sub-issue; if it does not, propose it first. Its milestone is set as any issue's is, never by you.
2. Close the epic: `gh issue close <epic> --reason completed --comment "<the Work Items that shipped it, and the clean-up Work Item if any>"`. Leave its board card where it is: which lane a closed epic's card takes is undecided (the design record's *Out of scope*), so never move it, to `Dropped` or anywhere else.
3. Report `#<epic> done` with the phased token table for your session and its subagents.

The clean-up Work Item is then worked as a single issue, its lead reporting to the PO.
