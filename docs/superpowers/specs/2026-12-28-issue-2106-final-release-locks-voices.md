# Only a final release publishes and locks the voice packs

> **Issue:** [#2106](https://github.com/iracedeck/iracedeck/issues/2106) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

This changes one rule in two shipped specs, #1667 (sealing) and #2089 section 6 (dev tags). Both let an `-rc` version publish the packs. The rest of both stands.

## Decision

A version with any pre-release part (`-dev`, `-rc`, `-beta` and so on) neither seals nor publishes a voice pack. Only a final version does both.

| Step | `-dev` today | `-rc` today | Any pre-release from now on | Final |
| --- | --- | --- | --- | --- |
| Release hook checks the pack records | yes | yes | yes | yes |
| Release hook seals them as released | no | **yes** | no | yes |
| Tag run makes and verifies the packs | yes | yes | yes | yes |
| Tag run publishes them as `voices-<id>-<version>` | no | **yes** | no | yes |
| Packs and catalog attached to the tag's own release | yes | yes | yes | no |

- **The hook** (`scripts/release-hooks.mjs`) seals when semver finds no pre-release part, instead of when it finds no `dev` identifier.
- **The workflow** (`release-pack.yml`) passes `--publish` when the tag has no dash. That is the condition the same file already uses to attach a pre-release's voices and to mark the release as a pre-release, so one tag can no longer be a pre-release in one step and a final release in another.
- **The two agree on every tag that gets that far.** They could differ only on a final version whose build metadata has a dash (`3.12.0+a-b`), and the tag check before the publish already refuses build metadata.

If the two ever drift apart, the publisher still refuses a pack that isn't sealed, so the run fails and nothing goes out.

## What a tester sees

Nothing new. An rc plugin already reads the catalog on its own release first, and that catalog names the zips attached beside it, not the published ones. When a clip changes between rc.0 and rc.1, or between the last rc and the final, the pack keeps its version number and only its bytes differ. The plugin compares sha-256 and not version numbers, so it downloads the new pack at its first start (#2099).

## What we give up

An rc was a rehearsal of the real publishing step. That step now first runs for a pack version on the final tag. It has done so for every pack so far, since no rc has been tagged since packs were first published. If it fails, the plugins are not attached and the website is not deployed, and the run can be repeated. The *Publish voice packs* dry run still checks before the tag that GitHub reproduces the committed bytes.

## Sim boundary

None: this is release tooling, and nothing here reads or commands a sim.

## Alternatives rejected

- **Keep the lock on rc and bump the pack when a clip changes.** It works, but each fix leaves a published version nobody was offered, and an rc is where such fixes are expected.
- **Publish on an rc without sealing.** The published bytes would then be free to change in the tree, and the final tag would fail on the mismatch.
- **Name `rc` beside `dev` in both conditions.** A `-beta` tag would still publish. The rule is about final versions, so the condition says that.

## Out of scope

- Publishing a pack between releases with `pnpm seal:voice-packs`. It stays a deliberate step on `master`.
- The dev release 3.12.0-dev.0, which already behaves this way.
- The order of publishing and the plugin build within a final tag's run.

## Testing

- **Release hook:** in the fixture repository, `-rc.1`, `-beta.1`, `-dev.0` and `-rc.dev.1` check the records and leave them byte-untouched; a final version seals and stages them. The dry run says the same.
- **Workflow:** the test that evaluates the real conditions covers dev, rc, beta and final tags for `--publish`, the attached voices and the pre-release mark.
- **For real, by an agent:** `pnpm release:dry` with an rc and with a final version on the real tree. The rc lists no seal; the final lists both packs at 2.0.2.
- **By hand:** nothing for Niklas. The first rc then shows no new `voices-…` release on GitHub.
