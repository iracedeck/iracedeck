# Scripts

Repo-level Node `.mjs` utilities, mostly backed by root `package.json` scripts. Everything runs on plain `node` **except** `generate:action-comms` and `generate:template-variables`, which run via `tsx` because they import TypeScript sources (`action-commands.ts`, `intent-routes.ts`, `sim-contract`) directly — moving one to plain node breaks it.

## Build & release

- `build.mjs` — the root `pnpm build` entrypoint (runs `turbo run build`).
- `build-for-tests.mjs` — the test shards' build in `ci-test.yml`: only the packages and generated files the suite reads (#2089). A test that needs another built package fails in CI until it is named there.
- `spec-only-change.mjs` — asked first by every job of the four CI workflows: `run=false` when a pull request changes nothing but specs. Built-ins only, since it runs before the install.
- `build-with-restart.mjs` — `pnpm build:with-restart`: stops a running Stream Deck app, builds, and restarts it so the new build is loaded (a host reads its plugins at start only). It restarts Stream Deck or says plainly that it could not, with a non-zero exit (#1523). An app it could not look up is "could not tell", never "not running", and builds nothing; neither does a refused stop, or an app whose path it cannot find to restart. The app is started again even after a failed or interrupted build, in its own folder, since an inherited cwd would pin the checkout. Behaviour in `lib/build-restart.mjs`.
- `install-runtime-deps.mjs` — every plugin's `postbuild`: `npm install` in the plugin's `bin/`, against the `package.json` `lib/runtime-deps.mjs` emitted (#1177). It keeps only the `npm_config_*` keys npm itself knows, because npm warns about each other key `pnpm run` exports (#1205, #1245). Behaviour in `lib/runtime-install-env.mjs`.
- `release.mjs` — `pnpm release` / `pnpm release:dry`: wraps `release-it` (pulls `GITHUB_TOKEN` from `gh`, strips pnpm's `--` sentinel). On `--dry-run` it resolves the version and runs both hooks itself with `RELEASE_IT_DRY_RUN=1`, in release order, since release-it 21.1.1 skips hooks in a dry run; the first hook to refuse stops the preview (#1536, #1667).
- `release-hooks.mjs` — the `.release-it.json` `before:bump` hook. In order: holds every voice-pack record to its rules (#1667); on a stable release folds `changelog.d/` into a dated `changelog.mdx` section (`lib/changelog-fold.mjs`, policy in `.claude/rules/changelog-internals.md`, #1386); on a stable release also seals the records; bumps every `package.json` and plugin manifest `lib/version-discovery.mjs` finds (`*.sdPlugin` gets 4-part `x.y.z.<commit count>`, which Elgato's schema requires, `*.ulanziPlugin` plain `x.y.z`, the only form its marketplace accepts, #1298); and stages everything. Everything is validated before the first write.
- `release-capture.mjs` — the `after:bump` hook (#1536): the stable release's Settings-window screenshot capture, the only writer of `packages/website/src/assets/settings-window/`. It refuses a developer tree, builds the Stream Deck plugin, captures every tab and stages the folder; on a prerelease it only says so. Nothing rolls back by itself: every failure names the `git restore` and `git clean` to run, since release-it arms its `git reset --hard` only after this hook. Logic in `lib/release-capture.mjs`; the capture runner it shares with `pnpm capture:settings` is `lib/settings-window-capture/run-capture.mjs`. Policy: `.claude/rules/website-screenshots.md`.
- `generate-changelog-data.mjs` — `pnpm generate:changelog-data` → the plugin's What's New data, `changelog.json`, composed from `changelog.mdx` and the fragments in `changelog.d/`. Its output is gitignored and built by the root turbo task `//#generate:changelog-data`, so no freshness test guards it (#1386). The post-edit hook runs it on a changelog or fragment edit, because composing is what validates a fragment.
- `seal-voice-packs.mjs` — `pnpm seal:voice-packs [<pack-id> …]`: checks every voice-pack record and seals the named packs (all when none named) as released, for a between-releases publish; commit `packages/audio-assets/pack-records/` to `master` before dispatching *Publish voice packs* with `publish` on (#1667).
- `stamp-ulanzi-package-version.mjs` — run by `release-pack.yml` right after it packs the Ulanzi plugin: `@elgato/cli pack` pads every manifest `Version` to four parts, a form the Ulanzi marketplace refuses (#1298), so this writes the committed `x.y.z` back into the archive. Archive handling in `lib/packed-manifest.mjs`, through `@zip.js/zip.js` and not fflate, which takes the CLI's zip64 entries at face value and allocates 4 GB for each. It is a root `dependency` rather than a dev one because the workflow prunes dev dependencies before packing.

## Generators (committed JSON output, guarded by freshness tests)

**The post-edit hook runs a generator whenever its source file is edited in a Claude Code session** — the source → generator map is `claude-hooks/rules-post.mjs`, the policy `.claude/rules/hooks.md`. That covers everything here except `generate-pack-reference.mjs`, which needs a built dist and gets only a reminder. Run any of them by hand outside a Claude session, or when the hook reports a failure; the freshness tests are the guard in every case.

- `generate-action-comms.mjs` — `pnpm generate:action-comms` (tsx) → `action-comms.json` from what each action declares (`action-commands.ts`) and iRacing's routes.
- `generate-action-profiles.mjs` — `pnpm generate:action-profiles` → `profiles.json` from the Elgato manifest's `Profiles` array.
- `generate-template-variables.mjs` — `pnpm generate:template-variables` (tsx) → the tables of `ird` names on the website's Template Variables page, between its two markers, from `sim-contract`'s field catalog (#2147). Its test also refuses an example anywhere in the docs or a `.ejs` hint that uses an `ird` name the catalog lacks. Table logic in `lib/template-variables-table.mjs`; needs the built `app-constants`.
- `generate-icon-previews.mjs` — previews for the icon SVGs under `packages/icons/`; `generate-icon-defaults.mjs` — the PI colour/border defaults, from `packages/icons/` and `packages/iracing-actions/icons/`. Policy in `.claude/rules/icons.md`.
- `generate-pack-reference.mjs` — `pnpm generate:pack-reference` → `packages/website/src/data/pack-reference.json`, the Voice Packs reference the website renders (#1066). Run after changing a contract, its `description`, the vocabulary, the reference voice's script or its clips, or the driver-name alias map. **Needs the BUILT `@iracedeck/audio-scenarios` and `@iracedeck/callout-script` dists**, and neither is checked for being current: build before generating, or the reference states the old text and the freshness test passes locally against the same stale dist (CI builds first and catches it). Data assembly in `lib/pack-reference-data.mjs`.

## Voice-pack linting (#1066)

`lint-pack.mjs` is `pnpm lint:pack <packDir>` (the folder holding `voice-pack.json` and `voice/`), run from the repo root after `pnpm build`. **This section is the one home of the linter's contract**: the linter's row in the `callout` skill's `script-and-clips.md` and the `audio-scenarios` `CLAUDE.md` point here. It says loudly what the plugin would only skip quietly, over the clip FILES a pack ships, per voice in the scanner's own order. Exit 0 clean, 1 on any problem, 2 when it could not run.

**What it reports:**

- **The manifest.** Every problem the plugin's own schema finds in `voice-pack.json`, in the schema's words, the first per field; an `id` that is not the folder name; a voice declared twice. The rules are `@iracedeck/callout-script`'s `voice-pack.ts`, the functions the scanner runs, never a copy (#1134). When the manifest gives no usable voice, the voices under `voice/` are linted anyway and the message says so. A voice id another pack also declares is NOT a problem (#1144).
- **The script.** Grammar problems in `callouts.json`; one over the scanner's size cap; a missing one (a clips-only voice: valid, and silent for every callout); and every compile skip the pack did not mean, compiled through the engine's own `compileScript`, frames, fragments and a frame's `cut` tail included (#1407).
- **The clips.** Orphans (clips and `pools` aliases nothing references), dangling references, and `sfx/…` literals that name no built-in the plugin ships.
- **A per-voice summary**, `<voice>: N of M callouts scripted`.

`lib/lint-pack-scanner-parity.test.mjs` holds the linter and the scanner to the same verdict over one set of packs, and gives the findings that are the linter's alone a case each.

**Clips a var plays (#1718).** A var registered with `defineVar`'s `draws` (only `spotterClip` today) is checked per base: a pool the voice's live script reaches must be shipped, and a file in the group that answers no reached base is an orphan. A draw scoped to `contracts` is reached only through a live entry of one of them, so a call-only pack is asked for no info line. The reading is `declaredDrawReferences` (`packages/audio-scenarios/src/reference/declared-draws.ts`). **The one limitation** is the vars without `draws`: a clip in a group such a var draws from is never an orphan, and a base it asks for that the pack lacks is never dangling, since the linter cannot tell which clips a closure resolves to.

**Clips the plugin plays by path** (`PLUGIN_PLAYED_CLIPS` in `lib/lint-pack-run.mjs`: the radio check, the toggle and track-call acks, the voice Test greeting, the driver names) are exempt per CLIP, by exact name, so `toggle/radio-chek` is the orphan it is. The one exception is `names/`, exempt whole (`ANY_BASE`), so a misspelled driver name there is not reported. The same list feeds the website's reference through `lib/pack-reference-data.mjs`. A new by-path consumer is a new entry there, naming the file that plays it, in that one place.

The rules are `lintPack` in `packages/audio-scenarios/src/reference/lint-pack.ts`; `lib/lint-pack-run.mjs` is the argument handling and the `node:fs` port (`runLintPack(argv, io)`, returning an exit code). A lint of the `packages/audio-assets` tree is not expected to be clean: the reference voice's exceptions live in its coverage test, not in the linter, so the staged `default` pack reports `pit-readback/windshield-off` as its only orphan.

The linter and the reference generator read the catalog through `lib/catalog-engine.mjs`: `registerCatalogEngine()` registers the real `registerPitCrew` off the built dist against stubs **once per process** and hands every later caller the same engine, since a second registration throws.

## Commit guards

- `check-staged-spec-bytes.mjs` — the first step of `.husky/pre-commit`: refuses a commit whose staged spec Markdown (`docs/superpowers/specs/**.md`, the CI workflows' push `paths-ignore`) carries a raw control byte, reading the index the commit records. A spec-only push runs no CI (#1466), so this is where `no-control-bytes.test.mjs`'s check happens for specs; the detector is `lib/control-bytes.mjs`, shared with that test and the Edit/Write hook.

## Cloud threads and CI rules (#2004)

- `cloud-setup.mjs` — `node scripts/cloud-setup.mjs --cloud`, run by the cloud environment's setup script: writes the guards as user hooks (which a project thread does not call either, seen 2026-12-25), the pinned Node and pnpm, a git whose `merge-tree` obeys `-X no-renames`, the dependencies and the CodeRabbit CLI. Always exits 0, since a failing setup script stops the session starting; without `--cloud` it changes nothing. Steps in `lib/cloud-setup.mjs`, runner injected.
- `merge-gate-check.mjs` — run by `.github/workflows/merge-gate.yml`: posts the `Merge gate` check, which `master`'s ruleset requires, on the head of a PR into `master` or `release/*`, the review half of the merge gate (`hook-merge-gate.md`, #2011).
- `fix-evidence.mjs` — `node scripts/fix-evidence.mjs <pr>`: runs the CodeRabbit CLI on the fix since the last review and posts the result as a `CodeRabbit CLI` comment on the PR that names the head, which the merge gate reads for a small fix (`review-process` skill, #2213). **It spends one of 8 CLI reviews an hour.** With `judge <pr> simple|not-simple "<reason>"` it runs nothing and posts what the fix judge said, as a `Fix judge` comment. The run and a `simple` stop at a reply with which CodeRabbit has the last word in a thread and print its number; once the reply is read, that number goes at the end of the command (#2237). A `not-simple` is always recorded.
- `merge-pr.mjs` — `node scripts/merge-pr.mjs <pr> [--admin] [--check]`: the merge gate and the merge over REST, for where `gh pr merge` cannot run (`hook-merge-gate.md`). **Without `--check` it really merges**; never try it out on an open PR.
- `pr-rules.mjs` — the *PR title and specs* check (`.github/workflows/pr-rules.yml`): the title's form (`lib/pr-title.mjs`, shared with the guards) and no spec beside other changes; a spec pull request, specs alone, passes when each new spec has its sections (#2011). A branch merge into a release branch is asked only to keep that branch's version in every version file and to bring specs only as `master` has them (#2113). It runs without an install, so it imports nothing from `node_modules`.

## Claude Code hooks (`claude-hooks/`)

The scripts behind the hooks in `.claude/settings.json` — policy in `.claude/rules/hooks.md`, the guards' mechanics (the lexer's stopping rule, command position, `git -C` scoping) in `.claude/rules/hook-internals.md`, the merge gate's in `.claude/rules/hook-merge-gate.md`, the package-script interpreter's in `.claude/rules/hook-script-runs.md`. `pre-bash.mjs`, `pre-tools.mjs`, `post-edit.mjs`, `post-bash.mjs` and `session-start.mjs` are the entry points `settings.json` names. Node rather than shell because the JSON processor a shell hook would lean on is not installed on the maintainer's machine, and its pipelines fail silently there.

`lib.mjs` is the impure edge: the stdin payload, the deny/ask/context JSON, the `git` and `gh` runners, and the Roadmap board helpers with their `BOARD_MOVES` lane guard and the `IRACEDECK_HOOKS_DRY_RUN` switch, which act on issues of `HOME_REPO` only, since a card is found by number alone (#1527). The deck-host link targets are `../lib/plugin-links.mjs`, re-exported here. Every spawn `lib.mjs` makes is clamped to the hook-wide deadline `pre-bash.mjs` sets with `setHookDeadline`, because a PreToolUse hook that outlives its timeout does not block.

The rules are pure and tested with an injected context: `rules-bash.mjs` (`checkBash`; `rules-bash.test.mjs`), `rules-tools.mjs` and `rules-post.mjs` (`rules-tools.test.mjs`, `rules-post.test.mjs`), and the modules split out of `rules-bash.mjs`, which it imports and which never import it back:

- `shell-lexer.mjs` (#1590), the lexer every rule reads a command through, a leaf that knows no rule: what each program word runs (#1606), the forms that hand text to a shell and are refused before any rule (`refusedForms`, #1659), the one reader of a shell's, wrapper's or package runner's options (`readCommand`, #1819), git's global options (`gitPlaceAt`) and the word helpers the rules share. Its exports' comments say what each answers; `hook-internals.md` has the stopping rule.
- `merge-gate.mjs` (#1659), the pure merge gate: the verdicts and the gate's reading of its command, which `post-bash.mjs` imports too. Its reads are the impure `merge-gate-reads.mjs`, wired into `ctx` by `pre-bash.mjs`: the pure-rebase replay (#1307), the PR's changed files, required checks, check runs (#1820), base changes and comments. Its pure leaves are `branch-merge.mjs` (#2113: a back-merge, a sync or an ordinary PR, which `merge-pr.mjs`, `pr-rules.mjs` and `merge-gate-check.mjs` ask too), `change-signature.mjs`, `coderabbit-summary.mjs` (#1386, tested against verbatim bodies in `__fixtures__/coderabbit-summary/`) `no-review-paths.mjs` and `always-review-paths.mjs` (#2213; each one's test holds its list to the `review-process` skill's). All of it is in `hook-merge-gate.md`.
- `trunk-push.mjs` (#2011), the ask on a push over the deploy key (`trunkPushReason`; tested through `rules-bash.test.mjs`).
- `gh-api-writes.mjs` (#2004), the guard on `gh api` spellings of a merge, a PR title, a tag and a new issue (`apiWriteVerdict`; `gh-api-writes.test.mjs`).
- `spec-sections.mjs` (#1659), the spec-heading grammar the spec-commit rule reads (`missingSpecParts`, `specExistsFor`; `spec-sections.test.mjs`).
- `script-runs.mjs` (#1590), the package-script interpreter behind the deck-host ask (`deckFindings`, context-injected like the rules; `script-runs.test.mjs`, with the deck-host rule's cases still in `rules-bash.test.mjs`).

`replay-corpus.mjs` (#1659) is a developer tool, not a hook: it replays every Bash and PowerShell command in the local session transcripts through `checkBash` of a base revision and of a checkout, prints the changed verdicts and the census the lexer's stopping rule is measured by, and writes nothing into the repository. How to run it, and what of its output may leave the machine, is in `hook-internals.md`; `replay-corpus.test.mjs` feeds it hand-written inputs only.

## Icon migrations & one-offs

Two occasional icon-SVG tools remain, `check-icon-bounds` and `add-svg-editor-defaults` — read the script's header comment (usage + purpose) before running. The one-shot icon migrations, all already applied (`migrate-*`, `flatten-*`, `pad-icon-viewbox`, `refactor-icons-to-snippets`, `transform-car-svg`, `add-title-metadata-to-icons` with its `data/icon-title-defaults.json`), were removed in #1494; git history keeps them.

## Community (Discord)

- `discord/forum.mjs` — `pnpm discord:feature-requests <list|show|reply|tag|follow-up>` and `pnpm discord:bugs <…>`: the maintainer CLI for the two Discord forums (#1114, #1460), driven by the `discord-forums` skill. It reads `DISCORD_BOT_TOKEN`, `DISCORD_GUILD_ID` and the forum's channel variable from `.env.local`. `reply` and `tag` take `--dry-run`; `follow-up` covers every configured forum in one run. The forum profiles are `lib/discord-forums.mjs`, the commands `lib/discord-forum-commands.mjs`. Each forum's moderated status tags are the only state the tool keeps; there is no cursor file (the #1114 spec says why).

## Dev linking and host control (Mirabox, Ulanzi, Stream Deck)

Elgato is absent from the link scripts and `deck-hosts.mjs` on purpose: its linking uses the `streamdeck` CLI. Its start/stop goes through `host-app.mjs` since #1557, as its own `stream-deck` host in `lib/stream-deck-app.mjs`, from the one `%ProgramFiles%` install path.

- `link-mirabox.mjs` / `unlink-mirabox.mjs` — `pnpm link:mirabox` / `unlink:mirabox` / `relink:mirabox`: junction-links the built Mirabox plugin into the host's plugins dir (default `%APPDATA%\HotSpot\StreamDock\plugins`; override with `MIRABOX_PLUGINS_DIR` in a gitignored `.env.local`).
- `link-ulanzi.mjs` / `unlink-ulanzi.mjs` — the Ulanzi equivalents (default `%APPDATA%\Ulanzi\UlanziDeck\Plugins`; override with `ULANZI_PLUGINS_DIR`). Added in #1040.
- `host-app.mjs` — `pnpm start:<host>` / `stop:<host>` for `ulanzi`, `mirabox` and `stream-deck`. The first two find their executable from `ULANZI_APP_PATH` / `MIRABOX_APP_PATH` with a `%ProgramFiles(x86)%` default, because two Mirabox-compatible hosts are commonly installed side by side. `start` first prints which worktree the link points at: the junction serves exactly ONE checkout, which is the usual cause of "my fix isn't working". For Stream Deck (#1557, `lib/stream-deck-app.mjs`) `stop` exits 1 when the app stays or cannot be looked up, and `start` exits 1 for one already running, which still holds the plugins it loaded.

All four link scripts are thin descriptors over `lib/plugin-link.mjs`, and `host-app.mjs` is argv handling over `lib/host-control.mjs` and `lib/stream-deck-app.mjs`; the behaviour lives in `lib/`, not in the entry files. Every lib function takes injected `env`/`platform`/`log` and **returns an exit code instead of calling `process.exit`**, which is what makes it testable — follow that shape when adding to them. The entry scripts set `process.exitCode` rather than calling `process.exit`, because a Windows TTY's stdout is asynchronous and exiting outright can truncate the line naming which worktree now owns the host.

Three subtleties there are load-bearing and must survive any edit:

- `lstat` rather than `exists` throughout, so a dangling junction whose target is gone is still detected.
- The unlink branch on entry type. A junction gets `unlinkSync`; a **real** directory is **moved aside** to `<folder>.replaced-<timestamp>`, never deleted, since it carries the plugin's own logs. (`rmSync(recursive)` on a Windows junction with a missing target silently no-ops.) The aside suffix must keep breaking the host's `*.sdPlugin` / `*.ulanziPlugin` scan pattern.
- `taskkill` exit codes: 0 stopped, **128 = not running**, anything else is a genuine failure. Collapsing the last two reports a refused kill as success, and the chain then builds and relinks under a host that is still running the old plugin and holding its files open.

**A warning printed inside a composite command is not a warning.** `relink` runs inside `switch-test-env`, behind `pnpm install && pnpm build`, so anything these scripts print scrolls past unread. Any destructive step added here should assume its own output is never read, and be reversible instead.

**The dev loop's order is not arbitrary.** `pnpm stop:<host> && pnpm switch-test-env:<host> && pnpm start:<host>`: the stop comes first because the relink runs straight after the build and a running host holds the plugin folder's files open, and the start last because a host reads its plugins directory at start only. A running host does not fail the build on the native addons (#1258: a loaded `.node` is moved aside into the package's `.locked-native/`). Not measured: a `bin/` dependency bump that changes `@resvg/resvg-js`'s binary while a host holds the old one, which may still fail.

## Dev voice packs (#1143, #1214)

- `dev-voices.mjs` — `pnpm dev:voices on|off|auto`: the per-worktree override of the machine-wide `IRACEDECK_DEV_VOICES` opt-in. `on` writes the gitignored `dev.local.json` marker, `off` writes `voicePacksRoot: false`, and `auto` removes the marker; a hand-picked path is kept or named, never overwritten silently. Each then rebuilds the three plugins and relinks only the deck hosts whose link already points at this worktree. **The marker change is transactional**: it is put back if the build fails, because a marker left changed claims a mode none of the built plugin folders is in, and every reader reads the BUILT config. It never takes the variable from `.env.local`, which a plain `pnpm build` would not see. Behaviour in `lib/dev-voices.mjs`.
- `assert-release-build.mjs` — the FIRST step of every plugin's `pack:plugin` script: exits 1 when the built plugin folder is a development build (`devVoicePacksRoot` in its `bin/config.json`, a development flag on (#1113), `Nodejs.Debug` in its manifest (#1338)) or cannot be read, naming the remedy. `pack:plugin` packs whatever is on disk, and on a maintainer's machine that is routinely a development build. PRESENCE of the key is the property, never its value. Behaviour in `lib/assert-release-build.mjs`.
- `lib/dev-local.mjs` — `resolveDevVoicePacksRoot(root, { env, fs })` is the one place the marker and the variable are combined (the marker wins when it says anything), shared by `dev-voices.mjs`, `@iracedeck/plugin-build`'s factory and `audio-assets`' `stage-dev-voices.mjs`, so the build cannot stage without pointing the plugin at the stage. Unlike `feature-flags.local.json`, both readers are strict: an unknown marker key throws, and the variable accepts exactly `1` and `0`. `dev-voice-root-guard.test.mjs` guards the properties that keep the mechanism build-time-only.

## Tests

`*.test.mjs` files are colocated here and run under the root vitest (`scripts/**/*.test.mjs` in `vitest.config.ts`). Each says in its header what it guards and why; the ones a change elsewhere is most likely to trip:

| Test | Holds |
| --- | --- |
| `package-test-scripts`, `test-package` | every package with tests to the two `test` scripts, which run the root suite filtered to it (#1021) |
| `manifest-actions-order` | alphabetical action order, unique names and the same action set in every plugin manifest (`ECOSYSTEM_SPECIFIC_ACTIONS` exempt from parity only) |
| `generate-action-profiles`, `release-hooks`, `generate-pack-reference` | the generator and release guards; the last reads a **built** `audio-scenarios`, so build first |
| `workflow-setup-node` | every `actions/setup-node` step to `.nvmrc`, and `.nvmrc` to one exact version (#1503) |
| `voice-pack-publish-workflow` | the between-releases publish to `master`, and its deploy to the commit it verified (#1392) |
| `voice-pack-tag-catalog-workflow` | every website deploy to a voice-pack catalog at or above the live one (#1613), by running the workflow step's own shell |
| `readme-feature-counts` | the counts in `README.md`, the website and `docs/index.md` to the manifest and the templates (#1271, `lib/feature-counts.mjs`) |
| `deck-image-funnel` | every key and dial draw to `BaseAction` (#1670) |
| `settings-write-funnel` | every plugin-side settings write to `ContextSettings` (#1794) |
| `sim-use-list` | every file of `iracing-actions` and `audio-scenarios` that imports an iRacing package to a named list; a new one needs a reason (#2077, `lib/sim-use-list.mjs`) |
| `resvg-lazy-load` | `@resvg/resvg-js` to its one lazy load, so a blocked binary cannot kill the plugin before it can log (#1694) |

The two workflow tests run steps extracted from the YAML through `lib/workflow-step-runner.mjs`, with Git's own bash (on Windows a bare `bash` can be WSL's). The source guards share one scanner, `lib/member-use-scan.mjs`; its `isTestFile` is held equal to `eslint.config.js`'s `tests()`. The two allow-lists of `readme-feature-counts` fail when an entry goes stale; `ECOSYSTEM_SPECIFIC_ACTIONS` and `resvg-lazy-load`'s `ALLOWED` do not, so take a dead entry off them by hand.

## Structure

- `lib/` — shared helpers with colocated `.test.mjs` siblings, each documented in its header. By concern:
  - **Changelog:** `changelog-parse`, `changelog-inline-html`, `changelog-data` (the dated-section parser and the What's New data, #1011), `changelog-fragments`, `changelog-composed` (the readers every artifact goes through), `changelog-fold` (#1386, #1398).
  - **Release:** `version-discovery` (also used by the manifest tests), `manifest-version`, `assert-release-build`, `release-flags`, `release-capture`, `packed-manifest`.
  - **Deck hosts:** `deck-hosts` (descriptors and path resolvers), `plugin-link`, `plugin-links` (link targets, shared with `claude-hooks/lib.mjs`), `host-control`, `stream-deck-app`, `env-local` (`.env.local`, shell wins).
  - **Builds:** `dev-local`, `rollup-logs` (`pluginBuildOnLog`, #1176) and `runtime-deps` (#1177), which stay here because `packages/plugin-build/src/plugin-rollup.mjs` imports them by relative path; `runtime-install-env`, `native-addon-build` (#1258), `spawn-shim` (below).
  - **Race Engineer (#1066):** `catalog-engine`, `pack-reference-data`, `lint-pack-run`.
  - **Test support:** `git-fixture` (#1818), `work-count` (#1891), both under `.claude/rules/testing.md`; `probe-lock` and `typecheck-probe` (the typecheck guard's lock and probe name, #1394, #1655).
- **Spawning a `.cmd` shim** (`pnpm`, `npx`, `tsx`, `streamdeck`) goes through `lib/spawn-shim.mjs`'s `spawnSyncShim(cmd, args, options)`, never `spawnSync(cmd, args, { shell: true })`: Windows cannot spawn a `.cmd` without a shell, and Node 24 deprecates an args array beside `shell: true` (DEP0190). It joins the arguments into ONE quoted command line on Windows and spawns directly elsewhere, and refuses an argument `cmd.exe` would not carry intact (a `"`, a `%`, a line break) rather than mangling it. `claude-hooks/lib.mjs`'s `run()` sends everything but `git`/`gh`/`node` through it.
- `radio-effect/` — self-contained ffmpeg clip-processing spike with its own README; not wired into any build.
- `local/` — Personal automation scripts, excluded from version control via `.gitignore`. Each developer can place their own scripts here without affecting the repository.
