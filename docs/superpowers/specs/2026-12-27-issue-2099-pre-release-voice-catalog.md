# A pre-release plugin installs the voices it was built with

> **Issue:** [#2099](https://github.com/iracedeck/iracedeck/issues/2099) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Builds on section 6 of the #2089 spec, which attaches the pack zips to a dev release. That spec has the tester install them by hand; this one removes that step.

## Decision

A pre-release carries its own voice catalog, and a pre-release plugin reads that one first.

### 1. The release

On a tag with a dash (`-dev` and `-rc` alike), `release-pack.yml` attaches `voice-catalog.json` and the pack zips to that tag's GitHub release.

- A new script writes the file from the committed `packages/audio-assets/catalog/` entries. It changes only each entry's `url`, to the zip on the same release. The version, size and sha-256 stay the committed ones.
- It refuses when the tag is not `v` plus the plugin version, since the plugin would then look at another address, and when a zip is missing or its sha-256 differs from its entry.
- It validates with the schema the plugin reads with, through the code that builds the website's catalog.
- The zips are attached first, then the catalog, then the plugins. Whoever can download the plugin can already get its voices.
- A dry run (`workflow_dispatch`) makes and checks the same file for the version on the branch and uploads it as an artifact.

A stable tag attaches neither. The website's catalog and the checks on it are untouched.

### 2. The plugin

The order in which the catalog service picks an address:

1. The `_devBaseUrl` override, as today.
2. When the plugin's version has a pre-release part: `https://github.com/iracedeck/iracedeck/releases/download/v<version>/voice-catalog.json`.
3. `https://iracedeck.com/voice-catalog.json`.

- **Only a 404 moves from 2 to 3.** It means this version has no catalog of its own, which is every local build of `master` before its tag. A timeout or any other failure is retried on the usual schedule. Falling back on those would replace the tester's new voices with older ones because GitHub was slow.
- **The cached ETag is tied to the address it came from**, and is never sent to the other one.
- **One info line** says that the plugin uses its pre-release's own catalog.
- `resolveVoicePackCatalogUrl` keeps its meaning (override or public address), so the override warning in the log stays right.

The launch step, download, sha-256 check, extraction and swap do not change. The launch step already installs or updates every catalog-installed pack whose digest differs from the catalog's, so the tester's voices update by themselves at the first start.

## What happens when the tester moves on

The plugin compares the sha-256 of what is installed with the catalog's, never the version number.

| From the dev release to | Result |
| --- | --- |
| Final 3.12.0, same pack bytes | Already up to date; nothing is downloaded |
| Final 3.12.0, clips changed, still called 2.0.2 | The digest differs, so the final pack replaces it |
| A second dev release | The same two rules, with that release's catalog |
| Back to 3.11.0 | The public catalog's 2.0.1 replaces it |
| Staying on the dev release after 3.12.0 is out | Keeps the voices that build was made with |
| Staying on it after the pre-release is deleted | The public catalog's packs |

No dev pack can stay behind: whichever plugin starts next puts its own catalog's pack in place.

## Who can get a pre-release voice

A stable version has no pre-release part, so its only address is the public catalog, as now. Nothing on the site names a pre-release pack.

**Accepted:** the three deck plugins share one voice folder. Someone running a dev build on one deck and a stable build on another, on the same PC, has each replace the other's pack when it starts (about 30 MB each time). A tester with two kinds of deck installs the dev build of both.

## Integrity

Unchanged. The catalog and the zips come over https from this repository's releases, where the packs already come from. The sha-256 and size are checked against the catalog, and a dev tag's packs must match the committed entries before anything is attached. The catalog moves from iracedeck.com to the GitHub repository for these builds, which is also where the tester got the plugin.

## Sim boundary

None: this is release tooling and voice-pack downloading, and nothing here reads or commands a sim.

## Alternatives rejected

- **A dev catalog on the website.** A dev tag would have to deploy the site, which today ships only from stable tags. One shared file would also have to serve every dev version at once, so a 3.13 dev release would change the voices of a 3.12 tester.
- **Voices inside dev builds.** The plugin grows from 5.5 MB to about 68 MB. It also doesn't work as the code is: bundled voices are copied only when the voice folder is empty, and the launch step would then replace them with the public 2.0.1. It would need two behaviour changes that only dev builds use.
- **The catalog compiled into the build.** No request is needed, but a local build of the same version would carry addresses that don't exist until its tag, and the plugin job would need the pack job's output.
- **Publishing the packs early.** It freezes a version that is still being tested, and the public catalog would then need plugin 3.12, which leaves new 3.11 users without a voice.
- **Unzipping by hand.** It works from reading the code, but it is a step in a hidden folder that is easy to get wrong, and it has to be repeated for every dev release.

## Out of scope

- How a tester hears about a new dev release, or updates to it from inside the plugin.
- Cutting the 3.12 dev release, and its notes.
- The loopback rule of the development override (#1106).

## Testing

- **Unit:** the address order for stable, dev and rc versions and with the override set; 404 against timeout and 5xx; the ETag never crossing addresses; every refusal of the script. A pin that a stable version makes exactly the request it makes today.
- **Workflow test:** which files each kind of tag attaches, and in which order.
- **Dry run on GitHub, public to nobody as a release:** *Release - Build Plugins* on the branch makes the packs and the catalog as artifacts.
- **The whole path with real packs, before the merge:** the real catalog service, installer and launch step run against the artifacts of that dry run and the published 2.0.1, with only GitHub's answers for the not-yet-existing release and the public catalog replaced. It goes 2.0.1 to dev, dev to final with the same bytes, dev to final with different bytes, and back to 3.11.0, checking the installed digest and the number of downloads each time.
- **By hand:** Niklas installs the first dev release himself before the link goes to a tester, and checks that the new callouts play. The pack zips are attached to the release, so installing by hand remains the way out if this fails.
