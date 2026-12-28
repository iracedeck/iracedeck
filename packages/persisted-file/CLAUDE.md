# @iracedeck/persisted-file

Where iRaceDeck's own files live and how they are written (#1741): the atomic replace, preserving a file aside before anything writes over it, the stale-temp sweep, the write-retry schedule and the `%LOCALAPPDATA%` path helpers. Node-only, zero dependencies, sim-neutral. Its consumers are the settings store (and the camera catalog's `cameras.json` through it), the replay session store, the engine for files several plugin processes share (`@iracedeck/shared-file-store`, #2111, under the track store and #1810's personal-best store), the track store's folder and the voice packs'. Decided in `docs/superpowers/specs/2026-11-29-issue-1741-shared-persisted-file-primitives.md`.

## Why a leaf, not part of `@iracedeck/settings`

- **Ownership.** While the discipline lived in the settings store, the replay and track stores borrowed one store's internals and kept their own copies, and one drifted: the replay store's identical-aside check never got #1036's unreadable-aside guard. In a leaf every store is one consumer, and a fix lands where all of them read.
- **Dependency weight.** `settings` pulls in the callout registry, the voice-pack grammar, `zod` and `semver`. A store that only writes a file atomically, or finds `%LOCALAPPDATA%`, takes none of that; with the path helpers here too, replay-store and track-store depend on no part of `settings`.
- **The `xhigh` surface stays visible.** Every decision in `preserveAside` and the atomic write is a decision about whether a user's file is written over, so the package is named in the `review-process` skill's `xhigh` row.

Not `logger` (its `./file-sink` writes logs, not stores), and never `fetch-utils` or `app-constants`, which the Property Inspector bundle takes and which must not import `node:*`. `settings` does not re-export any of these names: import them from here only.

## The surface

- `writeFileAtomic(path, text, { pid?, shouldReplace? })` (async, `node:fs/promises`; `shouldReplace` is asked once the temp is written, `false` removes the temp and leaves the file, and the answer is whether the file was replaced) and `writeFileAtomicSync(path, text, { variant, pid?, io? })`: mkdir -p the folder, write `<path>.<pid>.tmp` (or `<path>.<pid>.sync.tmp` for `variant: "sync"`), rename it over `path`; on any failure unlink the temp, best effort, and rethrow.
- `preserveAside(options)` → `PreserveAsideOutcome`: synchronous, never throws, logs nothing. It returns facts (`renamed`, `copied`, `identical`, `changed`, `failed` with `stage` `reread` or `preserve`, plus `planned`, `aside` and the rename, copy and unlink errors), and each store writes its own lines from them verbatim — their wording, level and order are the store's, and differ on purpose. `planned` is the name chosen before the first rename, so a store that logs `… → <aside>` before any syscall still can. Every path in an outcome is full.
- `sweepStaleTemps(options)` → one ordered list of `{ name, outcome: "removed" | "kept" | "failed", error? }`, in the folder's order, so a store logs per entry as it did. Never throws; a missing or unreadable folder is an empty list.
- `isoStamp(date)`, `WRITE_RETRY_DELAYS_MS`, `PersistedFileIo` and `nodePersistedFileIo` (track-store's old `TrackStoreIo`, generalised; it reaches `node:fs` at call time, so a store test mocking `node:fs` still reaches it).
- `resolveLocalAppData(env)`, `nonBlank(value)` and `ecosystemFolderName(platform)` (`stream-deck` → `Stream Deck`, `mirabox` → `Mirabox`, `ulanzi` → `Ulanzi`, an unknown id passed through; it was the settings store's `settingsStoreFolderName`). A set-but-blank variable counts as unset and the last resort is `homedir()`, so the path is always absolute.

The temp name is built in one place and parsed in one place, its exact inverse, both private to `temp-files.ts`; the identical-aside search is private to `preserve-aside.ts`. Exporting either would let a store rebuild half of a primitive beside it, which is the copy this package removes.

## The policy options

Every policy option is required, so each call site states its store's choice and a new store has to make one; `pid` and `io` are test hooks, defaulting to `process.pid` and `nodePersistedFileIo`.

- `naming: "stamped"` — the aside is `<stem>.<reason>-<iso>.json` (the stem is the file name less a trailing `.json`), copied with a plain copy: a same-millisecond collision overwrites rather than failing the preserve, which for the settings store would fail the read. `"free"` — the first of that name, `-1`, `-2` … that does not exist, copied exclusively, so a race lost after the check fails instead of overwriting. The copy mode follows the naming because the other two combinations are wrong.
- `afterCopy: "unlink-original"` — after `copied` or `identical`, try to remove the original so the next start does not preserve it again (settings, replay); a failure is `unlinkError`, never a failure. `"keep-original"` — leave it for the write that follows, which renames over it (the shared-file engine).
- `expectBytes` — re-read the file first and move it only while it still holds exactly those bytes; a file that is gone or changed is `changed` (classify again), another read error `failed`/`reread`. Only the shared-file engine passes it.
- `reason` — `corrupt`, or the shared-file engine's `mismatch`; the identical-aside check looks only at asides of the same reason, compares bytes (never decoded text), and takes an aside it cannot read as no match.
- The sweep's `liveWriters: "none"` removes every matching temp (replay); `{ ownPid, staleAfterMs, now }` keeps a temp of another running pid younger than `staleAfterMs` (the shared-file engine, whose folders every deck host shares). `base` says which file names are the store's own, `variants` which temp shapes it writes.

What each store passes, and what it does on each outcome, is decision 4's table in the spec.

## The funnel guard

`scripts/persisted-file-funnel.test.mjs` holds every package that depends on this one to it: no `rename`, `copyFile` or `cp` (or their `Sync` forms) or `promises` import from `node:fs` / `node:fs/promises` (or the bare `fs` specifiers) in a consumer's non-test source, and no namespace, default (`{ default as fs }` included) or dynamic import, `require`, re-export, or any other call given one of those specifiers (`createRequire(…)(…)`, `process.getBuiltinModule(…)`), which reach the same calls. Its one exemption is per name: `voice-packs`' directory promotion (`voice-pack-storage.ts`) may import `rename` by name and nothing else, and an entry whose file or listed name has gone fails the test. A red there is a copy of the discipline creeping back, never a reason to widen the exemption map. The guard refuses only moving and copying a file: a consumer that writes its store file in place (`writeFile`, `writeFileSync`, `open`) is not caught, because reads and other writes are legitimate and a ban on a name cannot tell them apart.

## Tests

`memory-io.test-support.ts` is an in-memory `PersistedFileIo` that counts and can refuse each operation; a real temporary folder covers what only the OS answers (a directory named like an aside, the exclusive copy race, a half-written temp). The internal helpers are reached only through the exported primitives.
