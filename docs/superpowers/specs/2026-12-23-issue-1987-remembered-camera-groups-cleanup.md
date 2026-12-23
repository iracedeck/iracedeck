> **Issue:** [#1987](https://github.com/iracedeck/iracedeck/issues/1987) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Remembered camera groups: sort by last seen, remove many at once

## The problem

#1653 remembers every camera group name in `cameras.json` and lists them on the Settings window's Camera Groups card, alphabetically, with one two-step Remove per name. A user with many camera files asked for a way to keep the list short: automatic removal of names not seen for a while, or a mass removal, and sorting by date (Discord development channel, 2026-12-01).

## Decisions

### 1. The user removes; nothing expires by itself

The card gets a **Remove unseen** control: a select of 30 days, 90 days, 6 months and 1 year (stored nowhere, 90 days when the window opens) and a button. A second button is **Remove all**. No timer ever removes a name.

Rejected: automatic expiry after a set time, the first of the two suggestions. A name is remembered so that a key can be set up away from the track, and a league can go months without visiting one. A list that shrinks by itself would lose exactly that name, with nobody having asked. One button every few months costs little.

### 2. The plugin decides what matches, in one pure function

`removeCameraGroupsNotSeenSince(catalog, cutoff, keep)` in `deck-iracing`'s `camera-catalog.ts` returns a `CameraCatalogUpdate`, like `removeCameraGroup`:
- a name goes when its `lastSeen` is before `cutoff`; Remove all passes `cutoff: null`, which matches every name;
- a missing or unreadable `lastSeen` counts as old, since nothing says it was seen recently;
- a name in `keep`, the current session's groups, always stays, for Remove all too: the next session update would record it again, and a list that refills at once reads as a failed press;
- nothing matching returns `changed: false`, and nothing is written.

Tracks' own lists are left alone, as for a single removal (#1653 decision 7). A press writes `cameras.json` once and publishes `_cameraCatalog` once, however many names go.

`lastSeen` is refreshed at most once a day, so an age is right to about a day. The shortest choice is 30 days, where that does not matter.

### 3. One new command, carrying an age and never a list

`sendToPlugin {event: "cameraCatalogRemoveUnseen", days}`, handled beside `cameraCatalogRemove`. `days` is validated against the closed list `30 | 90 | 180 | 365 | null`, `null` meaning all; a missing or unknown value does nothing. An absent field must never read as "all": the schema requires the key. The choices live in `@iracedeck/app-constants`, so the page and the handler share them.

The page cannot name what goes, so a stale page cannot remove a name it is no longer showing correctly.

Rejected: the page sending the names it wants removed, which makes one press hundreds of names long and trusts an old render.

### 4. Confirmation shows the count

Both buttons use the card's two-step press. The armed label carries the number, worked out in the page from the catalog it holds with the same rule: "Remove 42 groups — are you sure?". The rule is one shared pure predicate in `app-constants`, so the count and the removal cannot drift apart. The arm lapses as today, and also when the choice of age changes or a push changes the count. A button that would remove nothing is disabled.

### 5. Sorting

A **Sort by** select above the list: **Name** (today's order, the default) and **Last seen**, newest first, as the suggestion asks, with undated names last and ties by name. The choice belongs to the open window and is not stored: it is a way of looking at the list, not a setting. A push keeps the chosen order, and keeps keyboard focus as the card does today.

### 6. A Cameras tab

The card moves from General to a new **Cameras** tab, placed before Delays. General is for settings everyone meets, and this list is long and matters to few. The Replay card on the Delays tab stays there: it tunes how long the plugin waits for iRacing, which is what that tab is about.

Rejected: a joint Cameras and Replay tab, which would split the delays over two tabs.

## Out of scope

- Automatic removal (decision 1).
- A filter field: #1753 adds one to the key settings.
- Removing a track's own entry from `cameras.json`, and any change to that file's format.
- New camera settings for the tab; it only makes room.

## Testing

Unit:
- the removal at one day either side of the cutoff, with an unreadable and an empty date, with names kept for the current session, with standard names, with `constructor` and `__proto__` as names, and with nothing to remove;
- the command handler: each allowed age, `null`, a missing key, a number outside the list, a string;
- the card: both orders, the count in the armed label, the arm lapsing on a changed age or count, disabled buttons, focus kept over a push;
- one press gives one file write and one push.

By hand, on one host: load two sessions with different camera files, sort both ways, remove by age and remove all with a session loaded (its groups stay) and without one, and check that a key set to a removed group still shows and presses it. Edit a copy of `cameras.json` to get old dates.
