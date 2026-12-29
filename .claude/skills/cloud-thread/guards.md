# The command guards

What the hooks refuse or ask about on Niklas's PC. The hooks themselves, and the rules for changing them, are in `.claude/rules/hooks.md`.

## The Bash guards

A **deny** refuses the call and tells the model why. An **ask** forces the permission prompt even for an allow-listed command, which is how "the maintainer confirms" is enforced. A hook sees the command and never the conversation, so plain `git push` and `gh pr create` are not asked on (2026-09-08); the manual-test gate on both is prose (`issue-workflow.md`).

| Command shape | Verdict | Rule it enforces |
| --- | --- | --- |
| `git push` of a tag | ask | a tag cuts a release |
| `git push` over the deploy key (the `trunk` remote) of anything but `master` with only specs new on it | ask | GitHub lets that key past every rule (#2011) |
| `git push` of the `integration` branch | deny | that branch is local (#1520) |
| `gh pr create` | deny on a title that is not `<type>(<scope>): … (#<issue>)` | PR title discipline |
| `gh pr merge` | deny unless OPEN, `--squash` (`--merge` for a branch merge into `release/<x.y>`: from `master` or `sync/<source>-into-<x.y>`; a PR from `release/*` into `master` or another release branch is refused, #2113), pinned with `--match-head-commit <head>` (#1820), APPROVED and CodeRabbit reviewed the current head, `@coderabbitai approve` being enough only for a small fix (*Small fixes skip the second PR review* in the `review-process` skill, #2213) (not asked of a sync from `master` itself, which needs a green `Tests of #<pr> into <base> at <its tip>` run instead), every check green, not BLOCKED/DIRTY; one plain merge per command, in `iracedeck/iracedeck` only; `--admin` passes only a prose-only or wholly-Dependabot PR (*Merging* in `pull-requests.md` beside the `issue-lead` skill), else asks or refuses. Mechanics: `hook-merge-gate.md` | approval and checks are head-specific |
| `gh api` that merges, sets a PR title, makes a tag or files an issue | as its `gh` / `git` spelling: deny a merge (it goes through `scripts/merge-pr.mjs`), a bad title, an owner at filing; ask on a tag or release | cloud threads have no other spelling (#2004) |
| `git commit` with a spec on a non-master branch | deny, except on `docs/<n>-spec…`, which takes nothing but specs, and on `sync/…`, which takes a spec only as `origin/master` has it | a spec goes to master on its own (#2011) |
| `git commit` ADDING a spec with no header block, no Out-of-scope, Testing/Verification or Sim boundary section | deny | the required sections (`specs-and-plans.md`); forward-only |
| `git commit` of any spec carrying a raw control byte other than tab, LF and CR | deny, naming the line | a spec-only push runs no CI (#1466) |
| `git worktree add ../ir-<n>` where `origin/master` carries no `docs/superpowers/specs/*-issue-<n>-*.md` | ask, unless the issue's labels are readable and carry no `enhancement`, or its parent is an Epic of this repository with a spec on `origin/master` (#1920) | a feature gets its spec before its worktree |
| `git commit` with a `package.json` while `pnpm-lock.yaml` is dirty and not included | deny | CI's frozen lockfile |
| a program word that expands or globs (`$GH pr merge`, `$(which git) push`) | deny when any guard would act on it as `gh` or `git` | the hook cannot tell what runs (#1606) |
| text handed to a shell in a form the lexer does not read: piped in, a script or startup file from a stream (here-string, heredoc, `<(…)`, `/dev/stdin`, `<&3`, PowerShell's `-`), `-EncodedCommand`, `eval`, `sudo -s`, `$'…'`, a string in a string, one `xargs` / `parallel` / `find -exec` fills, a package runner's shell string (`npx -c`), `env -S`, a command run through `wsl` | deny, before any rule | the lexer reads only the forms agents type (#1659, #1819, #1878) |
| `git commit`, `git worktree add` or a push of the current branch under `--git-dir` / `GIT_DIR` (a commit also under a moved work tree or index) | deny, asking for `git -C <dir>` | the repository is not the tree the hook reads (#1606) |
| `git commit` recording the Elgato `manifest.json` with a `Debug` key in its `Nodejs` block | deny, naming `pnpm debug:plugin off` | the local inspector switch never ships (#1338) |
| `git worktree add` anywhere but a sibling of the main checkout, not named `ir-<issue>` or `ir-integration`, or from a stale `origin/master` | deny | sibling worktrees; verify the base commit |
| `git worktree remove` while a deck host's plugin link points into that tree | deny | never relink on your own — leave the link and the tree, and tell the maintainer |
| a link, unlink or relink, `switch-test-env`, a restart a watch or loop repeats; `dev:voices` in a linked tree; a script by what it runs | ask | nothing relinks a deck host without Niklas's go (#1520); a restart, stop or start waits for his go in chat, not a prompt (#1737) |
| `gh issue create --milestone/--assignee`, or a `gh issue edit` setting either in the same command | deny | both are set when implementation starts |
| `updateProjectV2Field` | deny | rewriting the Status options wipes every card's lane |
| `gh project item-edit`, or a raw write to a Projects v2 item's field or position it can read (the gaps: `hook-internals.md`) | deny, naming the `lib.mjs` helpers | lanes move only through the helpers (`roadmap-board.md`, #1574) |
| `--fix` on a code-review invocation | deny | report only |
| `pnpm build --force`, a piped `pnpm build/test/…` without `pipefail`, vitest under any package runner (`pnpm exec vitest`, `npx vitest@latest`, `vitest>log`), `pnpm --filter <pkg> <script>` the package lacks, `--body @-`, a short sha on `gh run list --commit`, `jq`, a heredoc carrying a doubled-backslash Windows path, `IRACEDECK_MOCK=0`, `git show <ref/with/slash>:<.dot-path>` without `MSYS_NO_PATHCONV`, `git diff master..X` | deny with the correction | the command-shape traps recorded in memory |

The Skill, Agent, AskUserQuestion, Edit and Write guards are the *PreToolUse* row in `hooks.md`: `/code-review` names a level and an `ir-<issue>` tree and never carries `--fix`; an Agent spawn names its `model` and never `isolation: "worktree"`; an AskUserQuestion option names its actor as "Claude …" or "You …"; an Edit or Write carries no raw control byte.

**In a claude.ai project thread** none of this fires, not even installed as user hooks (seen 2026-12-25, #2004): hold every row by hand (`cloud-thread` skill).
