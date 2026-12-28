# Build & Commit Conventions

## Commands

```bash
pnpm install
pnpm build                  # everything; pnpm build:ts skips the native addons
pnpm typecheck              # the type gate: tsc --noEmit per package, astro check for the website (#987)
pnpm format                 # pnpm format:fix to repair
pnpm lint                   # pnpm lint:fix to repair
node scripts/build-for-tests.mjs  # once in a fresh checkout: the built packages a few tests load (#2089)
pnpm test                   # the whole suite; pnpm test <path> for a part of it
```

All new code has unit tests (Vitest, `foo.ts` → `foo.test.ts`); how they are written is `testing.md`, which loads with a test file. Run a subset as `pnpm test <path>`, or a package's with `pnpm --filter <pkg> test`, never as `pnpm exec vitest` or `npx vitest`, which drop the native config loader.

`build:with-restart`, `build:stream-deck`, `restart:*`, `start:*`, `stop:*`, `watch:*`, `link:*`, `relink:*` and `unlink:*` act on a deck host: see *Never* in `issue-workflow.md`.

A new dependency with an install script needs its `allowBuilds` decision in the same change, or the install fails, and every pnpm setting lives in `pnpm-workspace.yaml` (`pnpm-and-dependencies.md`). A file a build reads outside its own package must be declared in `turbo.json`, or it is a stale cache hit with nothing red (`turbo-cache.md`).

### Before every commit

`pnpm install`, `pnpm build` and `pnpm typecheck` must succeed. Do not commit if any step fails. Fix the issue first. Before a PR, `format`, `lint` and `test` too: CI runs them as separate jobs, so a clean `lint` proves nothing about `format`.

**Nothing verifies your work but you.** A watcher may be running against a linked worktree, so check before firing a full build into a tree something else is writing.

### Build verification

**Always review the full build output**, not the exit code or the last few lines.

- Search it for `TS[0-9]+:` patterns: a type error is fatal in every rollup build (`noEmitOnError`, #987).
- The plugin builds print no `(!)` line of Rollup's own, so one is new and worth reading (*Rollup Configuration* in `plugin-structure.md`). So is `npm warn Unknown env config`: it means the filter in `scripts/lib/runtime-install-env.mjs` is broken, not that a key needs adding.
- Common cause: `vi.fn(() => null)` in test files infers return type as `null`, making `mockReturnValue({...})` a type error. Fix by widening the return type: `vi.fn((): Record<string, unknown> | null => null)`.

## Worktrees and branches

**All work happens in a sibling worktree and ends in a PR (#1044, #1520)**, a spec aside, which reaches `master` on its own (`issue-workflow.md`). Never ask which work mode to use; work with no issue gets one filed first.

```bash
git fetch origin
git worktree add ../ir-<issue> -b <type>/<issue>-<short-description> origin/master
```

The worktree is a sibling of the main checkout, never inside it, cut from a freshly fetched `origin/master`, and removed after the merge. **Work from a session that sits in it**: one that sits in the main checkout and reads `../ir-<issue>` loads none of the rules for those files. Branch types are `feature/`, `fix/`, `refactor/`, `chore/`, `hotfix/` and `docs/`; the description is 3–5 lowercase words joined by hyphens, in imperative mood, e.g. `feature/123-user-authentication`.

## Committing

- Use Conventional Commits. Scope should usually be the package name.
- Do not reference Claude or other AI tools in commit messages, and add no AI co-author.
- **One concern per commit** — don't mix a refactor with a new feature or unrelated fixes. Each builds and passes tests on its own.
- **Commit as you go** — commit each logical step when it's complete, don't batch everything into one giant commit at the end.
- **Commit message = what and why** — the diff shows _what_ changed; the message should explain _why_.
- `Fixes #123` closes the issue when the PR merges into `master`; `Related to #123` links without closing.

## Pull requests

- The title is `<type>(<scope>): <description> (#<issue>)`, e.g. `feat(actions): add Camera Focus action (#42)`. A PR is **squash-merged**, so the title is the commit message that lands, and its prefix (`feat`, `improve`, `fix`, `perf`, `refactor`, `docs`, `ci`, `chore`) sets the label and the release-notes section.
- The body follows `.github/pull_request_template.md`, every section filled in, `N/A` where one does not apply.
- **Run the code review before the manual test, at the level the `review-process` skill's table gives**, without asking.
- **A user-facing change adds a changelog fragment in `changelog.d/` in the same PR**, or edits the fragment of the change it refines. User-facing means a user can see or do something different: actions, modes, settings, callouts, icons, behaviour, the website. Never write a section in `changelog.mdx`. The format is `changelog.md`, which loads with that folder.
- Branch-to-branch merges are never squashed (`release` skill). Merging, the labels and the `--admin` exception are `pull-requests.md` beside the `issue-lead` skill.
