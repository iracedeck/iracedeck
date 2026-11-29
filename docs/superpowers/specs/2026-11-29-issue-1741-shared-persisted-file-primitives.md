# One set of persisted-file primitives for every store

> **Issue:** [#1741](https://github.com/iracedeck/iracedeck/issues/1741) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## The problem

Three stores write user files with the same discipline, and each holds its own copy of it: `packages/settings/src/settings-store.ts` (the global settings, and since #1653 the camera catalog's `cameras.json`, which `deck-iracing` writes through the same `createFileSettingsStore`), `packages/replay-store/src/replay-session-store.ts` and `packages/track-store/src/track-store.ts`. The copies are the atomic temp-and-rename write, moving a corrupt file aside with a copy fallback when the rename is refused, the byte compare that finds an identical older aside, `isoStamp`, and (in two of the three) a stale-temp sweep. Only `WRITE_RETRY_DELAYS_MS` is shared.

One copy has already drifted. #1036 taught the settings store that an older aside it cannot read is "not a match" (`settings-store.ts`, `findIdenticalAside`, `readFile(…).catch(() => undefined)`); the replay store had copied `findIdenticalAside` the day before and still calls a bare `readFileSync` on each aside (`replay-session-store.ts:358-369`). So when a corrupt `session_<id>.json` cannot be renamed and one older `session_<id>.corrupt-*.json` cannot be read (locked, or a directory by that name), the read throws into the copy-failure branch, `moveAside` returns false, the session is `"unwritable"`, and its markers, laps, greens, session starts and incidents are never written for the rest of the connection. Track-store has the guard, as a `try … catch`.

The deliberate differences between the three are held only by prose (the stores' `CLAUDE.md` files and source comments): track-store keeps the original after a copy, picks a free aside name and re-reads the file before moving it. And a fourth store is already specified to build on the shared discipline: #1810's `@iracedeck/personal-best-store` (3.13.0) says "This package writes none of it. #1741 must merge first." Without this issue it would be the fourth copy.

The same holds one level up, for where the files live. `resolveLocalAppData` and `nonBlank` are in `settings-store.ts` and imported by replay-store and track-store, which is the only reason besides `WRITE_RETRY_DELAYS_MS` that either depends on `@iracedeck/settings`; `voice-packs/src/voice-packs-path.ts` keeps a hand mirror of both ("mirror the settings store's resolver exactly", lines 26 and 33).

## Decisions

### 1. The primitives live in a new leaf package, `@iracedeck/persisted-file`

A zero-dependency, Node-only, sim-neutral package at `packages/persisted-file/`: where iRaceDeck's own files live and how they are written. It holds the primitives of decision 2, the `PersistedFileIo` seam, `isoStamp`, `WRITE_RETRY_DELAYS_MS` (the write discipline's schedule, not a settings fact) and the three path helpers of decision 8. Per the repo's one-import-path rule, `@iracedeck/settings` stops exporting every name that moves rather than re-exporting it. The decision and its reasons go in the leaf's module header and its `CLAUDE.md`, as the issue asks.

Its importers: `settings` (the store's write path and `resolveSettingsStorePath`'s path helpers), `replay-store` and `track-store` (the write discipline, the retry schedule and the path helpers, so both drop their `settings` edge entirely), `voice-packs` (the path helpers, deleting its mirror), and later #1810's store. The #1810 spec lists `settings` among that store's dependencies; with this package it needs none, and the PO amends that spec to drop it.

Why not inside `@iracedeck/settings`, the dependency both newer stores already have:

- **Ownership, which is how the drift happened.** While the discipline lives in the settings store, the other stores are borrowers of one store's internals: the replay store's header says its discipline "follows" `settings-store.ts`, and that sentence is exactly what stopped being true. In a leaf, the settings store is one consumer among five, and a fix lands in the one place every consumer reads.
- **Dependency weight and direction.** `settings` depends on `app-constants`, `callout-script` (the voice-pack grammar), `callout-settings` (the Race Engineer opt-in registry), `zod` and `semver`. A store that only needs to write a file atomically, or to find `%LOCALAPPDATA%`, should not take the Race Engineer's callout registry into its graph, nor depend on the global-settings package for it. With the path helpers moved too, replay-store and track-store depend on no part of `settings` at all.
- **A fourth store, and a second sim.** #1810's store is sim-neutral and needs track-store's policy (one folder for every deck host). It, or a second sim's store, gets the whole discipline and the folder rules by depending on a package with no dependencies. A second sim alone does not decide the question, since `settings` is sim-neutral too; the two points above do.
- **The xhigh surface stays visible.** Every decision in the leaf's write primitives is a decision about whether a user's file is written over, so the settings store's write path now runs through it. A package of its own can be named in `code-review.md`'s `xhigh` row; a module inside `settings` would be reviewed at whatever level the rest of a diff there takes.

It is not part of `@iracedeck/logger` (whose Node-only `./file-sink` entry writes logs, not stores) and not `fetch-utils` or `app-constants`, which the Property Inspector bundle takes and must never import `node:*`.

### 2. The primitives and their API

Each primitive is parameterised by the file it serves; the aside stem and the temp names are derived from the file's own name, so a store cannot name them inconsistently. The stem is the file name less a trailing `.json` (`global-settings`, `cameras`, `session_<id>`, `track_<id>`; an `IRACEDECK_SETTINGS_PATH` override not ending in `.json` keeps its whole name, as today), which is exactly what each store derives today.

The exported surface:

```typescript
/** The synchronous file operations the primitives use; track-store's `TrackStoreIo`, generalised. */
export interface PersistedFileIo {
  readBytes(path: string): Buffer;
  writeText(path: string, text: string): void;
  rename(from: string, to: string): void;
  unlink(path: string): void;
  copy(from: string, to: string, options: { exclusive: boolean }): void;
  mkdirp(path: string): void;
  readdir(path: string): string[];
  exists(path: string): boolean;
  mtimeMs(path: string): number;
  isProcessAlive(pid: number): boolean;
}
export const nodePersistedFileIo: PersistedFileIo;

/** `2026-11-29T10-11-12-345Z`: an ISO time with `:` and `.` replaced, safe in a Windows file name. */
export function isoStamp(date: Date): string;

/** Atomic replace: mkdir -p the folder, write the temp file, rename it over `path`; on any failure unlink the temp (best effort) and rethrow. */
export function writeFileAtomic(path: string, text: string, options: { pid?: number }): Promise<void>; // the "plain" temp
export function writeFileAtomicSync(
  path: string,
  text: string,
  options: { variant: "plain" | "sync"; pid?: number; io?: PersistedFileIo },
): void;

/** Preserve the file at `path` under `<stem>.<reason>-<iso>.json` before anything writes over it. Never throws. */
export function preserveAside(options: PreserveAsideOptions): PreserveAsideOutcome;

/** Remove temp files a crashed process left, per the live-writer policy. Never throws. */
export function sweepStaleTemps(options: SweepStaleTempsOptions): SweepStaleTempsResult;
```

```typescript
export interface PreserveAsideOptions {
  path: string;
  /** The aside's kind: `corrupt`, or track-store's `mismatch`. */
  reason: string;
  /** The stamp in the aside's name. */
  now: Date;
  /** "stamped": `<stem>.<reason>-<iso>.json`, copied with a plain copy. "free": the first of that name, `-1`, `-2` … that does not exist, copied exclusively. */
  naming: "stamped" | "free";
  /** After a copy (or an identical aside found): try to unlink the original, or leave it for the write that follows. */
  afterCopy: "unlink-original" | "keep-original";
  /** When given, re-read the file first and move it only while it still holds exactly these bytes. */
  expectBytes?: Buffer;
  io?: PersistedFileIo;
}

/**
 * Every path here is a full path. `planned` is the aside name `preserveAside`
 * chose before its first rename; `aside` is where the file is preserved now
 * (`planned` for `renamed` and `copied`, the older aside for `identical`).
 */
export type PreserveAsideOutcome =
  | { kind: "renamed"; planned: string; aside: string }
  | { kind: "copied"; planned: string; aside: string; renameError: unknown; unlinkError?: unknown }
  | { kind: "identical"; planned: string; aside: string; renameError: unknown; unlinkError?: unknown }
  /** Only with `expectBytes`: the file is gone or holds other bytes now, so no name was planned. Classify again. */
  | { kind: "changed" }
  /** Only with `expectBytes`: the re-read failed before a name was planned. The original must not be written over. */
  | { kind: "failed"; stage: "reread"; error: unknown }
  /** The copy fallback failed (re-reading the original, listing the folder, or copying). The original must not be written over. */
  | { kind: "failed"; stage: "preserve"; planned: string; error: unknown; renameError: unknown };

export interface SweepStaleTempsOptions {
  directory: string;
  /** Whether `fileName` is one of this store's own files (`session_\d+\.json`, `track_\d+\.json`). */
  base: (fileName: string) => boolean;
  /** The temp variants this store writes. */
  variants: ReadonlyArray<"plain" | "sync">;
  /** "none": remove every match. Otherwise keep a temp whose pid is another running process and that is younger than `staleAfterMs`. */
  liveWriters: "none" | { ownPid: number; staleAfterMs: number; now: Date };
  io?: PersistedFileIo;
}

/** One entry per matching temp file, in the order the folder listed them. */
export type SweepStaleTempsResult = Array<{ name: string; outcome: "removed" | "kept" | "failed"; error?: unknown }>;
```

Module-internal, never exported, and tested through the exported primitives (Testing):

- `tempPathFor(path, pid, variant)`: `<path>.<pid>.tmp` ("plain") or `<path>.<pid>.sync.tmp` ("sync"), the one place the temp name is built.
- `parseTempName(name)` → `{ file, pid, variant } | undefined`: its exact inverse, the one place a temp name is read. The sweep asks it of every name in the folder and then asks `base(file)` and `variants`, so a writer and its sweep cannot disagree on what a temp is.
- `findIdenticalAside`: an existing `<stem>.<reason>-*.json` sibling whose bytes equal the original's, an aside that cannot be read being no match. Exported, it would invite a store to run half of the preserve step itself, which is the copy this issue removes.

`preserveAside` does what the three `moveAside` bodies do today, in this order: with `expectBytes`, re-read the file (`ENOENT` → `changed`, another error → `failed`/`reread`, different bytes → `changed`); plan the aside name (`planned`); try the rename (`renamed`); on refusal, read the original's bytes (the re-read ones when `expectBytes` was given), look for an identical aside, copy to `planned` when there is none (exclusive under `free` naming), then apply `afterCopy`, reporting an unlink failure in the outcome and never as a failure. Any throw in the copy fallback is `failed`/`preserve`. The identical-aside check carries the unreadable-aside guard for every consumer; it compares bytes, never decoded text.

**The primitives log nothing.** Each store's lines, their levels and their order are part of what it keeps (decision 4), and they differ on purpose: the settings store's lines are errors read before the banner is raised, track-store's are warnings with the aside's path, the replay store's say the session runs in memory. So a primitive returns facts (which branch, the planned name, the aside, the rename, copy and unlink errors) and the store writes its own lines from them, verbatim. `planned` exists for exactly this: the settings and replay stores write `Corrupt … file <path> → <aside>` naming the aside before any syscall today (`settings-store.ts:356` and `:370`, `replay-session-store.ts:618` and `:621`), and every outcome either of them can receive carries it, since neither passes `expectBytes`. Every path in an outcome is full; a store that logs a bare name today (`Identical aside: <name>`, track-store's `an identical copy is already preserved as <name>`) takes its `basename`. The one thing that moves is when a line is emitted relative to the syscalls, since the store now writes its lines after `preserveAside` returns; the text, level and order of every line are unchanged.

**`naming` decides the copy mode.** A free name was just checked absent, so the exclusive copy turns a lost race into a failure rather than an overwrite; a stamped name keeps today's plain copy, because making it exclusive would turn a same-millisecond collision into a failed preserve, which for the settings store means a failed read. The two never vary independently, so they are one option.

**Every policy option is required.** `naming`, `afterCopy` and the sweep's `liveWriters` have no defaults, so each call site states its store's choice and a fourth store has to make one. `pid` and `io` default to `process.pid` and `nodePersistedFileIo`; they are test hooks, not policy.

**The sweep's result is one ordered list**, because the replay store logs each removal and each failure as it meets them, interleaved in the folder's order; a store walks the list and writes its own line per entry, so that order holds. `kept` entries (another live writer's temp) are listed so a store can say so at debug if it wants to; today neither store logs them. An unreadable or missing folder yields an empty list; a failure on one name (its unlink, or reading its mtime) is a `failed` entry and never stops the sweep.

The default io calls `node:fs` at call time, and `writeFileAtomic` uses `node:fs/promises`, so the stores' existing module mocks still reach them (decision 7).

### 3. Synchronous aside primitives; the atomic write in both forms

The aside primitive and the sweep are synchronous only. The replay store's load is synchronous by contract (the actions read the record in the tick the session appears) and track-store's I/O is synchronous throughout, so both must call them synchronously; an async twin of an algorithm with this many branches is exactly the second copy that drifts. The atomic write exists in both forms, because the forms are short and the async one is load-bearing: the replay store rewrites a record of megabytes every few seconds and must not block the main thread for it, and the settings store's debounced writes are async today.

**The settings store's move-aside becomes synchronous.** This is the one deliberate change to its behaviour, and it changes no file outcome. Its `load()` keeps its async signature and its async read of the file; only the move-aside step, which runs on a rejected file before the store is ready, calls the synchronous `preserveAside` instead of awaiting `rename`, `readdir`, `readFile`, `copyFile` and `unlink`. It runs at most once per start per file, on a settings or camera-catalog file of kilobytes (a broadcaster's catalog reaches a couple of hundred), and a refused rename on Windows fails at once rather than waiting on the lock. Nothing else in the process writes that file while it runs (the store is not ready, so nothing has saved), and a synchronous step can no longer be cut half-way by an exit between two awaited calls, so it has strictly fewer intermediate states than today.

### 4. What each store keeps exactly as today

The settings store's write path is reviewed at `xhigh`, because a wrong decision there destroys settings the user cannot get back, so every behaviour is listed. The stores' pending, debounce, retry and flush logic does not move (Out of scope); only the file operations named here change hands.

| | Settings store (`global-settings.json`, `cameras.json`) | Replay store (`session_<id>.json`) | Track store (`track_<id>.json`) |
| --- | --- | --- | --- |
| Async write | `writeFileAtomic`, temp `<path>.<pid>.tmp` | `writeFileAtomic`, temp `<path>.<pid>.tmp` | none |
| Sync write | `flushSync` → `writeFileAtomicSync`, `variant: "sync"` | `flushSync` → `writeFileAtomicSync`, `variant: "sync"` | every write → `writeFileAtomicSync`, `variant: "plain"`, injected `pid` |
| Text written | pretty JSON plus newline, UTF-8 | compact JSON plus newline | compact JSON plus newline |
| Aside reasons | `corrupt` | `corrupt` | `corrupt`, `mismatch` (identical-aside check per reason) |
| Aside stamp | `new Date()` at the rejection | the injected `now()` | the injected `now()` |
| `naming` | `stamped` | `stamped` | `free` |
| `expectBytes` | none | none | the bytes that were classified |
| `afterCopy` | `unlink-original` | `unlink-original` | `keep-original` (a write always follows) |
| On `failed` | throw the error: the read fails closed and is retried on the load back-off (#1036) | the record is `"unwritable"` for the connection | the write returns `retry`; `reread` logs its own debug line first |
| On `changed` | not possible | not possible | classify again (up to `RECLASSIFY_ATTEMPTS`) |
| Stale-temp sweep | none | at create, `base` matching `session_\d+\.json`, variants plain and sync, `liveWriters: "none"` | at create, in every sim folder the store enumerates, `base` matching `track_\d+\.json`, variant plain, `liveWriters: { ownPid: pid, staleAfterMs: TRACK_STORE_STALE_TEMP_MS, now }` |
| Retry schedule | `WRITE_RETRY_DELAYS_MS` | the same, for writes and for an unreadable file's reload | the same |

And beyond the table:

- **Settings store.** `load()` still answers `undefined` for `ENOENT`, throws any other read error, decodes a UTF-8 or UTF-16LE BOM, and runs `validate` inside the parse `try`. Its lines keep their text, level and order: the "could not be parsed …; moving it aside and …" error (with the line and column when there is one) before `preserveAside`; then, **first** after it, the `Corrupt settings file <path> → <aside>` debug line, written from `outcome.planned`; then exactly today's branch lines ("could not be moved; preserving as copy instead", or "an identical copy is already preserved" with `Identical aside: <basename(aside)>`, then `Copy fallback: <renameError>`, then `Corrupt original could not be removed: …` when `unlinkError` is set; or "could not be preserved; treating it as unreadable so it is never overwritten" with `Copy also failed: …`). `preservedAt` is `outcome.aside`: the new aside, or the identical one's full path. `onRejected` is called after the preserve and a throw from it is swallowed. A file that cannot be preserved fails the read and is never reported as "no file". The camera catalog's `cameras.json` gets all of this unchanged, through the same function. The async write creates the folder before its `try` today and the shared one inside it, so a folder that cannot be created now also attempts to unlink a temp file that was never written; that unlink fails and is swallowed, and the error thrown is the same.
- **Replay store.** The move-aside writes its "is not valid; moving it aside" error, then, first after `preserveAside`, the `Corrupt replay session file <path> → <aside>` debug line from `outcome.planned`, then today's branch lines; its `true` / `false` keeps its meaning, apart from the fix (decision 5). The stale-temp sweep runs once in `createReplaySessionStore`, still touches only its own temp names, and writes its debug line per `removed` and per `failed` entry in the result's order.
- **Track store.** `TrackStoreIo` becomes the leaf's `PersistedFileIo` (its `copyExclusive` becomes `copy(…, { exclusive: true })`), still passed as the store's `io` option, and `nodeTrackStoreIo` becomes `nodePersistedFileIo`; neither name is exported from track-store any more. The sweep still enumerates only folders `isTrackDataSim` accepts, nothing at the root, and keeps a live, young temp of another process; its debug lines follow the result's order. Its warn and debug lines are unchanged, including the `Move-aside rename failed` debug line, which it writes before the copy lines as today, and the `preserved as <aside>` lines, which name the full path as today.

### 5. The replay store's fix comes with the move

Once the replay store calls `preserveAside`, an older aside it cannot read is no match, the corrupt file is copied aside, `moveAside` returns `true` and the session is written as usual. No replay-specific code is needed beyond the call; that is the point of having one copy. It is user-facing (a session that silently stopped saving now saves), it shipped in released versions, and so it gets a **Bug Fixes** fragment, `changelog.d/1741-replay-session-keeps-saving.md`, weight 20 (a narrow precondition). Draft for the documenter, final wording theirs:

```markdown
---
category: Bug Fixes
weight: 20
---

A replay session whose damaged file could only be copied aside now keeps saving its markers, laps and incidents when an older copy of that file cannot be read.
```

### 6. A guard holds every consumer to the primitives

A copy that could drift is a consumer moving or copying a file itself. `scripts/persisted-file-funnel.test.mjs`, after `scripts/deck-image-funnel.test.mjs` (#1670), reads every workspace `package.json` and scans every non-test source of each package that lists `@iracedeck/persisted-file` in its `dependencies`, `devDependencies` or `peerDependencies`, the leaf itself excepted. So the guarded set is derived, never hand-kept: #1810's store is guarded the day it takes the edge. Under the module specifiers `node:fs`, `node:fs/promises`, `fs` and `fs/promises` it refuses, naming file and line:

- a named import of `rename`, `renameSync`, `copyFile`, `copyFileSync`, `cp`, `cpSync` or `promises` (aliased or not, type-only imports aside);
- a namespace import (`import * as fs from "node:fs"`) or a default import (`import fs from "node:fs"`), which reach every one of them;
- a dynamic `import()` or a `require` of any of those specifiers.

**One named exemption, with its reason in the test.** `voice-packs` takes the leaf edge for the path helpers (decision 8), and `voice-packs/src/voice-pack-storage.ts` imports `rename` from `node:fs/promises` to promote a staged voice-pack directory and move a superseded one to `.trash`: moving installed content between directories, not replacing a persisted file. It is listed in the test's exemption map, file to reason, and a stale entry (a file that no longer exists or no longer makes a refused import) fails the test, so the map cannot outlive its reason. This is the one case where the derived set reaches a package that is not a store; any other is a decision to take to the PO, never the fix for a red test.

Positive controls, planted in a temporary directory with their own `package.json` files (never under `packages/`, which is the pnpm workspace), as `deck-image-funnel.test.mjs` does: one per refused shape, each under each of the four specifiers, reported exactly once; the same shapes in a test file, not reported; a named import of an allowed name (`readFileSync`), not reported; the same shapes in a package that does not depend on the leaf, and in the leaf itself, not scanned; and a stale exemption entry, failing.

### 7. The stores' tests keep their meaning; only their mechanism may change

Every existing test of the three stores stays, with the same assertions. The settings store's copy-fallback tests force a refused rename by `vi.doMock("node:fs/promises")`; since the move-aside now runs through the leaf's synchronous io, those tests force it through `node:fs` (or an `io` test hook) instead. That edit is mechanism only, and the diff of each store's test file is reviewed as such. The replay store's tests mock `node:fs` for the whole worker and should need no change; track-store's rename `copyExclusive` to `copy`. The `settingsStoreFolderName` tests in `settings-store.test.ts` move to the leaf with the function (decision 8), unchanged but for its name.

### 8. The path helpers move into the leaf too

`resolveLocalAppData`, `nonBlank` and `settingsStoreFolderName` move from `settings-store.ts` into the leaf, the last renamed `ecosystemFolderName`, which is what it is: the human-readable per-ecosystem folder (`stream-deck` → `Stream Deck`, `mirabox` → `Mirabox`, `ulanzi` → `Ulanzi`, an unknown id passed through), used for the replay folder as much as the settings one. Behaviour is unchanged: a set-but-blank variable counts as unset and the last resort is `homedir()`, so the path is always absolute.

- `settings` imports them from the leaf for `resolveSettingsStorePath`, which stays in `settings`, and stops exporting all three (one import path, no re-export).
- `replay-store` (`replay-session-file.ts`) and `track-store` (`track-file.ts`) import them from the leaf. With `WRITE_RETRY_DELAYS_MS` gone too, both remove `@iracedeck/settings` from their `package.json`.
- `voice-packs` deletes its mirror (`voice-packs-path.ts`, the `LOCALAPPDATA` fallback at line 26 and the private `nonBlank` at line 33) and imports both from the leaf; its doc comment stops claiming to mirror the settings store's resolver.
- The Architecture page's edges move with them: `replay-store → settings` and `track-store → settings` become edges to the leaf, and `voice-packs` gains one.

Why now rather than later: the helpers are the other half of what the stores borrow from `settings`, and leaving them would keep both stores' `settings` edge, and with it the dependency weight decision 1 removes, for three small functions. The voice-packs mirror is the same drift shape one level up (a hand copy whose comment says it must match), and it has a sibling outside the stores: see Out of scope.

### 9. Artifacts beyond the code

- `packages/persisted-file/`: `package.json` (zero workspace dependencies, the two `test` scripts byte for byte), `tsconfig.json` inheriting the base, `CLAUDE.md` with the decision 1 reasons, the policy options' meaning, the path helpers, and the funnel guard with its one exemption.
- The repo's guards for a new package: `SIM_NEUTRAL_PACKAGES` in `eslint.config.js`, a `vitest.config.ts` alias, and whatever `scripts/sim-boundary-coverage.test.mjs`, `scripts/vitest-alias-coverage.test.mjs`, `scripts/package-test-scripts.test.mjs`, `scripts/typecheck-script-coverage.test.mjs` and `scripts/turbo-inputs.test.mjs` then ask for.
- `settings`, `replay-store`, `track-store` and `voice-packs`: their `package.json` edges (the leaf added; `settings` removed from the two stores), their source headers (the replay and track headers say their discipline "follows" `settings-store.ts`; `voice-packs-path.ts` says it mirrors it), and their `CLAUDE.md` files: `replay-store`'s "Same write discipline as …" and its dependency paragraph, track-store's "unlike the settings and replay stores, which unlink it" and its dependency paragraph, `settings/CLAUDE.md`'s dependency paragraph (which names `replay-store` as a direct dependent for the path helpers and `WRITE_RETRY_DELAYS_MS`) and its `settings-store.ts` module-map entry (which names `settingsStoreFolderName`), and `voice-packs/CLAUDE.md`'s dependency paragraph, which gains the leaf as a production edge (its `settings` devDependency for one test is unchanged).
- `.claude/CLAUDE.md`'s package list gains the leaf and loses the replay-store and track-store mentions of settings' helpers; `.claude/rules/code-review.md`'s `xhigh` row names `persisted-file` beside `settings-store.ts`; `.claude/rules/global-settings.md`'s corrupt-file paragraph gains a pointer to the leaf (its described behaviour is unchanged).
- `README.md`: the project structure and the package table.
- The Architecture page (`packages/website/src/content/docs/docs/development/architecture.md`): the new foundation package, its edges from `settings`, `replay-store`, `track-store` and `voice-packs`, the removed `replay-store → settings` and `track-store → settings` edges, and the prose that says the two stores are built on `settings`' path helpers and write-retry schedule.
- The changelog fragment of decision 5.

### 10. Order

#1813 (3.10.0) still has open changes in `packages/settings` (the `showDeprecationBadges` setting), touching the schema and the barrel this issue also edits. This lead starts after #1813 merges. #1810 and #1811 (3.13.0) build their store on this package, so this merges first; the board carries that order. The `chromium-browser.ts` follow-up (Out of scope) is ordered after this issue, since it imports this package's helpers.

## Approaches weighed and rejected

- **The primitives in `@iracedeck/settings`, as a module or a `./persisted-file` subpath.** A subpath keeps them off the barrel but not the dependency: whoever imports them depends on the package and its callout registry, and the settings store stays the owner the others borrow from. Decision 1.
- **Fix the replay store's `findIdenticalAside` and keep three copies.** It closes this bug and leaves the shape that produced it, and #1810 would add a fourth copy.
- **Primitives that log.** They would have to choose one store's wording and level for all, changing support-visible lines on the `xhigh` path. Decision 2 returns facts instead, `planned` included.
- **Async primitives with synchronous twins, or one generator body driven both ways.** The twins are a second copy; the generator is a layer of machinery for a step that runs once per start. Decision 3.
- **Unify the policies** (every store keeps the original, or every store picks a free name). Each difference has its reason (track-store's write always follows a copy; a stamped name collides only within one millisecond), and changing one is a behaviour change on the `xhigh` path that nobody asked for. Each is now an explicit option instead.
- **Separate `naming` and copy-mode options.** Two of the four combinations are wrong (a free name copied non-exclusively defeats its own check; a stamped name copied exclusively fails closed on a collision). Decision 2.
- **Exporting `findIdenticalAside` and `tempPathFor`.** Either would let a consumer rebuild half of a primitive beside it. Decision 2.
- **A hand-kept list of guarded files.** It is the list a new store forgets to join. Decision 6 derives it from the dependency instead.
- **Leaving the path helpers in `settings`.** It keeps both stores' `settings` edge for three small functions and the voice-packs mirror alive. Decision 8.

## Out of scope

- **The debounced writer.** The three stores keep their own pending, debounce, max-wait, retry and shutdown-flush logic: a payload kept pending (settings), the record itself as the payload with per-path orphan retries (replay), and a per-track merge on every write with a settle check (track). They differ for load-bearing reasons, and none has drifted.
- **A stale-temp sweep for the settings store.** The issue lists the sweep as one of the copies, but the settings store has never had one, so adding it is a behaviour change on the `xhigh` path, and it has its own questions: the camera catalog shares the folder, and `IRACEDECK_SETTINGS_PATH` can point into a folder of the user's. A candidate follow-up, proposed through `file-issue`, not decided here.
- **Moving `stamped` stores to free names, or to exclusive copies.** See the rejected unification.
- **`settings-window/src/chromium-browser.ts:139`, a named follow-up.** `defaultSettingsWindowProfileDir` resolves `%LOCALAPPDATA%` with `env.LOCALAPPDATA ?? join(env.USERPROFILE ?? ".", …)`: no blank guard, so a set-but-blank variable gives a relative path against the deck host's working directory, and `.` rather than `homedir()` as the last resort. A pre-existing defect, not a copy of the store discipline; the fix is to call the leaf's `resolveLocalAppData`, which this issue makes importable without `settings`. Proposed through `file-issue` as its own bug, ordered after #1741.
- **Load-side handling** (an unreadable file's retries, the settings store's fail-closed back-off, track-store's classification of foreign, renamed and newer files) and every file format.
- **Any change to what is written, where, or when.**

## Testing

**The leaf's own suite**, through an in-memory `PersistedFileIo` that can refuse, fail or count each operation, plus a real temporary folder where the operating system's answer matters. The internal helpers are reached only through the exported primitives:

- `preserveAside`:
  - a rename that succeeds (`renamed`, nothing copied);
  - a refused rename (`copied`, the aside holds the original's bytes);
  - an older aside that cannot be read is no match and the copy proceeds, both as a read that throws `EBUSY` and as a real directory named like an aside (`EISDIR`);
  - an identical aside found (`identical`, nothing copied, `aside` its full path);
  - `afterCopy: "unlink-original"` unlinks after `copied` and after `identical`, and an unlink failure comes back as `unlinkError` with the outcome unchanged;
  - `keep-original` never unlinks;
  - `planned` is the stamped name `<stem>.<reason>-<iso>.json` under `stamped` naming, and under `free` naming the free name: the stamped name when it is absent, `-1` when it exists and `-2` when that does too; and `planned` equals `aside` for `renamed` and `copied`;
  - `free` naming's exclusive copy fails rather than overwrite a name that appears in between; `stamped` naming keeps today's plain copy;
  - `expectBytes` answers `changed` for other bytes and for `ENOENT`, `failed`/`reread` for another read error, and moves the file when the bytes match;
  - `failed`/`preserve`, carrying `planned`, when the copy throws, when listing the folder throws and when re-reading the original throws;
  - the identical-aside check matches only `<stem>.<reason>-*.json` of its own reason and compares bytes (two invalid-UTF-8 files that decode alike are different);
  - it never throws.
- `writeFileAtomic` / `writeFileAtomicSync`: the temp names per variant and pid (`<path>.<pid>.tmp`, `<path>.<pid>.sync.tmp`); a reader never sees a partial file; a refused rename leaves the old file intact and no temp file; the folder is created.
- The temp-name round trip: for every variant, a pid and a base name (including one with dots, and an `IRACEDECK_SETTINGS_PATH`-style name not ending in `.json`), the sweep finds exactly the temp the write would leave, and parsing that name gives back the same file, pid and variant; a name that is not a temp of either variant (a `.tmp` with no pid, a pid that is not digits, the bare file) is no temp.
- `sweepStaleTemps`: only temps whose file `base` accepts and whose variant is listed are touched; the result lists them in the folder's order, `removed`, `kept` and `failed` interleaved as met; an unreadable or missing folder gives an empty list; `"none"` removes every match; the live-writer policy keeps another live pid's young temp and removes a dead pid's, an old one and its own pid's; an unlink or mtime failure is a `failed` entry and the sweep goes on.
- The path helpers, moved with their tests: `ecosystemFolderName`'s three names and the pass-through; `resolveLocalAppData` with `LOCALAPPDATA` set, blank, unset with `USERPROFILE`, and with both unset (`homedir()`), always absolute; `nonBlank`.
- `isoStamp`'s format.

**The stores' suites** stay green with unchanged assertions (decision 7): the settings store's copy-fallback, identical-aside, fail-closed and #1036 unreadable-aside tests, and its log-line assertions where it has them; the replay store's corrupt, locked and copy-aside tests and its temp-file sweep; track-store's aside, renamed-track, two-process and stale-temp tests; `deck-iracing`'s camera catalog tests; `voice-packs`' path tests. Count the tests that ran, not only the green.

**The replay fix**, in `replay-session-store.test.ts`, the twin of the settings store's #1036 test: a corrupt `session_<id>.json` whose rename is refused, beside a directory named `session_<id>.corrupt-older.json`, is copied aside, the session opens writable, a marker added is written to `session_<id>.json`, and the aside holds the corrupt bytes. Run it against `master`'s replay store first and see it fail, as the positive control.

**The funnel guard** of decision 6, with its planted positive controls, one per refused shape and specifier, and the stale-exemption control.

**The green set**: `install`, `build` (read for `TS` diagnostics), `typecheck`, `format`, `lint`, `test`.

**Review.** The `/code-review` runs at `xhigh` (the settings store's write path, now the leaf). The second read applies: the preserve step is a guard, deciding whether a user's file may be written over, and its outcomes drive the settings store's fail-closed read and the replay store's write inhibit.

**What Niklas notices: nothing.** One regression card for the manual test, on one deck host: change a setting in the settings window, restart the deck software and see it kept; break `global-settings.json` by hand (a stray comma), restart, and see the `settings-file-rejected` banner, a `global-settings.corrupt-<time>.json` beside it and the settings restored from the deck software's copy; in a hosted session add a replay marker, restart the plugin, and find it with Next Marker; drive through a pit lane and see `Track Data\iracing\track_<id>.json` written; open the settings window's voice packs card and see the installed voices listed as before. Nothing on any of these should look different from before.
