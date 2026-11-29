# A package runner's program word is a program word for every guard

> **Issue:** [#1819](https://github.com/iracedeck/iracedeck/issues/1819) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

The lexer finds a program word at command position and as the program a known wrapper runs (`COMMAND_LEAD`, `nice`, `stdbuf`, `winpty`, `sudo`, `find -exec`). A package runner is none of these, so `pnpm exec gh pr merge 7`, `npx gh pr merge 7` and `npm exec -- sh -c 'gh pr merge 7'` reach no guard: the merge gate, the tag-push ask, the integration-push deny, the spec-commit and manifest rules and the `gh project item-edit` deny all read the word after the runner as an argument. Only the deck-host ask reads runners, through its own option lists in `script-runs.mjs`. `env -S` / `--split-string` hides a whole command the same way, because `-S` sits in `WRAPPER_VALUES` and its string is skipped as an option's value.

Census (`replay-corpus.mjs`'s reader, 2026-11-24, 55,348 distinct commands): a runner at command position 1,486 real (`pnpm exec` 1,020, `npx` 467); a runner running `gh`, `git` or a shell 0. A transcript grep on 2026-11-29 found `env -S` / `--split-string` in no command, and a runner's shell-string option (`npx -c`, `npm exec -c` / `--call`, pnpm's `-c` / `--shell-mode`) in 3 lines, all from hook probes. **Corrected 2026-11-29 by the replay against `origin/master` (62,710 commands):** decision 2 turns 5 real commands from pass to deny, all `npx -c "<node/pnpm/turbo build line>"` from one #1536 diagnosis session, which the grep missed.

## Decisions

### 1. The runners are wrappers, read by one table in `shell-lexer.mjs`

Each runner form gets an entry in a table beside `OPTION_SPECS`, walked by the same `readCommand`, so the lexer and the deck-host ask cannot disagree on which word is the program (#1634's rule: one reader of options). The program word it finds is recorded as `{ how: "wrapper", via: <runner> }`, exactly as the word `nice` runs, so every rule tests its shape there and the merge gate's wrapped-merge deny (`carriedMerge`) refuses a merge under a runner.

The forms, each with its global options, then its subcommand where it has one, then the subcommand's options, then `--` or the program:

- **pnpm**: `pnpm exec`, `pnpm dlx`, and the bare `pnpm <word>` when `<word>` is not one of pnpm's own commands. pnpm runs an unknown word as `pnpm exec` would when no script has that name (measured 2026-11-29 on pnpm 12.6.0: `pnpm node --version` ran node; `pnpm run node` did not). The lexer cannot read the manifest, so it treats every such word as a program word; a word that is really a script name (`pnpm build`) is then a program word no rule matches, which costs nothing. `pnpm run <s>` / `run-script` and `pnpm recursive` keep running scripts only. `pnpx` is `pnpm dlx`.
- **npm**: `npm exec` and `npm x`, with npm's options before the verb and the exec's after it. npm has no fallback to a binary.
- **npx**: its options, then the program.
- **yarn** (`yarn exec`, `yarn dlx`) and **bun** (`bunx`, `bun x`): the same table, a row each. Nobody types them here, but a row costs only its option list, and leaving them out would leave the same hole one spelling over.

Each runner's known valued options and known switches are listed (pnpm's `-C` / `--dir`, `--filter` / `-F`, `--filter-prod`, `--reporter`, `--loglevel`, `--workspace-concurrency`, `--resume-from`; npm's `--package`, `--workspace` / `-w`, `--prefix`, `-C`, `--loglevel`, `--cache`, `--userconfig`, `--registry`; npx gets its own row, since only npx rewrites `-p` to `--package` (npm's `-p` is `--parseable`); dlx's and bunx's `--package` / `-p`).

**Amended 2026-11-29 after the xhigh review:** the first draft read an unlisted option as a switch, on the premise that a misplaced program costs a false deny at worst. That premise is wrong. Misplacing the program either way turns the real program into an argument, so `npx --tag x gh pr merge 7` passed: npx's pre-pass takes the next plain word as the value of any option that is not a known Boolean switch, and npm takes a value for every non-Boolean config key. So when an option the table does not classify is followed by a plain word, **both readings are judged**: the program word of the "it was a value" reading is recorded as an extra program position, bounded at 4 per runner. Long options are matched by **unambiguous prefix**, as npm's parser expands abbreviations (`npm exec --cal '…'` is `--call`). The runner string and move options are matched that way, over-approximating, as env's already are. **Amended after the second read (2026-11-29):** when the 4 readings run out with unread options left (`npx --tag a … --tag e gh pr merge 7`), the command is refused rather than passed. npm verbs match by prefix too (`npm exe`, `npm explo`). A runner name may carry a version suffix (`npx pnpm@9 exec …`, `npx npm@10 exec …`) and is read as that runner. `corepack` is a wrapper, so `corepack pnpm exec …` is read through. npx's `-n` / `--npm` / `--node-arg` take a value.

### 2. A runner's shell string is refused, not read

`npx -c '…'`, `npm exec -c` / `--call '…'`, `npm --call '…' exec` and pnpm's `-c` / `--shell-mode` (before or after `exec`, or ahead of the fallback word) hand a string to a shell. This deliberately departs from the issue's task, which asked to read it one level deep: under #1659's stopping rule a form is refused, not given a reader, when the agent can reasonably type it another way: each such use can be typed in a form the hook reads (amended 2026-11-29 after the CodeRabbit CLI round: the earlier "same environment" claim was inaccurate for builtins and compound commands). A single executable becomes `npx -- <command>` / `npm exec -- <command>` with the same `--package` options (a missing executable may then resolve as a package to install); a builtin or a compound command becomes a script file, and a reader here would also be unsound, because which shell runs the string is npm's `script-shell` setting (cmd.exe by default on Windows, `sh` elsewhere) and pnpm's own choice, which the hook cannot see, so it cannot know which quote rules to apply. It joins `REFUSED` as one form, "a package runner's shell string", found at every level as the other forms are. The same form covers npm's `call` set from the environment (`npm_config_call=…` in any letter case, as an assignment before the runner or an export, the forms the GIT_DIR rule already reads), `npm explore <pkg> -- <cmd>` and `bun exec '<script>'` (amended 2026-11-29, found in review), and a quoted option word (`env '-S' '…'`) is judged by its unquoted value. The deck-host ask keeps reading such strings inside package-script bodies, which the stopping rule does not judge, with the same table telling it where the string is.

A runner whose program is a shell word (`pnpm exec sh -c '…'`, `npx bash -c '…'`) is not refused: the shell word is read as the program a wrapper runs, as `nice sh -c '…'` is today, so its string is a level-1 string and a merge in it meets `carriedMerge`.

### 3. `env -S` / `--split-string` is refused

env splits the value with its own rules (quotes, `\_`, `\c`, `${VAR}`), a second reader the stopping rule does not grant to a form nobody types. `-S` and `--split-string` leave `WRAPPER_VALUES`, and an `env` at any program position with `-S` alone, in a short cluster (`-iS`), attached (`-S'…'`) or as any unambiguous prefix of `--split-string` (`--s` up, since no other env long option starts with `s`), with or without `=`, is refused as "env splitting a string into a command". `env -u`, `-C` and the rest keep their values. **Amended 2026-11-29 (second read):** an expanding word where env reads its options (`env "$O" 'gh pr merge 7'`, `env $O …`, `env -"$X" …`, or an expanding program word with another word after it) is refused the same way, since it may expand to `-S`. The hook cannot tell an expanded `-u` list from an expanded `-S`. The replay found 3 real commands from two sessions, each `env $UNSET …` with `$UNSET` a list of `-u NAME` (two followed by an assignment, one, `env $UNSET claude auth status`, by a program), and those are refused too: under the stopping rule they can be written out as `env -u A -u B …`, which is read.

### 4. A runner that moves the directory leaves it unknown for what it runs

pnpm's `-C` / `--dir`, `--filter`, `-r` and `-w`, and npm's `--prefix`, `-C` and `-w` / `--workspace`, run the program somewhere other than the command's own directory, in one or several packages. A git command under such a runner is judged as `lost` (the directory unknown), so the rules that read a tree's branch, index or files refuse it and ask for `git -C <dir>` typed directly. Nobody types this form (0 runners running `git`), so a reader of packages for it would be one nobody needs. A runner that moves nothing runs its program where it was typed. **Amended 2026-11-29:** that last sentence holds for npm and npx only, which run at `process.cwd()` (npm's `exec.js`). pnpm exec runs at the nearest `package.json` directory, read from pnpm's source (no probe was run), and yarn and bun are treated the same. So a git command under any pnpm, pnpx, yarn or bun runner is `lost`, whatever its options.

### 5. `script-runs.mjs` reads the exec forms through the same table

`pnpmRuns`, `npmRuns` and `binRuns` ask the lexer's table which word is the program and where a shell-mode string starts, and their own copies of those option lists (`BIN_VALUE`, `PNPM_VALUE`, `NPM_VALUE`, the exec part of `SHELL_MODE_VALUE`) go. `RUNNERS` keeps the script, task, `node`-file and rollup watch-hook readers, which have no counterpart in the lexer. Where the deck-host ask's reading and the table differ today, the table wins and the difference is named in the PR.

## Out of scope

- The other merge-gate gaps #1659's review found (#1820, #1821), in the same modules.
- A reader of the package manifest in the lexer to tell a pnpm script from a binary.
- Reading a runner's shell string or env's split string; either is re-opened only on a real, non-probe command, as the stopping rule says.
- `gh alias` and `gh api` merges, already named as not covered in `hook-merge-gate.md`.

## Testing

- Every probe in the issue fails first and passes after: the six runner forms, `env -S 'gh pr merge 7'` and `env -S 'bash -c "gh pr merge 7"'`, plus `pnpm gh pr merge 7`, `npm x gh pr merge 7`, `pnpx`, `yarn dlx` and `bunx` forms, and the shell-string forms of decision 2, each denied with the form or the wrapped-merge message.
- Read-form controls pass: `pnpm exec tsc --noEmit`, `npx vitest run x`, `pnpm exec prettier --check .`, `pnpm dlx some-tool --version`, `pnpm build`, `pnpm --filter @iracedeck/logger test`, `pnpm exec git status`; and `pnpm exec git push origin v1.2.3` asks as the tag-push rule does typed.
- The other guards under a runner: `npx git commit` of a spec on a branch denies by the spec rule, `npx gh project item-edit …` denies, and any git under a pnpm runner (`pnpm exec git commit`, `pnpm -C ../x exec git commit -m x`) refuses as lost (decision 4 as amended).
- The deck-host ask's existing tests stay green on the shared table.
- `replay-corpus.mjs` against `origin/master`: 0 real verdict changes expected; any listed by count in the PR.
- Live: the issue's `qa` agent pipes payloads through `pre-bash.mjs` and triggers the hook in a session with `IRACEDECK_HOOKS_DRY_RUN=1`, never a real merge.
