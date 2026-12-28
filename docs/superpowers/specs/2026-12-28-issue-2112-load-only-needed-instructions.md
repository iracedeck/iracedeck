# Load only the instructions a task needs

> **Issue:** [#2112](https://github.com/iracedeck/iracedeck/issues/2112) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Why trimming did not hold

Every session loads 118,893 characters. Opening one file in `audio-scenarios/src` loads another 221,354. Both were trimmed (#1658, #1745, #1872) and both are back at their limits, because a trim changes how much a file says and not when it loads. Anthropic's own guidance is the same: a multi-step procedure, or something that matters to one part of the code, belongs in a skill or a path-scoped rule.

## Decisions

1. **Three places, by one question: when is it needed?**

   | Needed | Place |
   | --- | --- |
   | In every session, or it stops harm no server or test stops | The core: `.claude/CLAUDE.md` and the few rules without `paths` |
   | While a kind of file is edited | A path-scoped rule |
   | At a step of the work, whatever the file | A skill, with its longer parts in files beside it |

2. **The core is about 40,000 characters** and holds:
   - the order of work with its gates, as the table in `issue-workflow.md`, each step naming the skill that carries it;
   - what an agent must never do: relink or restart a deck host unasked, push or merge to `master` outside the gate, file an issue or tag without Niklas's word, edit through a review;
   - the working rules every change needs: the commands to build and test, commit and branch form, code style, `sim-agnostic.md`, terminology;
   - the package list, one short line each. What a package is in detail is in its own `CLAUDE.md`.

   The index of rule files goes, except for rules that no path loads.

3. **What leaves the core:**

   | Today | Goes to |
   | --- | --- |
   | `code-review.md`: how a review is run (levels, order, who judges, the CodeRabbit round) | A `review` skill; the core keeps "review before the manual test, at the level the skill's table gives" |
   | What a reviewer should look for and leave alone | A new `REVIEW.md` in the root (decision 9) |
   | `build-and-commit.md`: issue labels, epics, board | The `file-issue` skill and `roadmap-board.md` |
   | `build-and-commit.md`: back-merge, releasing | A `release` skill |
   | `issue-workflow.md`: why each gate exists, babysitting a review, post-merge runs | The `issue-lead` skill, which `cloud-thread` also points at |
   | `testing.md`: all but the commands and "new code has tests" | A rule on `**/*.test.*`, `vitest.config.ts` and the test scripts |
   | `specs-and-plans.md`: naming, header, sections | A rule on `docs/superpowers/**`; the core keeps which issues need a spec and that it goes to `master` alone |
   | `changelog.md`: the fragment format | A rule on `changelog.d/**`; the core keeps "a user-facing change adds or edits a fragment" |
   | `hooks.md`: the guard table | A file the `cloud-thread` skill has a session read before its first change, since no hook runs there. On the PC the hook itself says why it refused |

4. **A callout task loads about 100,000 characters.** `race-engineer-callouts.md` becomes:
   - **a `callout` skill** with the checklist, and one file beside it per step: event and detection, the contract, the script and its clips, settings, harness and verification. A session reads the file of the step it is on;
   - **one short rule** on the paths the rule has today, holding what any edit there must keep and pointing at the skill.

   The examples index (27,219) moves under the skill. The contract options are described in `dsl.ts` already; the step file names them and does not describe them again.

5. **`logging.md` and `race-positions.md` keep their rules and lose their reference parts.** Log lines, retention and the diagnostics (about 20,000) go to a rule on `logger`, `diagnostics`, the adapters and `plugin-runtime`. The list of position consumers (11,519) goes to a file under `docs/`, read when a consumer is added.

6. **Moving is not rewriting.** Each rule sentence ends in exactly one place, moved as it stands or dropped because the code or a test already says it. The pull request lists what was dropped and why. A file that comments, scripts or skills cite keeps its name, so the citations hold.

7. **The limits follow.** The always-loaded test drops from 120,000 to 45,000. The Race Engineer test measures what one source file and its package `CLAUDE.md` load, and drops to 110,000. `iracing-actions` (601,931 for the whole package) gets a limit at what it measures when this lands, so it can only shrink. A limit is never raised to pass.

8. **Order:** the two checks under *Checked first*, then the core, then the callouts, then `logging.md` and `race-positions.md`. Each is a pull request of its own. The first 3.13 callout starts after the callout part.

9. **`REVIEW.md` in the root holds what a review checks**, and nothing about how it is run. `/code-review` reads it by itself from Claude Code 2.1.333, and no other session loads it. It is short: what counts as serious here, what never to report (formatting, types, generated files), and the few things to check on every change, `sim-agnostic.md` first. CodeRabbit is not known to read that file in the root by default, so `.coderabbit.yaml` names it as a guideline file. `/code-review` takes it from `origin/master`, so a change to it counts only once merged. The `second-read` skill and the `architect` agent keep their own briefs.

## Checked first

- **New files: settled.** Claude Code's documentation says a path-scoped rule loads when a matching file is read, written or edited, so creating one loads it. A shell edit such as `sed -i` does not. The core says to open a file before changing it from the shell.
- **Sibling worktrees: open.** On the PC a session's folder is the `master` checkout, while it edits `../ir-<n>`. The documentation speaks of files under the session's folder. If path-scoped rules do not load for a sibling tree, moving more into them would lose rules in silence, and that would already be true of today's. The `InstructionsLoaded` hook logs what loads and why: run it on the PC in one issue session before anything moves. If they do not load there, the issue session starts inside its worktree, and `issue-lead` and `po` say so.
- **Role agents.** Check with the same hook what `architect`, `implementer`, `documenter` and `qa` load at their start, and give each the skill its step needs in its own file.

## Sim boundary

None: this touches instructions only. `sim-agnostic.md` stays in the core.

## Rejected

- **Trimming again.** It has been done three times.
- **Raising the limits.** The cost is paid by every session and every agent it starts.
- **One long file with an index at the top.** A file loads whole.
- **Imports (`@file`) from `CLAUDE.md`.** Imported files load with the file that names them.
- **Everything into skills.** A skill loads when the session recognises the step. A rule about a kind of file is safer on its path, which needs no recognising.

## Out of scope

- The large rules of the deck side (`stream-deck-actions.md`, `encoders-and-touchscreen.md`, `global-settings.md`). They get a limit here and a split of their own later.
- The size of the skills themselves, `iracedeck-actions` (88,849) above all.
- What the command guards protect (#1897, #1910, #1949).

## Testing

- The two budget tests, at the new limits, and a check that every file a skill or rule points at exists.
- A list, made before and after, of every "never" and "must" in the moved files: each is in the new place or named as dropped.
- **By an agent, in real sessions, with the `InstructionsLoaded` log as evidence:** a one-line fix in a callout file, a new callout, an action change, a spec, a review and a cloud thread. Each lists what loaded, and is asked for one rule that should be there and one that should not.
- One `/code-review` after `REVIEW.md` has merged, on a branch that breaks one of its checks: the finding names the rule. The same on the next pull request CodeRabbit reviews.
- By hand: none. Niklas sees the list of what was dropped.
