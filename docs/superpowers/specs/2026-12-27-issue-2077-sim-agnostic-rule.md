# New code is built sim-agnostic

> **Issue:** [#2077](https://github.com/iracedeck/iracedeck/issues/2077) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Goal

Everything new is built so that a second sim could use it unchanged, unless its spec says why it can't be. Whoever writes the code knows this before starting, and a check asks for it where a check can.

## Decisions

1. **An always-loaded rule, `.claude/rules/sim-agnostic.md`.** Niklas approved its text on 2026-12-27; it is at the end of this spec. It has no `paths`, because where code belongs is decided before the first file is opened, which is when a path-scoped rule has not loaded yet.
2. **Every new spec has a "Sim boundary" section.** It says what is sim-neutral and in which package, what is iRacing-only, and why. A spec that touches no sim says so in one line. The heading is `Sim boundary` and has no other spellings: the ones *Testing* accepts exist because specs already used them, and no spec has this section yet. The number, qualifier and joined-name forms of `spec-sections.mjs` apply to it as to the others.
3. **The check asks for the heading, not the content.** `missingSpecParts` gains the section, which covers the commit guard on the PC and the *PR title and specs* check on GitHub, since both call it. Whether the answer is right is for the `architect` agent and Niklas to judge.
4. **Only an added spec is asked.** That is how both callers already work. Amending a spec on `master` never asks for the section, and nothing is backfilled. A spec drafted but not yet on `master` when this merges needs it.
5. **Files that use iRacing directly are listed by name.** A new test, `scripts/sim-use-list.test.mjs`, reads the non-test sources of `iracing-actions` and `audio-scenarios`. A file uses iRacing directly when it imports `iracing-sdk`, `sim-events-iracing`, `deck-iracing`, `iracing-native` or `replay-engine`, type-only imports included.
   - Files that do so when this is built go in one list with no reasons.
   - A file added later needs its own entry with a reason. A file split out of a listed one names that file as the reason.
   - An entry whose file is gone, or no longer imports one of these, fails until it is removed, so the lists only hold what is true.
6. **The test reads imports, not calls.** Reaching the SDK controller or `getCommands()` takes such an import, so one rule covers both. It also needs no list of function names to keep up to date.
7. **The list is taken last.** The 3.12 branches still being merged add files of their own, so this is built after they are on `master`.
8. **The `architect` agent judges the section.** Its brief gains one line: check the Sim boundary section against the rule, and report neutral logic placed in an iRacing package as a finding.

## Rejected

- **A count that may only fall.** An action that shows a new telemetry value has no sim-neutral way to read it until #714, so the count would block ordinary features, or be raised each time without anyone saying why.
- **A lint ban with exemptions in `eslint.config.js`.** `iracing-actions` already has a block that sets `no-restricted-imports`. A second block replaces the first one's options instead of adding to them, and an exemption there carries no reason a test can require.
- **An `ARCHITECTURE.md`, or a longer Architecture page.** Neither is read unless someone opens it.
- **A sim-neutral read path for actions now.** It would be iRacing's model under another name until there is a second sim to compare it with (#714).

## Sim boundary

Nothing here reads or commands a sim. The rule and the section name no sim but iRacing, because it is the only one there is; the import list in decision 5 gains a second sim's packages when they exist.

## What changes

- Rules: `sim-agnostic.md` (new), `specs-and-plans.md`, `spec-sections.md`, `hooks.md`, and the lists in `.claude/CLAUDE.md`
- Skills and agents: `file-issue`, `issue-lead/epic-lead.md`, `architect`
- Scripts: `spec-sections.mjs`, the new test and its helper in `scripts/lib/`, `scripts/CLAUDE.md`
- Website: the Architecture page's counts, measured again, and a pointer to the rule
- Nothing user-facing, so no changelog fragment

The always-loaded files hold about 117,500 of the 120,000 characters their test allows. This adds about 1,700. If other work has taken the room by then, a topic section moves to a path-scoped rule first; the limit is not raised.

## Out of scope

- Finding neutral logic that is already inside an iRacing package, or that is added there. No check can tell it apart from translation; the rule, the section and the review are what catch it.
- Moving existing code.
- The shared sim model (#714) and a home for the neutral types (#643).
- The packages that wire a sim in by design: `plugin-runtime`, `race-engineer-wiring` and the scenario harness.

## Testing

- **Unit tests:** a spec without the section is reported, and one with it passes, through `missingSpecParts` and through the pull request check. An amended spec without it passes.
- **The list test proves itself on planted files:** a new unlisted file fails, a type-only import counts, a test file does not, and a stale entry fails.
- **For real, by an agent:** commit a spec without the section on the PC and see the guard refuse it, then add the section and see it pass. In the pull request, `pnpm test` runs the always-loaded size test.
- Niklas has nothing to test by hand.

## The rule's text

> **Sim-agnostic by default**
>
> iRaceDeck is meant to run on more than one simulator. Build everything new so that a second sim could use it unchanged. The test: would another sim's translator have to copy this code? Then it is in the wrong place.
>
> 1. **Logic, and what it remembers, goes in a sim-neutral package** (`SIM_NEUTRAL_PACKAGES` in `eslint.config.js`), such as `track-data`: calculations, estimates, thresholds, learned data and stores.
> 2. **An iRacing package only translates.** It reads telemetry, turns it into neutral input and passes it on, or sends the command. It decides nothing another sim would decide the same way.
> 3. **What packages share speaks racing, not iRacing.** An event payload, a setting or a stored file never carries an iRacing variable name, enum or bit field, and a stored file names its sim.
> 4. **Exceptions are named.** Something only iRacing has (black boxes, pit macros, chat), or a read with no neutral path yet, stays in an iRacing package or an action, and the spec's *Sim boundary* section says what and why.
> 5. **New code only.** Existing code moves when it is being changed anyway. Never build a general model of a sim ahead of the second one (#714).
