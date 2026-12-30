---
paths:
  - "scripts/claude-hooks/**"
  - ".claude/settings.json"
  - ".claude/rules/**"
  - ".claude/skills/cloud-thread/**"
---

# Claude Code hooks

The mechanical rules of this repo are enforced by hooks in `.claude/settings.json`, not only described in prose. A hook fires on every tool call in every session, so a rule that lives here cannot be forgotten, rationalised away, or lost in a long context. Prose rules that need judgement (SDK-first, the review cadence, when to ask) stay prose.

The scripts live in `scripts/claude-hooks/` — Node, because `jq` is not installed here and a `jq` pipeline fails silently. Each hook is a thin entry point over a pure `rules-*.mjs` module with colocated tests (`pnpm test scripts/claude-hooks`). A hook that throws denies with its own stack trace rather than passing, so a broken hook is loud.

## What fires when

| Event | Matcher | Script | Does |
| --- | --- | --- | --- |
| SessionStart | startup, resume | `session-start.mjs` | Prints the worktrees with dirty state, where each deck host's plugin link points, whether `origin/master` is behind the remote, and any running watchers. |
| PreToolUse | Bash, PowerShell | `pre-bash.mjs` → `rules-bash.mjs` (+ `shell-lexer.mjs`, `script-runs.mjs`, `merge-gate.mjs`, `spec-sections.mjs`) | The command guards below; a PowerShell command skips the bash-syntax traps. |
| PreToolUse | Skill, Agent, AskUserQuestion, Edit, Write | `pre-tools.mjs` → `rules-tools.mjs` | `/code-review` must name a level, target an `ir-<issue>` tree and never carry `--fix`; an Agent spawn must choose its `model` (`fork` exempt) and never `isolation: "worktree"`; AskUserQuestion options name the actor as "Claude …" / "You …", never "I …"; an Edit or Write carries no raw control byte other than tab, LF and CR (#1103). |
| PostToolUse | Edit, Write | `post-edit.mjs` → `rules-post.mjs` | Runs the generator whose source was edited (changelog or fragment, getting-started page, icon SVGs, comms catalog, the neutral state's field catalog, Elgato manifest profiles, voice configs) and reports what changed — for a fragment that run is its validation; injects reminders for `global-settings.ts`, the catalog / bundled script, and rule files. |
| PostToolUse | Bash, PowerShell | `post-bash.mjs` | Moves Roadmap cards: into Backlog after `gh issue create`, Planned after a milestone is set, In progress after `git worktree add ../ir-<n>`, Testing after `gh pr merge` (and lists the four post-merge CI runs); `iracedeck/iracedeck` only (`roadmap-board.md`). After `sed -i`: prints `git diff --stat`. |

## The Bash guards

The table is `.claude/skills/cloud-thread/guards.md`, one row per guard: a cloud thread has to hold the rows by hand, and elsewhere a refusal says why.

## Rules

1. **A new mechanical rule becomes a hook, not only prose.** A cloud thread runs no hook, so one that stops harm nothing else stops is also a line under *Never* in `issue-workflow.md`. When a rule file gains a "never do X" that a regex over the tool input can check, add it to `rules-bash.mjs` (or the matching module) with a test in the same change. The prose keeps the why; the hook keeps the rule. Every cloud thread reads `guards.md`, so a guard gets one short table row there; how it decides — the conditions, the edge cases, the incidents behind them — goes in `hook-internals.md`, which loads only with the hook scripts.
2. **Deny beats ask, whatever the order.** `checkBash` returns the first deny at once and holds every ask until every rule has run, then joins them into one prompt, so a chain never runs a denied shape or an ask hidden behind another (#1193, #1307).
3. **Board moves never go backwards.** `BOARD_MOVES` in `lib.mjs` lists the lanes each automated move may start from (`roadmap-board.md`).
4. **Exercise the mutating paths with `IRACEDECK_HOOKS_DRY_RUN=1`.** The board helpers then report what they would do instead of doing it. Every other path is read-only except the merge gate's pure-rebase check and `--admin` file read, which write objects (never refs) to the shared store. This rule exists because the first pipe-test of the merge hook moved a real card.
5. **Hooks read the tree of the session's `CLAUDE_PROJECT_DIR`.** A worktree runs the copy of the scripts it has checked out, so a hook change reaches other worktrees when it lands on `master` and they rebase.
6. **A hook change is proven by watching it fire**, not by reading it: pipe a synthesised payload through the script, then trigger the matching tool in-session and see the deny or the injected context. The settings watcher only reloads `.claude/settings.json` when that directory had a settings file at session start; otherwise open `/hooks` once.
7. **A guard reads the command the shell would run, not a mention of it**, in any spelling of the program and past git's global options; a `git -C <dir>` belongs to one command in a chain. When unsure, the pre-hook errs to deny (`hook-internals.md`).

## What is deliberately not a hook

- Editing files in another worktree. A session Niklas drives from `master` may edit an issue's tree, so a path-based guard would fire on legitimate edits.
- The post-review "every worktree is clean" check. The Skill tool returns before a review finishes, so there is no event to hang it on; the SessionStart report shows dirty trees, and the rule in the `review-process` skill stands.
- Formatting at commit (`scripts/format-staged.mjs`, #1402), its gaps (`.ejs`, which neither ESLint nor Prettier reads) and the commit trailer: those belong to husky, where they apply to every committer.
