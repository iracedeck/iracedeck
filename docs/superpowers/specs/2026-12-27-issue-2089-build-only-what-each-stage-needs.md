# Each stage builds only what it needs, and a dev tag can be released

> **Issue:** [#2089](https://github.com/iracedeck/iracedeck/issues/2089) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

The issue has the measurements. This spec settles how each stage names what it builds, what stops that from going stale, and what a `-dev` tag does. All times are without voice clips, so after #2088.

## 1. Release: the plugin job builds the three plugins

`release-pack.yml` runs `turbo run build --filter="./packages/iracing-plugin-*"` instead of `pnpm build`. Turbo adds what the plugins depend on, so there is no list to keep. The website, the scenario harness and the usage endpoint are left out.

## 2. Website deploy: the site builds what it loads

`@iracedeck/website#build` waits for every package that `iracing-actions` depends on, although the site only reads some of its sources. Its `turbo.json` entry names the packages the site loads instead of `^build`.

A named list can go stale, and a missing package has stopped a site deploy twice (#1390, #1458). Two checks hold it:

- `scripts/turbo-inputs.test.mjs` already follows the imports of whatever a task runs. It also requires each workspace package it reaches to be among the task's dependencies, and names the missing one.
- CI builds the site first, with only those packages (section 3), so a gap fails the pull request and not the deploy.

## 3. Tests: the shards build what the suite reads, and one job builds everything

Each of the three test shards builds the whole repository today. The suite needs 20 packages and two generated files.

Those three builds are also the only place a pull request ever builds the plugins and the website, so they cannot simply be dropped. `ci-test.yml` becomes:

- **`Build everything`**, a new job: the website first, from only the packages it names, then the rest. On a push to `master` or `release/*` it saves turbo's cache.
- **The three shards** build the 20 packages and the two files with one script, `scripts/build-for-tests.mjs`, which holds the list. A test that starts to need another package fails in CI, and the script says to add it.
- **`Run tests`**, the required check, passes only when the build job and all three shards pass.

The build job runs beside the shards and is shorter than they are, so a pull request that changes code gets its result up to about 40 s sooner. It costs one more runner.

## 4. Spec-only pull requests: the checks pass without running

The required checks have to report, so the workflows cannot be skipped. Each job of `ci-test`, `ci-typecheck`, `ci-lint` and `ci-format` first asks `scripts/spec-only-change.mjs` whether the pull request changes anything besides `docs/superpowers/specs/**.md`, and skips the rest of its steps when it does not. That is the rule pushes already follow (#1466).

The script compares the merge commit with its first parent. When it cannot tell, everything runs. The *PR title and specs* check still reads every spec pull request.

## 5. `build:stream-deck` builds the Stream Deck plugin

It runs `turbo run build --filter=@iracedeck/iracing-plugin-stream-deck` and the restart. `build:ts` still builds all three.

## 6. A dev tag can be released

A `v*-dev*` tag fails today: every version tag publishes the voice packs, the publisher refuses a version that isn't sealed as released, and a dev version is never sealed.

- On a `-dev` tag the packs are made and checked but not published. Publishing would freeze a version that is still being tested. `-rc` and stable tags publish as now.
- The pack zips are attached to that tag's GitHub release beside the plugins, since the live catalog doesn't offer them yet and the tester installs them by hand.
- A release made for any tag with a dash is marked as a pre-release, so it never becomes the "latest" one the website's download links use.

## Sim boundary

None: only build tooling changes, and nothing here reads a sim.

## Alternatives rejected

- **Cache the node-gyp headers in the release** (30 to 50 s, in the issue). GitHub lets a tag's run restore only caches saved by the same tag or by `master`, and nothing on `master` runs that job. It would never find one.
- **Remove the website and plugin builds from CI.** Faster, but a broken plugin build would first show at the release.
- **Derive the test packages from the imports.** The tests also start scripts and read built files, which imports do not show.
- **`paths-ignore` for spec-only pull requests.** A required check that never starts blocks the merge.
- **An `-rc` tag for the tester.** It works today, but it publishes and freezes the packs before anyone has tested them.

## Out of scope

- The minifier, which stays terser (Niklas, 2026-12-27).
- The typecheck, which needs everything it builds.
- Which tag the tester gets, when it is cut, and the notes for it.

## Testing

- **Dry run** of *Release - Build Plugins* on the branch. The packed plugins hold the same files as those from the last run before the change.
- **Website:** built from a clean tree with only the named packages, and compared with the output of a full build: the same pages and assets, and any difference in the files explained.
- **Tests:** in a clean tree, the suite passes and skips exactly as many tests after `build-for-tests.mjs` as after a full build.
- **Spec-only check:** a unit test over real git fixtures (specs only, specs and code, a rename out of the folder, a shallow checkout), then the first spec pull request after the merge.
- **Dev tag:** a workflow test covers the conditions for `-dev`, `-rc` and stable tags. The first real run is the 3.12 dev release.
