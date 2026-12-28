# One engine for files several plugins share

> **Issue:** [#2111](https://github.com/iracedeck/iracedeck/issues/2111) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Why now

Two deck hosts can run at once and write the same file. `track-store` handles that: it merges on every write, checks that the other process did not drop its write, and never overwrites a file it can't read or that a newer version wrote. #1810's store of personal bests needs exactly this, and its spec would write it again without the check for a dropped write.

## Decisions

1. **A new sim-neutral package, `@iracedeck/shared-file-store`,** over `persisted-file` and `logger`. It holds what `createTrackStore` does that has nothing to do with tracks: reading and judging a file, setting a bad one aside, merging on every write, waiting and retrying, the later check, and the flush at exit.
2. **A store describes its file and the engine does the rest.** It gives the path of an entry; how to read the file's head and judge it as the same entry, another one or a renamed one; what to drop when the entry's identity has changed; the names its files and folders can have, which the sweep of old temporary files goes by; its log texts; and its sections. A section says how to read, merge and compare its own records. A section that is malformed still sets the whole file aside, as today.
3. **A section left out does not compile.** The sections are one typed table, and the engine loops over it. Today each section is merged by a block written by hand, and one that is missing is erased by the next write.
4. **A section can hold back its own write.** Landmarks do that when the file has another length for the track. A section may answer "held", with a key and a message, so the log says it once for each reason. #2067 needs this too.
5. **`track-store` keeps its names, files and timing.** The bytes on disk are the same, so the versions in use and this one can share a folder.
6. **`settings` and `replay-store` stay as they are.** They have one writer and other rules (#1741).

## Afterwards

- **#2067** adds its section to the table.
- **#1810** builds `personal-best-store` on the engine, with `sectors` and `previousSectors` as one section, since they are only right together. Its spec is amended: the engine instead of its own write rules, #2075's timer in `track-data` instead of extending `sector-times.ts`, and `CarIdentity` as it is on the bus now.

Order: this, then #2067. #2075's shared timer, then #1810 and #1811.

## Sim boundary

Neutral. A file names its sim in its path and head, which the store supplies, as `track-store` does today.

## Rejected

- **Putting it in `persisted-file`.** That package has no dependencies and no opinion on when to write, and every store relies on it.
- **Personal bests in the track file.** They belong to a driver, and one file for each combination lets a driver delete one.

## Out of scope

- New sections and new stores.
- The format of any file.

## Testing

- `track-store`'s tests pass unchanged, the ones with two real processes included.
- A file written by the released version is read and rewritten byte for byte the same.
- The engine: a store with two sections where one is newer than the plugin or held back, and the other is still written; a malformed section, which sets the file aside; a dropped write found and repaired.
- A type test that a missing section does not compile.
- By hand: none.
