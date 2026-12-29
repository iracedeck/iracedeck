# @iracedeck/audio-assets

Voice lines for the Race Engineer, each voice's callout script, the radio sound effects (`sfx/`), and the ElevenLabs TTS generator that produces the voice clips.

See the `callout` skill for the end-to-end "how to add a callout" walkthrough that includes this package; the notes below cover the audio-assets-only mechanics.

## Where voice lines live

Each voice has its own `configs/<voice-id>.voice.json`. The filename stem is the voice id and the on-disk directory name (`voice/<voice-id>/...`), so the loader holds it to the pack format's own `packId` rule from `@iracedeck/callout-script` (#1134); once installed, the plugin refers to the voice as `<pack id>::<voice id>` (`default::default`, #1144). The generator auto-discovers every `*.voice.json` in `configs/`: a new voice is a drop-in file plus a manifest rebuild, no enumeration list anywhere.

Voice files are **self-contained**. Each carries its own `model_id`, `voice_settings`, other ElevenLabs options and its own `groups` map of entries. There is no shared root config: different models often need different settings. Per-entry overrides fall back to the voice's value when omitted (`EntrySchema` in `src/generate/config.ts` has the fields), and each feeds the per-entry hash, so flipping one invalidates only that entry.

Per-entry overrides fall back to the voice's value when omitted, so an individual line can pin a different model, language, normalization, etc. Supported per-entry override fields: `model_id`, `voice_settings` (shallow-merge), `output_format`, `apply_text_normalization`, `apply_language_text_normalization`, `optimize_streaming_latency`, `pronunciation_dictionary_locators`, `use_pvc_as_ivc`. Every audio-affecting override field feeds the per-entry hash, so flipping one on a single entry invalidates only that entry's cache.

Each entry:

