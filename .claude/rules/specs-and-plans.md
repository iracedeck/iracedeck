---
paths:
  - "docs/superpowers/**"
---

# Design Specs & Implementation Plans (#621)

Two artifacts come out of the brainstorming/planning workflow, and they have opposite lifetimes. Getting them mixed up is what #621 was filed about.

| Artifact | Lives at | Committed? | Lifetime |
| --- | --- | --- | --- |
| **Spec** — the design decision | `docs/superpowers/specs/YYYY-MM-DD-issue-<N>-<topic>.md` | Yes — **to `master`, always** | Durable. Cited by rules, `CLAUDE.md` files, and source comments. |
| **Plan** — the route through the code | `docs/superpowers/plans/` | **Never** — gitignored | Expires when the PR merges. |

A spec ages well because it records a *decision*; a plan ages badly because it records a *route through a tree that has since moved*. Full reasoning and the rejected alternatives: `docs/superpowers/specs/2026-08-25-issue-621-process-docs-policy.md`, which is also the worked example of the format below.

## Which issues get a spec

**Every feature or enhancement issue we file.** Write it as part of filing the issue, not later.

Exempt: bug reports, documentation/typo fixes, dependency bumps, and batch or hygiene sweeps across many issues. A bug whose fix involves a genuine design choice gets one anyway.

**An epic's spec** (#1920) holds the goal, what users and we get from it, the Work Items and the kind of each, the interfaces between them, which one makes the feature visible, and the flag, if any. A Work Item gets a spec of its own only when it decides something the epic's does not, and covers only its own design; otherwise the epic's spec covers it, and the worktree spec gate accepts that.

This is required for **maintainer-authored** work. Outside contributors are never expected to produce a spec — don't ask for one in a review, and don't hold a PR on its absence. That is why this policy lives here and in `CLAUDE.md` rather than in a contributing guide.

## Order of operations

```text
file the issue  ->  get its number  ->  write the spec named with it
                ->  commit to master ->  link the spec from the issue
```

The link goes in the body or in a comment — a comment is the better place when it also says what the spec decided beyond the issue's text (#1187 is the pattern). It is a `blob/master/…` link, not a permalink: the spec is meant to be read at its current state, and a pinned sha would freeze a document that is edited freely until the work ships.

The **issue** carries what and why: problem, goal, tasks, affected artifacts. The **spec** carries how and why-this-way: approaches weighed, alternatives rejected, load-bearing constraints. The issue links the spec; the spec does not restate the issue.

## Naming

`YYYY-MM-DD-issue-<N>-<topic>.md` — the issue number is **mandatory**, and there is no `-design` suffix (the file is in `specs/`; the redundancy is what produced `2026-07-12-icon-redesign-design.md`).

The date leads because it is a sort key that never needs a migration — leading with the issue number sorts wrongly as a string (`issue-1007` before `issue-183`), and zero-padding to fix that breaks past #10000, which is reachable here since GitHub shares one number space between issues and PRs.

The date is the only metadata in the filename. Anything git or GitHub already knows — author, amendment history, whether it shipped — stays out of both the name and the header.

A spec covering several issues is named for the primary one and lists the rest in its header.

**Names before #621 vary** (only 10 of the 43 then-existing specs carried an issue number, and four suffix conventions coexisted). They were deliberately left alone: renaming breaks published `blob/master/...` permalinks in issue bodies and the spec paths cited from source comments. The convention is forward-only.

## Header

```markdown
> **Issue:** [#1035](https://github.com/iracedeck/iracedeck/issues/1035) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.
```

**There is no `Status:` field, deliberately.** Whether the work shipped is already tracked by the issue being open, closed, or closed as not planned — and a status field nobody remembers to update is worse than none, because it asserts something false. `Supersedes:` / `Superseded by:` are the only hand-maintained fields, and both are one-time edits.

## Required sections

Beyond the header block, three sections are checked when a commit adds a spec (#1193, #2077):

- **Out of scope** (or `Non-goals`) — what the decision deliberately does not cover.
- **Testing** (or `Verification`) — how the thing is proven, by hand as well as by suite.
- **Sim boundary** — what is sim-neutral and in which package, what is iRacing-only, and why (`sim-agnostic.md`). One line when it touches no sim.

The heading must **be** the section's name, not mention it: `## Testing & verification` passes, `## Test position` does not (#1391). The first two had faded to 17 % and 70 % of specs before they were checked. **Forward-only**: amending an existing spec is untouched and nothing is backfilled. The accepted spellings and the grammar the hook reads are in `spec-sections.md`, which loads with the specs and the hook scripts.

## Specs commit to `master`, and never inside a feature branch

A spec goes to `master` as its own `docs(specs): … (#N)` commit — both when first written and whenever it is amended during implementation. Never commit one on a feature branch, even the branch implementing it.

Three reasons: a spec on a `release/*` branch reaches `master` weeks late via back-merge; a spec on an abandoned branch is lost with it; and a file that only ever changes on one branch can never conflict. `b4945e2a` (the #1035 spec) is the pattern.

On Niklas's PC the push is `git push trunk master`: GitHub lets nothing but the deploy key behind that remote push to `master` (#2011). Follow it with `git fetch origin`: only `trunk/master` moved.

**A spec pull request (#2011)** is the same thing from where `master` cannot be pushed to, a claude.ai project thread above all: a branch from `origin/master`, named `docs/<N>-spec-<topic>` where the hooks run (the commit guard knows it by that name), that changes specs and nothing else, titled `docs(specs): <summary> (#N)`, targeting `master`, saying `Related to #N` (a closing keyword, in a commit message too, would close the issue before its work begins), and merged once its checks are green (the four CI workflows skip their work on it, `scripts/spec-only-change.mjs`). Nobody asks CodeRabbit to review it, and the labeler adds `no-coderabbit` (Niklas, 2026-12-25). It never carries other files, so the three reasons still hold. CI's *PR title and specs* check refuses a mixed one or a closing keyword, and asks a new spec for its sections. An amendment made while the work is under way gets a branch of its own from `origin/master`, never the feature branch.

## Editing a spec: free before it ships, frozen after

- **Before the work ships** — edit freely. It is a working document and git history holds the diffs. This is the common case where implementation proves the design wrong: amend the spec on `master` and note it in the PR (`719fed15` did exactly this for #612).
- **After the work ships** — frozen. It now records what was decided and why, and things in the tree cite it. A change of direction gets a **new** spec naming the old one in `Supersedes:`; the old one takes exactly one edit, its `Superseded by:` pointer.

Never retrofit a spec onto an already-shipped feature.

## Plans

Write one for every implementation — it is how execution works, and how a fresh session or subagent picks the work up with review checkpoints. Two rules:

1. **Author it just before implementation, never at issue-filing time.** It is written against a specific state of the codebase; a plan written weeks ahead looks authoritative while being wrong.
2. **Never commit it.** `docs/superpowers/plans/*` is gitignored (the directory is kept by a `.gitkeep`). A plan in a PR is diff noise on top of a document nothing has ever read back — in five months, not one of the 42 plans deleted in #621 was cited from a rule, a `CLAUDE.md`, or any source file, while specs were cited from six places including three source files.

The 42 historical plans remain retrievable: `git show 888658d8:docs/superpowers/plans/<name>.md`.
