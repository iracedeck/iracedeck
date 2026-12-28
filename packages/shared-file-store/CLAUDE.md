# @iracedeck/shared-file-store

The engine for JSON files several plugin processes share (#2111). Two deck hosts can run at once and write the same file; this package reads and judges it, sets a bad one aside, merges on every write, retries, checks that no other process dropped the write, and flushes at exit. A store describes its file and the engine does the rest. Sim-neutral, over `@iracedeck/persisted-file` (the file operations) and `@iracedeck/logger`. Its first user is `@iracedeck/track-store`, out of which it came; #1810's personal-best store is the next. Design: `docs/superpowers/specs/2026-12-28-issue-2111-shared-folder-store.md`.

`settings` and `replay-store` stay off it: each has one writer and other rules (#1741).

## Module map

- `file-format.ts` — `createFileFormat(spec)`: `parse` / `read` (`absent`, `unreadable`, `corrupt`, `newerVersion`, `ok`), `build` and `serialize`. A file is one object: `version`, the store's head keys, its sections, then every key this build does not know, carried through each write.
- `section.ts` — what a store says about a section: `SectionDefinition` (its label, `isNewer`, `normalize`, `createSlot`), `SectionSlot` (this process's own records, and how they merge) and `SectionTable`.
- `shared-file-store.ts` — `createSharedFileStore(description, options)`: `open(identity)`, `flushSync()`, `cancelTimers()`.
- `notes-store.test-support.ts` — a small store of two sections, two folders deep, for the tests.

## What a store gives

`SharedFileDescription`: the file `version`; its `head` (`keys`, `read`, `build`, and `compare`, which answers `foreign`, `renamed` or `null`); the `sections`; `locate`, the folders and file name of an entry; `names`, the names its folders and files can have; `identityKey`, which says whether an entry's identity changed; and the words for its log lines.

- **The sections are one typed table, and the engine loops over it.** Write its type out with the sections named (`SectionTable<Identity, Sections, Slots>`, or the description's own type): inferred from the table itself, a missing section would compile, and the next write would erase it.
- **`names` is a guard as well as the sweep's filter.** An entry whose folder fails its test is refused (`open` answers `null`, warned once per name), so a test must admit only what is safe as one path segment. The file name is not tested: `locate` must build it from values that cannot leave the folder.
- **A slot's `merge` must be safe to repeat.** A record the file already holds changes nothing and is not `missing`. Everything below rests on that. A store whose records can be deleted does not fit here: a merge would bring them back.
- **`merge` may answer `held`** (a key and a message): the section stays as it is in the file and the others are written. It is warned about once per key and file, its records stay in memory, and the next write offers them again.
- **Record through `file.record(section, add)`**, which schedules the write when the slot took the record. A slot changed any other way is not saved.

## The rules

- **Every write re-reads the file** and merges this process's own records into what it finds. Debounced (2 s), capped by a max wait (10 s) from the first unsaved record; a failed read or write retries on `WRITE_RETRY_DELAYS_MS`, then waits for the next record or the shutdown flush.
- **The settle check.** One debounce after every write the file is read again, and written only when one of this process's own records is missing: another process renamed its write between this one's read and its rename. It never sets a renamed file aside, and a failed one is retried as a settle check, never as a save.
- **Never written over:** a `foreign` file, one with a newer `version` (both warned once, the records kept in memory), and one that cannot be read right now (`readable: false`, retried).
- **Set aside by a save, then started afresh:** a corrupt file (`<stem>.corrupt-<iso>.json`), one malformed section included, and a `renamed` one (`<stem>.mismatch-<iso>.json`). It is moved only while it still holds the bytes that were judged; one that changed is judged again, up to three times; one that cannot be preserved is not written over.
- **A newer section** closes that section alone: put back exactly as read, warned about once.
- **Opening never moves or writes a file.**
- **IO is synchronous,** so no await lets this process interleave with itself. Keep the files small.
- **One store per folder and process.** Two would share the pid in their temp-file names. The engine does not check; the store's own `initialize…` does.
- **The bytes on disk are a contract** with every released version: the order of keys, compact JSON, one trailing newline. `track-store`'s `released-file.test.ts` holds files the release before the engine wrote.
