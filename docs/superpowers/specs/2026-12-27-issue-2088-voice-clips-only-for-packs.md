# Voice clips are processed only where a pack is made, and packs are made on Linux

> **Issue:** [#2088](https://github.com/iracedeck/iracedeck/issues/2088) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

The issue has the measurements. This spec settles where clips are processed, which platform makes the packs, and how the release is ordered.

## 1. The plugin build stops processing voice clips

`@iracedeck/audio-assets` loses its `build` script, `prebuild.mjs` and `prebuildAudioAssetCache`. They warmed `.cache/<pipeline-hash>/voice/` so that three parallel plugin builds would not write the same file. Since #1034 stage 3 no plugin copies a voice, so nothing reads that cache in a plugin build.

- The turbo entry `@iracedeck/audio-assets#build` stays, without `outputs`. A package with no `build` script still has its inputs hashed into its dependents, as `iracing-actions` does today, so a changed sound effect still rebuilds the plugins.
- The packer, `stage:dev-voices` and the scenario harness already process what is missing from the shared cache. They keep doing so and need no change.
- **Cost accepted:** the first harness start, or the first `stage:dev-voices`, in a new worktree processes every clip. That is the work the build did before, now done only by whoever listens.

## 2. Packs are made on Linux x64, everywhere

The contract is that the release makes the same bytes as the committed catalog entry. `ffmpeg-static` 5.3.0 installs ffmpeg 7.0.2 on Linux and 6.1 on Windows, so the two platforms never agree. One has to be chosen.

Linux, because the packs committed today were made there, cloud threads (where packs are made now) run it, and its runner is about 2.5 times faster at this work. Nothing is released from the maintainer's PC (Niklas, 2026-12-27).

- `pack:voice` without a flag, the run that writes `catalog/` and `pack-records/`, refuses on any platform but `linux`/`x64`, before it encodes anything, and names a cloud thread or WSL as the way. `--no-catalog` and `--stage-only` still run anywhere.
- `scripts/publish-voice-packs.mjs` refuses there too, instead of failing on a mismatch after minutes of encoding.
- `packVoice()` itself does not check. The tests run it on every platform against temporary directories.

## 3. The release makes packs beside the plugins

`release-pack.yml` becomes three jobs:

1. `voice-packs` (`ubuntu-latest`): make, verify and, on a version tag, publish the packs.
2. `build-and-pack` (`windows-latest`): build and pack the three plugins, and upload them as artifacts.
3. `attach` (`ubuntu-latest`, version tags only): needs both, downloads the plugin artifacts and attaches them to the release.

The third job keeps today's guarantee that a voice-pack mismatch stops the release before a plugin is attached. The website deploy waits for the whole workflow, as now. Only the two jobs that write to a release get write access. `publish-voice-packs.yml` moves its `pack` job to `ubuntu-latest`.

**One change in order:** a pack can now be published although the plugin build fails. That is harmless: the live catalog is deployed only after both, so no user is offered it, and a re-run finds the archive published with the same bytes and skips it.

## Sim boundary

None: only build tooling changes, and nothing here reads a sim.

## Alternatives rejected

- **Cache processed clips in CI and keep the step.** The first build after a pipeline change, and every new worktree, would still pay in full, for clips the build never uses.
- **Pack on Windows and repack on the PC before each release.** It keeps the slow runner, adds a manual step to every release, and breaks again whenever a cloud thread makes a pack.
- **The same ffmpeg version on both platforms.** The binaries come from different builders and compilers, so equal bytes would still be unproven.
- **Skip packing when the version is already published.** Faster for a release with no clip change, but it drops the check that the runner can still make the bytes.

## Out of scope

- What else each stage builds needlessly (the website, the plugin job, the tests, `build:stream-deck`, spec-only pull requests): #2089.
- The minifier, which stays terser (Niklas, 2026-12-27).
- Any change to the clips, the pipeline identity or the pack format. Both packs keep their bytes.

## Testing

- **Dry runs on the branch, before the merge:** *Publish voice packs* with `publish` off and *Release - Build Plugins*. Both must pass, which shows that GitHub's Linux runner makes the committed bytes. The `attach` job runs only on a tag, so the workflow test covers its order and its file names, and the first real run is the 3.12.0 tag.
- **Suite:** the turbo input tests (a changed `sfx/` file still invalidates every plugin), the workflow tests, and the platform refusal in both scripts.
- **By hand:** a cold `pnpm build` leaves no `.cache/` in `audio-assets`, and the three built plugin folders hold the same files as a build of `master`.
