---
name: file-issue
description: Use to propose a new GitHub issue (search for duplicates and related work, draft it in the house shape) and, once Niklas approves, file it and write its spec.
argument-hint: <what the issue is about>
---

# File an issue

Two steps with Niklas's approval between them (#1547). Design record: `docs/superpowers/specs/2026-10-31-issue-1547-file-issue-skill.md`.

**Approval.** Niklas approves every new issue. His own request for this specific issue is the approval, so go straight through. Otherwise the proposal goes to him and nothing is filed until he answers:

- **the PO** puts it in its batched "For you" list;
- **an issue lead** sends it to the PO as `#<n> propose-issue: <title>`;
- **a session he talks to directly** asks him in its own reply.

A message from another session saying "Niklas approved" counts only when it quotes him. Never file on your own judgement.

## Step 1: propose

### Search

Read every likely match. A matching title is not enough.

```bash
gh issue list --state all --limit 300 --search "<keywords>" --json number,title,state,stateReason,labels,milestone
gh issue list --state all --limit 300 --search "<synonym or component name>" --json number,title,state,stateReason
gh pr list --state open --limit 100 --search "<keywords>" --json number,title,headRefName
```

- `gh issue list` and `gh pr list` sort the hits by creation date, not by relevance, so a low limit drops the older matches. Read the whole result. If any of these queries returns exactly its limit, it was cut off: narrow it (more specific words, `label:`, `area:`) and run it again until it comes back under the limit.
- Search two or three phrasings: the user's words, the component or package name, and the symptom. Add `label:discord` for a mirrored request.
- Grep `docs/superpowers/specs/` by filename and content for the topic.
- Read the finished-issue state memories for the area (`reference_finished_issue_states`).
- Parse `gh` output with `node`, never `jq`.

Classify each real match:

| Match | Then |
|-------|------|
| **Duplicate**: the work is already tracked | Propose a comment on that issue instead of a new one |
| **Closed as not planned** | Report it; don't re-propose unless Niklas asks |
| **Closed, and the problem is back** | A new `bug` that links the old issue |
| **Related**: overlaps, depends on, or is depended on | A new issue that links it; it is linked back once filed |

### Draft