- `name` — kebab-case file stem; the suffix `-01` reserves room for variants (`-02`, `-03`, …).
- `text` — the spoken line; `<break time="0.3s" />` inserts a natural pause. **No hyphens, dashes, ellipses, colons or semicolons** in `text`, `previous_text` or `next_text` (#1518): ElevenLabs reads each as a pause and often fills it with a hesitation sound ("ahhmm…"). Write a period where a pause is needed, even when the grammar then reads oddly (`"Change. You're behind"`), and drop the hyphen from a compound (`left front`, `double check`). The generator refuses such text, dry run included, and `src/clip-text.test.ts` fails on it. Two lists hold the exceptions by exact text (`src/generate/pause-marks.ts`): `pause-marks.grandfathered.json`, the clips cut before the rule, which only shrinks (the test freezes each voice's count); and `pause-marks.approved.json`, added to only when Niklas explicitly approves a take he has heard with the mark (#1643).
- `seed` (optional) — an integer sent with the request. **On new entries, omit it** (it defaults to `1`) or set `"seed": 1`, never an arbitrary value, which would look meaningful when it isn't. Bump it deliberately (2, 3, …) only when the clip doesn't sound right and you want a different take. On `eleven_v4` the same request returns different bytes each time, and a new seed is not guaranteed to change a short line audibly (#1643's test), so an approved take is kept as its file rather than trusted to come back on a re-cut. The seed feeds the entry hash, so changing it re-cuts just that clip.
- `previous_request_ids` / `next_request_ids` (optional) — clips that precede or follow this one, for continuous prosody. Either a `<group>/<entry-name>` reference, resolved per voice at generate time, or a raw ElevenLabs request id.

## The callout script — `scenarios`, `frames`, `pools`, `fragments` → `voice/<voice-id>/callouts.json` (#1064, #1065)

The same `configs/<voice-id>.voice.json` also carries the voice's **callout script**, under four optional top-level keys beside `groups`: `scenarios` (scenario id → what to say when the code-declared contract fires), `frames` (named open/close wrappers, `radio` by default), `pools` (aliases, usually absent) and `fragments` (sub-sequences several entries of the same script share). One file per voice, on purpose: it is what a pack author is handed. The grammar is `@iracedeck/callout-script`; the how-to and the vocabulary a script can reference live in the `callout` skill.

That file never ships (the ElevenLabs voice id, the TTS settings and every line of text stay here), so the four maps are **extracted** into a committed artifact inside the voice tree:

```bash
pnpm generate:callout-scripts     # every configs/*.voice.json → voice/<voice-id>/callouts.json
```

A voice that authors none of the keys still gets one, with empty maps: a valid, clips-only voice whose callouts are all skipped. The generator writes nothing until every voice has passed, and `src/callout-scripts.test.ts` fails when an artifact drifts from its config, naming the command. The post-edit hook runs it whenever a config is saved in a Claude Code session; run it by hand outside one, and commit the artifact with the config either way.

The artifact sits **inside** `voice/<voice-id>/` so it rides every path a voice already travels. It is not a clip: `manifest.json` never lists it, and the voice-pack service (`@iracedeck/voice-packs`) reads it beside the clips it admits.

## What ships is not the committed mp3 — the build-time tail trim, loudness gain and radio filter

The committed `voice/**/*.mp3` files are the **dry TTS source clips**, not what plugins play, and no build rewrites them. Every voice clip goes through `processClipIntoCache` (`src/build/index.mjs`), which runs ffmpeg **three times** on one in-memory snapshot of the source; the numbers and their reasons are on the descriptors in `src/presets.mjs`:

1. **Tail trim (#1643).** The clip is cut 20 ms (Niklas's choice after a listening test) after its speech ends. A click at the very end of the file is not speech and goes with the tail (#1714); never handle a wrongly cut clip with an exception list, change the numbers in `VOICE_TAIL_TRIM`. Leading silence is never touched, and it never adds silence: a trailing pad was tried and reverted (#1108). The cut is the same on every machine; the encoded bytes differ per platform, hence the Linux-only packing (*Voice packs* below).
2. **Loudness measurement (#1657).** One static gain brings the trimmed clip to `VOICE_LOUDNESS_NORMALIZATION.targetLufs` (−22 LUFS), clamped to ±12 dB; silence gets 0 dB. A failed measurement fails the clip: a gain is never guessed.
3. **Encode.** The gain, then `RADIO_ENGINEER_FILTER` (a 250–3500 Hz bandpass, a soft clip and a limiter), then a re-encode to 16 kHz mono 32 kbps. The gain sits **ahead** of the filter so every clip drives the soft clip and the limiter equally hard; otherwise two clips joined in one callout differ in tone as well as level.

So a clip always sounds different in-plugin than the source mp3: that is this pipeline, not a generation problem. Rejected alternatives: `docs/superpowers/specs/2026-11-08-issue-1657-voice-clip-loudness-normalization.md`. Third-party packs are not normalized.

**Loudness warnings.** A clip that hits the clamp or reads as silence gets `Voice clip <voice-id>/<group>/<clip>.mp3: measured …; fix the clip`. Fix such a clip at the source, never wave it through. A clip warns **only when the run re-encodes it**, so a warm cache prints nothing.

Processed outputs are cached under `.cache/<pipeline-hash>/`, named by `pipelineCacheKey()`: the hash of `PIPELINE_IDENTITY` (`src/build/index.mjs`: the filter, both descriptors, the encode args and the `ffmpeg-static` version) plus the host's platform and architecture (#2088). That identity is also the pack record's `inputs.pipeline` (*Voice packs* below), so anything new that moves a clip's output bytes is ONE JSON-safe field added there, never a separate key, and it marks every committed pack stale until re-packed. Per-file invalidation is **content-based** (a `<clip>.src.sha256` sidecar), never mtime, which a Windows copy carries over from the old file (#1143). **No build processes a voice clip** (#2088): this package has no `build` script, since no plugin ships a voice; the packer, `stage:dev-voices` and the scenario harness each process what they are missing. A cold full pass takes minutes, a warm one seconds.

`voice/<voice-id>/callouts.json` is copied as-is, bytes unchanged, never through ffmpeg. Only the file directly under the voice counts.

The turbo task `@iracedeck/audio-assets#build` runs nothing itself (#2088). Its `turbo.json` entry stays for its `inputs`, which put a voice or `sfx/` change in every plugin build's hash, and for its one dependency, `@iracedeck/callout-script#build`: the entry carries **no** `^build`, so without that edge nothing orders the grammar's `dist/` before a plugin's Rollup config loads `src/build/index.mjs`. The grammar and `ffmpeg-static` are `dependencies`, not devDependencies (#1375), because other packages run the `./build` entry that loads them; everything else here stays a devDependency.

Consumer surface (`package.json` exports): `./build` (`processAndCopyAudioAssets` and its Rollup plugin, `processVoiceTree` for one voice's subtree, `wipeProcessedCache`, the `VOICE_PACKS` / `BUNDLED_VOICE_IDS` registry; a foreign `srcRoot` needs its own `cacheDir`), `./presets`, `./manifest.json` (the authored manifest), `./manifest.bundled.json` (the slice a plugin carries), `./catalog/*.json`, `./voice/*/callouts.json` and `./sfx/*`.

## Voice packs — packing a voice for the catalog (#1034, stage 2)

`src/build/voice-packs.mjs` is the **one list** of the published packs: every entry goes to the catalog, and `bundled: true` additionally keeps the voice's clips in the plugin distributable. Since 2026-09-07 no entry is bundled, so **no plugin ships a voice** and `assets/audio/` is the `sfx/` tree alone. Re-bundling is not just the flag: since #1144 nothing reads a bundled voice's script, so it would speak no callout until that read is restored. A pack's `version` is its own, independent of the plugin's; bump it whenever the archive changes under a version that has been released. Each voice's label comes from its config.

```bash
pnpm --filter @iracedeck/audio-assets pack:voice                          # every pack in VOICE_PACKS
pnpm --filter @iracedeck/audio-assets pack:voice default                  # one pack
pnpm --filter @iracedeck/audio-assets pack:voice default --no-catalog     # stage + zip only, catalog entry and pack record untouched (#1143)
pnpm --filter @iracedeck/audio-assets pack:voice default --stage-only     # stage only: no zip, no catalog entry, no pack record (#1214)
pnpm seal:voice-packs default                                             # check, then seal the current version as released (#1667) — before a between-releases publish
pnpm --filter @iracedeck/audio-assets stage:dev-voices                    # stage every pack --stage-only, iff development voice mode is on at the default root (#1214); `pnpm stage:voices` from the root
```

`scripts/pack-voice.mjs` runs the pack's voices through the pipeline above, stages `voice-pack.json` + `voice/<voice-id>/…` under `dist/voice-packs/<id>/` (gitignored; the shape the scanner accepts, so a maintainer can sideload it), zips it to `dist/voice-packs/<id>-<version>.zip`, and writes the **committed** catalog entry `catalog/<id>.json` (bytes, sha-256, release URL) and beside it the **committed** pack record `pack-records/<id>.json` (below). It holds a pack to the scanner's own rules, imported from `@iracedeck/callout-script` rather than restated, before it stages: the scanner drops a voice with a bad script, so such a pack would install cleanly and be silent. The header says what each check is for. The archive is attached to its `voices-<id>-<version>` release by `scripts/publish-voice-packs.mjs`, never by hand (`.claude/rules/voice-pack-releases.md`).

**Committed and published packs are made on Linux x64 only (#2088).** `ffmpeg-static` installs a different ffmpeg per platform (5.3.0: 7.0.2 on Linux, 6.1 on Windows), so the same clips give different bytes on each, and the release job packs on Linux. A flagless `pack:voice` and `scripts/publish-voice-packs.mjs` refuse any other host before encoding (`src/build/pack-platform.mjs`); `--no-catalog` and `--stage-only` run anywhere. On Windows, pack in a cloud thread or in WSL.

**The packer is byte-deterministic, and that is the contract**: the catalog's `sha256` decides whether a user downloads, so new bytes from unchanged clips would make every user re-download the pack. Entry order, timestamps, compression and attributes are pinned (`src/build/pack-format.mjs`), and `.gitattributes` pins `*.json` to LF. `src/pack-voice.test.ts` packs twice through the whole pipeline and compares hashes, and runs the real schemas and scanner over the output. Re-run `pack:voice`, flagless so the entry and the record are written, after any clip, script, config `label` or pack-definition change, and commit `catalog/<id>.json` **and** `pack-records/<id>.json` together.

**`--no-catalog` and `--stage-only` leave the release contract alone** (#1143, #1214): the first stops after the zip, the second after the stage, and neither touches the entry or the record. So never reach for a flag when the entry genuinely needs regenerating. The development loop uses neither by hand: the `stage:dev-voices` turbo task (`scripts/stage-dev-voices.mjs`), which every plugin `#build` depends on, stages every pack while development voice mode is on at the default root. With the deck host running, the loop is edit → `pnpm stage:voices` → **Rescan voices** → drive; `pnpm build` restages too, but build with the host stopped and then start it. The mode's rules are in `platform-feature-flags.md`.

**The pack record: a stale entry fails `pnpm test` (#1667).** Each pack in `VOICE_PACKS` has a committed `pack-records/<id>.json`, written only by the flagless `pack:voice` run that writes its entry. It holds what the archive was built from (`inputs`: the pipeline, the archive format, the manifest, and each voice's clips and script), the archive's `sha256`, `packedOn`, and optionally `released: { version, sha256 }`. `src/build/pack-record.mjs` owns the computation and the four rules; the packer, the tests, the release hook and the publish script import it:

1. every published pack has a record, and no stray record exists;
2. the record matches the pack's definition and its catalog entry, and names an archive made on Linux x64;
3. the recomputed inputs equal the recorded ones, each differing part named;
4. with `released`, the version is at or above `released.version`, and when equal the `sha256` must still be `released.sha256`.

`src/pack-record.test.ts` holds the real tree to them, with no ffmpeg, network or git. A failure names the pack, the part and the fix:

- **A clip, the script or `voice-pack.json` drifted under a released version:** bump `version` in `src/build/voice-packs.mjs`, then re-pack.
- **Only `inputs.pipeline` or `inputs.archiveFormat` drifted** (an `ffmpeg-static` or `fflate` bump): re-pack first and bump only if the packer refuses, since a needless bump makes every user re-download.
- **The version is not released:** re-pack.

Inputs decide when a re-pack is due, bytes when a bump is: under a sealed version the packer writes neither file when the new sha-256 differs from the released one, and says to bump.

**Sealing.** `released` is written only by the release hook (`before:bump`, on a final version, never a pre-release, #2106) and by `pnpm seal:voice-packs [<id> …]`, which a publish between releases needs committed to `master` first; `--publish` refuses an unsealed pack. **A seal for a version that never shipped**: the hook seals before the tag, so if the tag is then declined, or its run fails before the pack upload, the record says `released` for a version nobody published. Check with `gh release view voices-<id>-<version>`: when there is no such release, or it has no archive asset, remove `released` from the record by hand in the same change that re-packs the pack, and say so in the commit. Never do it for a version that has its asset: that one is out, and gets the bump.

## Sound effects (`sfx/`)

`sfx/` holds the non-voice assets: the walkie-talkie tick pair and the ambient pit loop, which each voice's `frames` reference (and the background-volume test, as the fallback for a voice with no `radio` frame, #1124), the radar proximity tones (`sfx/radar/`) and the press sounds. Deliberately **not** radio-filtered: everything outside `voice/` is copied into the plugin output unchanged (`src/presets.mjs`), so the ticks and tones stay clean.

## Voices may diverge — the within-pack coverage check (issues #664, #1065)

Pools are derived per voice from the clips that actually exist, so voices do **not** need identical clip sets: a voice may record fewer or more `-NN` variants of a line, or omit a callout entirely, and wording can vary per voice.

What IS checked is that each voice's own script covers its own clips (`src/generate/script-coverage.test.ts`, #1065): (a) **orphans**: every `<group>/<base>` authored in a group the script addresses must be referenced by the script; (b) **dangling**: everything the script references must be authored, since a reference to nothing is a fire-time abort (#835); (c) a vacuity floor for the bundled voice. A group NO step addresses (`position-number`, `names`, the lap-time digits, …) is var-driven, drawn by a code resolver at fire time, and is skipped whole. A group a script addresses for some bases while a resolver produces the rest is declared in the test's `VAR_DRIVEN_BASES`, and a clip that is authored but never spoken on purpose in `DELIBERATELY_UNSPOKEN`, each with its reason and guarded against going stale.

The rules themselves are `@iracedeck/callout-script`'s `coverage.ts`, shared with `pnpm lint:pack` so the bundled voice and a third-party pack are held to the same ones; `src/generate/script-coverage.ts` is the glue from a config. The two allow-lists stay in the test because they are facts about the bundled voice, not rules: the linter carries none, so a lint of the bundled tree is not expected to be clean.

## Manifests

`generate.manifest.json` is the **generator's hash cache**: per-entry hash + ElevenLabs request id, used to skip unchanged entries and to decide what may be copied between voices. Keys are `voice/<voice-id>/<group>/<name>.mp3`. Don't hand-edit it; the one exception is a whole row, a retired clip's: the generator never prunes, so after removing an entry from a config, `git rm` the clip, delete the row, and rebuild the runtime manifest. The file is `JSON.stringify(manifest, null, 2)` plus a newline, so a parse → edit → write in Node shows only the rows meant.

**What the hash covers: an entry's own request, and nothing cascades (#1643).** `entryHash` hashes what the request sends, with the reference ids as their **raw** `<group>/<entry-name>` strings, never the hashes of the entries they name. So a seed bump or a text edit re-cuts exactly that clip. That is deliberate: a clip on disk is the take Niklas approved, and a re-cut is not guaranteed to return it, while under the old cascade one seed bump re-cut 1,698 clips. The consequence for a re-pick: **a re-cut entry's dependents keep their takes**, still conditioned on the superseded one. When Niklas hears that seam, re-cut the dependent on its own by bumping its own seed.

**A merge or rebase over an audio change conflicts here as one giant hunk, and keeping both sides is wrong in a way nothing reports.** The file is a per-clip cache keyed by clip path, so a union lets whichever branch is older win every shared row — and a stale hash is not a failure, it is a cache miss. Resolve it as a keyed union in which **master wins every shared row**, carrying over only rows your branch genuinely added. Then prove it with `pnpm --filter @iracedeck/audio-assets generate:dry-run`: the *would-generate* count must be **unchanged from clean master's** — whatever that number happens to be, since it is master's own staleness rather than a target — and your new clips must show up as extra *skipped*, not extra generated.

Nothing fails if you get this wrong: the cache only decides whether a clip is **re-cut**, never what ships. The bill arrives later and for someone else: one paid ElevenLabs call per lost row, a new take nobody has heard in place of an approved one, and a changed pack `sha256`. #474 is the worked example: a naive keep-both turned a handful of genuine re-cuts into 143.

`generate:manifest` writes both **runtime manifests**. `manifest.json` names every **authored** voice, for this package's generators and tests and the scenario harness. `manifest.bundled.json` names only the **bundled** slice, today the `sfx/` clips alone: it is what the plugins compile in (through `plugin-runtime`'s voice-pack phase), never `manifest.json`, so a plugin's manifest can never outgrow what its own build copies.

The bundled manifest is only the **built-in half** of what a plugin plays: installed voice packs contribute their own clips at runtime, reaching the engine as `voice/<pack id>::<voice id>/…` (#1144), and the engine consumes the union (`mergeManifests` in `@iracedeck/audio-scenarios`). Both list clips only, never a voice's `callouts.json`. Rebuild after adding/removing clips with:

```bash
pnpm --filter @iracedeck/audio-assets generate:manifest
```

## Generating clips

```bash
# Cost note: ElevenLabs is a paid API. Always scope by group to avoid re-cutting
# unrelated entries (the cache covers most of this, but new entries cost money).
pnpm --filter @iracedeck/audio-assets generate --group <group-name>

# Dry run reports what *would* be generated without spending API credit:
pnpm --filter @iracedeck/audio-assets generate:dry-run --group <group-name>

# Scope to a single voice when several exist:
pnpm --filter @iracedeck/audio-assets generate --voice default --group pit-actions

# Cut a SLICE of one large group — entry names, matched in the groups iterated.
# Added for #1127 so 21 of the 1,110 car numbers could be auditioned before the
# other 1,089 were paid for; the entries left out keep their manifest rows, so an
# unscoped dry-run afterwards still reports them as out of date, which is the truth.
pnpm --filter @iracedeck/audio-assets generate --voice default --group car-number --entry 0,1,2,09

# Import takes cut outside the generator (a trial's tree plus its trial-manifest.json)
# as manifest rows, so no later run re-cuts them. No API key; composes with --dry-run.
pnpm --filter @iracedeck/audio-assets generate --import <dir>
```

A live run requires `ELEVENLABS_API_KEY` in `.env.local` at the repo root (falls back to `.env`); a dry run and `--import` need no key. An argument the generator does not read refuses the run (#1643): a mistyped `--dryrun` used to start a paid one.

**How a run is ordered, and what it refuses or copies (#1643);** the rules in full are in `src/generate/run.ts` and `run-order.ts`:

- **Order.** Within each voice dependencies are cut first, and `default` runs before every other voice, so nobody orders passes by hand.
- **Refused:** an entry about to be cut whose referenced entry is out of date and not cut earlier in the same run, naming the scope that cuts it. Widen the scope or cut the dependency first. A cache hit is never refused or re-cut for a stale dependency.
- **Copied:** an entry whose request is identical to a take another voice already holds, conditioned on the same takes, is copied (clip and row) instead of requested, `WOULD COPY` in a dry run; never within one voice, where pool variants share a hash on purpose.
- **The dry run makes the same decisions**, so its counts are the live run's.
- **`--import`** writes nothing unless every take matches the config (entry, model, text, speaker, settings, seed) and would not be refused by a run; a trial that recorded no speaker or settings still imports, with a warning per voice (`src/generate/import-takes.ts`). It cannot be combined with `--voice`, `--group` or `--entry`.

**A failed manifest save never fails a clip (#1643).** Once a clip is on disk it counts as cut, whatever the save does; a failed save is retried and the next one writes the held rows. If the last one fails too, the summary names the clips on disk without rows and the CLI exits 1: re-run once the file is free, or the next run pays for them again.

See `README.md` for the full CLI flag reference.

## Adding an entry to an existing group

The most common case — a new callout in an existing family (e.g. another flag):

1. Add the entry to the group in `configs/default.voice.json` **and in every other first-party voice** — every voice `VOICE_PACKS` publishes, today `configs/shawn.voice.json`, the Terse pack (#999) — with that voice's own wording; a first-party voice makes every callout Default makes, and `bundled-scripts.test.ts` fails on a contract its script does not carry. Steps 2 and 3 cover every voice, `default` first; a Terse entry whose request is identical to Default's (text, settings, seed, and references resolving to the same takes) is copied from Default's take by the generator itself, reported as `WOULD COPY` — no paid call and no hand copy of the clip or its row (#1643). A third-party voice config *may* add the same `<group>/<entry-name>` key but doesn't have to — a voice without the clip just skips that callout (issue #664). Omit `seed` (or set `"seed": 1`) — never an arbitrary value.
2. Preview: `pnpm --filter @iracedeck/audio-assets generate:dry-run --group <group>` — it must report exactly the new entries as "WOULD GENERATE" or "WOULD COPY", none refused, and everything else as cache hits.
3. Generate scoped: `pnpm --filter @iracedeck/audio-assets generate --group <group>`.
4. Rebuild the runtime manifest: `pnpm --filter @iracedeck/audio-assets generate:manifest`.
5. Commit the new `voice/<voice>/<group>/<name>.mp3` clip(s) together with the regenerated manifests (`generate.manifest.json`, `manifest.json`, `manifest.bundled.json`) — clips are tracked in git.

## Adding a new group

1. Add the new top-level key under `groups` in `configs/default.voice.json` (the canonical voice) and in every other first-party voice, as in step 1 above (#999); a third-party voice may adopt the group later — parity is not required of it, issue #664.
2. Author the entries (text, no `seed` — or `"seed": 1`; conditioning fields per **Clips that join other clips** below).
3. Generate (scoped by `--group`), after a dry-run preview.
4. Rebuild the runtime manifest.
5. Point the callout at its clips: the `sequence` step in the voice's `configs/<voice-id>.voice.json` addresses them as `pool:<group>/<base>`, with a `pools` entry only where a name carries a decision. Every family is scripted since #1065, so there is no code-side pool to declare; the family's TypeScript file lists the `(group, base)` in its literal `<FAMILY>_CLIP_SOURCES`, and the coverage check above fails on a clip the script never references.

## Clips that join other clips — how ElevenLabs reads the conditioning fields (#1163, #1571, #1643)

A callout is clips played back to back, so every join is a seam the listener hears. ElevenLabs shapes a clip from the text around it, and these rules are what Niklas settled on 2026-11-01 while the compact lap-time readout was drafted, amended on 2026-11-15 for `eleven_v4` (#1643):

- **Every clip stitched to another has `previous_request_ids`; a standalone callout has none** (Niklas, narrowed 2026-11-16, #1643): a callout that is one clip with nothing spoken before it (`flags/black-01`), or a clip that opens its callout, has no seam to match. Without them a stitched clip is generated cold, and clips played together sound like different takes of the voice. Point them at the clip the new one really follows where that is fixed: a tail after a car number points at a `car-number` clip. Where the predecessor varies, point them at one fixed representative: a time after an intro points at `lap-time-last/intro-01`, and a "point …" tail at a minute-and-seconds phrase. Up to three ids. `previous_text` is not used: ElevenLabs ignores it beside `previous_request_ids`.
- **No clip has `next_text` (#1643).** On `eleven_v4` a clip generated with it is cut off mid-sound. A clip now ends naturally, and the build keeps the joins tight by trimming its tail (above). So a new group needs one take, whatever follows it.
- **Fewer, longer clips beat a chain of short ones.** Every join is a seam the listener can hear. The compact lap time is therefore intro + "one twenty three" (600 clips) + "point four five six" (1000 clips); an earlier draft of single words sounded unnatural to Niklas (2026-11-01). Spend clips to remove joins.
- **Read decimals digit by digit**, the way a timing screen is read aloud ("point four five six"), not in pairs ("point four fifty six"). The pair reading was tried and sounded unnatural.
- **A clip followed by a script `pause` ends its sentence: its text ends with a period.** It keeps its `previous_request_ids`. The fastest-lap "just took the fastest lap from you." is the case (`"pause:150"` follows). The one exception is a take cut to end a line, such as the thousandths phrase the first-party fastest-lap line ends its time on (#1688 spec, decision 3).
- **A clip stitched straight into the next one needs no period on `eleven_v4`** (Niklas, 2026-11-16, #1643), replacing the Flash-era rule. No clip is re-cut for this. A line re-worded later keeps its period when its followers were cut to follow a sentence end: `lap-time-last/intro-01`, "Previous lap was.", leads 600 clock clips that were not re-cut.
- **A period inside a clip's text reads as a pause.** Use one only where the line pauses. The same goes for hyphens, dashes, ellipses, colons and semicolons, which the generator refuses (#1518).
- **Seeds stay omitted or `1`.** Niklas changes a seed himself, after hearing a clip on the review page, when a take sounds wrong.
- **Reuse an existing group** before cutting a new one: the compact readout's seconds under a minute are #555's `lap-time-second`, already conditioned on their predecessors. A group whose clips carry a fixed lead word (every `car-number` clip says "car") cannot stand in for the bare figure.

The build cuts every tail to 20 ms, so a sentence end carries no gap of its own into the next clip: where a script wants a pause, it writes a `pause` step.

## Adding a new voice

1. Create `configs/<voice-id>.voice.json` with its own `id` (ElevenLabs voice id), `label`, `model_id`, `voice_settings`, and `groups`. The groups do **not** need to match `default.voice.json` — a partial voice loads fine and simply skips the callouts it lacks (issue #664), until step 5 makes it first-party. The only constraint is the coverage check above: every clip you author in a group your script addresses must be referenced by your script, and everything your script references must exist — a `<group>/<base>` the bundled voice lacks is fine when your script speaks it.
2. Run `pnpm --filter @iracedeck/audio-assets generate --voice <voice-id>` to render its clips into `voice/<voice-id>/...`.
3. Rebuild the runtime manifest. The runtime auto-discovers voices from the manifest's `voice/<id>/...` paths, so the new voice appears in the PI dropdown automatically.
4. Author the voice's callout script — `scenarios`, `frames`, `pools`, `fragments` in the same config — and extract `voice/<voice-id>/callouts.json` (the post-edit hook runs `pnpm generate:callout-scripts` in a Claude session; run it by hand otherwise). Without one the voice is clips-only: it loads, appears in the dropdown, and says nothing, because absent means skipped. Commit the artifact with the config; the freshness test insists.
5. Registering the voice in `VOICE_PACKS` (`src/build/voice-packs.mjs`) makes it first-party, and every first-party voice is held to script completeness (#999): add it to `FIRST_PARTY_SCRIPTS` and `CLIP_SOURCE_FLOOR` in `@iracedeck/audio-scenarios`' `bundled-scripts.test.ts`, which fails until you do and then fails on any contract its script does not carry. Third-party packs are not held to that — for them absence still means skipped. The pack reference and `lint:pack`'s engine keep reading the reference voice `default`.

## Conventions

- One group per callout family (flags, pit-actions, pit-status, track-conditions, …). Mixing families in one group makes the cost-scoping flag `--group` less useful.
- Variants use a `-NN` suffix (`blue-01.mp3`, `blue-02.mp3`). A pool is *all clips sharing a base name* — every `voice/<voice>/<group>/<base>-NN.mp3` **plus the bare `<base>.mp3`** (issue #836: a bare value clip like `position-number/7.mp3` is a size-1 pool) — derived per-voice from the runtime manifest (issue #664), so **adding or removing a variant is just adding or removing an entry + clip**: no pool edit, no code change. Playback picks uniform-random with a no-immediate-repeat guard (not in numeric order).
- Value clips (numbers, temperatures, speeds, names, lap-time digits) define their own speakable range by existing (issue #836): there are no code-side bounds or clamps, so widening a range is purely a generate-clips job.
- **One take per driver name (#2178).** The first-party voices record a name once, in `names`, as "Brad," with the comma, and both voices share the take. Lines put it first or right after a short opener, through `driver.name`; Niklas compared the ways of recording a name for inside a sentence and none sounded right, so reword the line, never add a take. A name read wrong is respelled in its `text` (`Kshishtof,`). The four whole-greeting groups in `DRIVER_NAME_GROUPS` are for other packs; never record them here again.
- **Driver-name aliases, not duplicate clips (#1580).** A new spelling that is said like a name already in the list (the #1335 homophone check) gets a `DRIVER_NAME_ALIASES` entry in `packages/callout-script/src/driver-name-aliases.ts` (`geoff` → `jeff`) instead of a clip of its own: it is selectable in the Your Name dropdown and spoken with the canonical's clips. A spelling said differently is a name of its own, unless it is close enough to call another driver by (`tomi` → `tommy`): that goes in `CLOSE_DRIVER_NAMES` beside it, which Your Name never offers (#2178). The generator refuses an entry that is an alias, and `src/driver-names.test.ts` holds every published voice to recording every canonical of both maps and no spelling from either. Neither applies to a third-party pack. Removing a first-party alias's clips changes both archives, so it is a pack `version` bump with a `minPluginVersion` that carries the map.
- The `<group>/<base>` pair is the stable identifier — a voice's script addresses pools by it (`pool:<group>/<base>`, or through a named `pools` alias onto it), and a code var resolver returns it as `poolRef(group, base)`, so renaming a base is a breaking change for every script that references it. A rename is also a generator-cache migration: rekey the `generate.manifest.json` paths, refresh the stored hash of every entry whose `previous_request_ids`/`next_request_ids` reference the renamed entries (the raw reference strings feed the entry hash, so the new name changes each direct referrer's hash, though nothing cascades past it), and prove zero re-cuts with `generate:dry-run` — the #837 acknowledgment migration is the worked example.

## Known re-render triggers

Adding a new audio-affecting field to `EntrySchema` that feeds the hash invalidates every entry's cache. So does a voice-level change (`model_id`, `voice_settings`, the ElevenLabs voice id) for every entry of that voice, and any change to the hash's shape for every voice. A re-cut is not guaranteed to match the approved take, so a mass invalidation costs a full re-listen as well as the credit. Don't add hashed fields casually.
