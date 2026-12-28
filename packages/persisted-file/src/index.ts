/**
 * `@iracedeck/persisted-file` (#1741): where iRaceDeck's own files live and how
 * they are written — the atomic replace, preserving a file aside before it is
 * written over, the stale-temp sweep, the write-retry schedule and the
 * `%LOCALAPPDATA%` path helpers. One copy for every store: the settings store
 * (and the camera catalog through it), the replay session store, the track
 * store, the voice packs' folder, and any later store.
 *
 * Why a leaf and not part of `@iracedeck/settings`, where the discipline was
 * born: while it lived in the settings store, the other stores borrowed one
 * store's internals and their copies drifted (the replay store's identical-
 * aside check lost #1036's unreadable-aside guard); a store that only needs to
 * write a file atomically should not take the Race Engineer's callout registry
 * and the global-settings package into its graph; and the write primitives,
 * which decide whether a user's file is written over, stay a package of their
 * own that the `review-process` skill can name at `xhigh`. Node-only, zero dependencies,
 * sim-neutral; the primitives log nothing. Decided in
 * docs/superpowers/specs/2026-11-29-issue-1741-shared-persisted-file-primitives.md.
 */
export { ecosystemFolderName, nonBlank, resolveLocalAppData } from "./local-app-data.js";
export { nodePersistedFileIo, type PersistedFileIo } from "./persisted-file-io.js";
export { isoStamp, preserveAside, type PreserveAsideOptions, type PreserveAsideOutcome } from "./preserve-aside.js";
export {
  sweepStaleTemps,
  type SweepStaleTempsOptions,
  type SweepStaleTempsResult,
  writeFileAtomic,
  writeFileAtomicSync,
} from "./temp-files.js";
export { WRITE_RETRY_DELAYS_MS } from "./write-retry.js";