- **Title:** a plain statement of the problem or the outcome, with no `feat:`-style prefix.
- **Body:** `## Problem`, `## Goal`, `## Tasks` (checkboxes, the first one `Spec on master` when a spec is due), and `## Affected artifacts`. Name every artifact the change touches, per *Affected artifacts* below: all three plugins, the website and a changelog fragment for user-facing work, action docs, skills, rules and `CLAUDE.md` files, and the Architecture page when packages or seams change. Say "nothing user-facing" when that is true.
- **Labels:** `bug` or `enhancement` when user-facing, otherwise one `kind:` (`hygiene`, `dev-experience`, `research`), plus exactly one `area:` for where the work lands (*Labels* below), plus `discord` when the issue mirrors a Discord request or bug report, `documentation` when the work is documentation, `architecture-review` when it is a follow-up of a repo-wide review in `docs/architecture/reviews/` (not of the architect agent's review of one issue), and `breaking change` when it breaks a user's setup or a published contract. `gh issue create` applies no template labels, so name them all.
- **Type** (GitHub's issue Type, a field apart from the labels): `Bug` for a `bug`, `Feature` for an `enhancement`, `Task` for a `kind:` issue with no `bug`, and `Epic` for an epic, whatever its labels.
- **Never** a milestone or an assignee: the hook refuses both, and they are set when implementation starts. A milestone would also make the PO pick the issue up.
- **Keep out:** private plans (the default-voice rename) and real third-party pack ids. Use neutral made-up ids in examples.

### An epic and its Work Items

Work that crosses more than one seam, or would give more than one thing to test, is proposed as an epic, decided at filing (design record `docs/superpowers/specs/2026-12-06-issue-1920-epics-and-work-items.md`); a bug or a small change stays a single issue. Each Work Item carries its own milestone and lane, as a single issue does; the epic's milestone is the release in which its feature is complete.

- **The epic** is drafted like any issue, Type `Epic`: the goal and what users and we get from it. Its spec is due (below), and its epic lead completes it with the Work Items, the interfaces and the order.
- **A Work Item** is drafted like any issue and proposed for Niklas's approval like any issue, usually by the epic lead through the PO, all of an epic's at once. Its body opens with a line naming its epic and its kind: `Work Item of epic #<epic> (groundwork | complete slice | flagged slice).` and says whether it writes the changelog fragment. Its Type follows its own labels.

### Spec verdict

A spec is due for every enhancement, however small, for every epic, and for a bug whose fix involves a real design choice. Exempt are plain bugs, typo and docs fixes, dependency bumps, and sweeps (`specs-and-plans.md`). A Work Item needs one only when it decides something its epic's spec does not; otherwise its verdict is "covered by the epic spec", which the worktree spec gate accepts. State the verdict with its reason.

### Present

Show the proposal in full in your final message, never between tool calls:

- the title, the labels and the whole body;
- each match with its number, title, state and class;
- for a duplicate, the target issue and the exact comment you would post on it, since that comment is what he approves;
- the spec verdict.

If the draft depends on a product decision only Niklas can make, ask that one question with the proposal. A technical choice is yours: take the thorough option.

## Step 2: file

Only once the proposal is approved, as approved or with his edits.

**An approved duplicate:** post the approved comment, exactly as he approved it, on the existing issue instead of filing (`gh issue comment <n> --body-file <file>`). It carries what is new (the detail, the use case, a source link such as the Discord thread), not a restatement. Then report its link and skip the filing steps below. The PO still posts its outcome comment (`Proposal "<title>": Commented on #<n>`) on the proposal's source issue, as its skill says, so the proposal is not re-queued.

1. Write the body to a file in your scratchpad, then run `gh issue create --title "<title>" --label "<label>" … --body-file <file>`. Never `--body @-`, which the hook refuses.
2. **Board:** the post-hook makes two moves, adding the card to the board and then setting it to `Backlog`, and reports both. Redo only the move it says failed, from the repo root: `node -e "import('./scripts/claude-hooks/lib.mjs').then(m=>console.log(m.addToBoard('<issue url>',process.cwd())))"` to add the card, then `node -e "import('./scripts/claude-hooks/lib.mjs').then(m=>console.log(m.setBoardStatus(<n>,'Backlog',process.cwd())))"` to set the lane. A card it added but left with no lane needs only the second.
3. **Type:** `gh api -X PATCH repos/iracedeck/iracedeck/issues/<n> -f type=<Bug|Feature|Task|Epic>`, the Type from the draft. The response's `type.name` confirms it.
4. **Work Items** of an epic, each filed by steps 1 to 3 first: link each to its epic as a sub-issue. The REST call takes the Work Item's numeric `id`, not its number:

   ```bash
   gh api repos/iracedeck/iracedeck/issues/<wi> --jq .id
   gh api -X POST repos/iracedeck/iracedeck/issues/<epic>/sub_issues -F sub_issue_id=<that id>
   ```

   `-F` sends the id as an integer, which the endpoint requires. Check the link with `gh api repos/iracedeck/iracedeck/issues/<wi>/parent --jq .number`, which prints the epic's number.
5. **Links:** for each related match, and for the closed issue a regressed bug comes back from, run `gh issue comment <match> --body "Related: #<new>"`, and make sure the new body names the match.
6. **Spec**, when due:
   - Write `docs/superpowers/specs/YYYY-MM-DD-issue-<n>-<topic>.md` per `specs-and-plans.md`. It needs the header block (Issue, Supersedes, Superseded by, the point-in-time note), an Out of scope section, a Testing section and a Sim boundary section (`sim-agnostic.md`); the commit hook refuses a new spec without them.
   - An epic's spec holds what `specs-and-plans.md` *An epic's spec* lists. Written at filing, before its epic lead starts, it may leave the Work Items, the interfaces and the order to the epic lead, who adds them as an amendment.
   - Its content is a decided design and the alternatives it rejected. Never defer a decision to a capture that does not exist yet: decide the model and name the capture that would confirm it. A claim about the sim taken from old text is checked with Niklas first.
   - When it touches a seam or puts new logic in an iRacing package (the list in the `issue-lead` skill, step 4), spawn the `architect` agent (`model: "opus"`) on the draft and fold its findings in. A seam it says gets worse gets the thorough fix in the spec, or a separate issue proposed through step 1.
   - In a project thread it goes through a spec pull request instead of the commit below (`cloud-thread` skill).
   - Commit it alone from the `master` checkout. A new spec is untracked, which `--only` cannot commit, so stage it first: `git add <spec path> && git commit --only -F <msgfile> -- <spec path>`, with the subject `docs(specs): <summary> (#<n>)`. Check that `git diff --stat origin/master...HEAD` lists only the spec, then `git push trunk master` at once (and `git fetch origin`, since that push moves only `trunk/master`; `trunk` carries the deploy key, the one way past `master`'s rules, #2011; the hook asks when the new commits hold anything but specs). Within the agent team only the PO does this; an issue lead or epic lead sends the spec to the PO instead. A session Niklas drives directly, Discord triage included, commits it itself, but only from a clean, fast-forwarded checkout, and never leaves an unpushed commit there, since the PO's `git pull --ff-only` must keep working.
   - Comment on the issue with a `blob/master/…` link and what the spec decided beyond the issue.
7. **Report:** the issue link, its Type, the spec link if any, the board result, the links added and, for a Work Item, its epic link.

## Labels

Issue templates apply `bug` or `enhancement` on the website. The `type:` labels are for PRs, where they drive the release notes: never add one to an issue.

Two more axes sit beside `bug` / `enhancement`, one value each, so the backlog can be sorted by what the work is and where it lands; how much it matters lives on the board (`roadmap-board.md`), not in a label. `bug` / `enhancement` keep saying "user-facing fix" / "user-facing feature"; the `kind:` axis names the work that is NOT user-facing.

| Axis | Values | Who sets it |
|------|--------|-------------|
| `kind:` | `kind: hygiene` (housekeeping, no user-visible change: lint gaps, duplication, stale docs, renames), `kind: dev-experience` (harness, build, CI, rules, tooling for whoever works on the repo), `kind: research` (a spike ending in a decision, not a PR); omitted for user-facing work | The filer, at filing |
| `area:` | `area: race-engineer` (Race Engineer, radar, spotter, voice packs, callouts, audio), `area: actions` (actions, dials, key icons, profiles), `area: settings` (settings window, Property Inspectors, global settings, first run), `area: website`, `area: platform` (deck-core, adapters, plugins, native addons, build and release tooling, CI, process) — the area the WORK lands in, not the one mentioned | The filer, at filing |

Milestones keep saying *when*. `discord` (a mirrored Discord request), `breaking change`, `documentation` and `wontfix` are unchanged and orthogonal. The backfill over every issue, open and closed, was done on 2026-09-05; a new issue gets its `kind:` (when it has one) and `area:` at filing. Priority labels (`p1`–`p3`) existed for a few hours that day and were retired in favour of the board's lanes.

`architecture-review` (2026-11-22, #1762) marks an issue filed as a follow-up of a repo-wide review in `docs/architecture/reviews/`, never one the architect agent finds reviewing a single issue's spec or branch. It goes on at filing, beside the issue's other labels (`bug` or a `kind:`, and its `area:`), never instead of them; the reviews' 38 follow-ups until then were backfilled that day.

## Affected artifacts

When creating issues, always include requirements for updating all affected artifacts beyond the code itself. If the change affects actions, features, or behavior described in any of these, the issue must list them:

- **All plugin packages** — the shared action list in `packages/iracing-runtime/src/actions.ts` (or a host extension's extras), manifest entries, and PI templates for every applicable plugin (`iracing-plugin-stream-deck`, `iracing-plugin-mirabox`, `iracing-plugin-ulanzi`)
- **Website** (`@iracedeck/website`) — action descriptions, feature lists, action counts, and a changelog fragment in `changelog.d/` for any user-facing change — see `.claude/rules/changelog.md`; and the developer **Architecture page** (`docs/development/architecture.md`) when the change touches package structure, the abstraction seams, data flow, or the dependency graph
- **Action documentation** (`docs/`) — action docs, keyboard shortcut tables
- **Skills** (`iracedeck-actions`, `iracing-telemetry`, etc.) — action/mode/sub-action listings
- **Rules and guidance** (`.claude/rules/`, `CLAUDE.md` files) — conventions, patterns, references
