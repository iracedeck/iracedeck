> **Issue:** [#1988](https://github.com/iracedeck/iracedeck/issues/1988) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Dim the standard camera groups the loaded file doesn't have

## The problem

The four tick-box lists in the Camera Controls settings (Cycle Camera and Auto Group, each on a key and a dial) dim a remembered group the loaded camera file lacks, but draw all 25 standard groups as available. A camera file can rename or delete a standard group, and ticking it then does nothing on that track (suggested in the Discord development channel, 2026-12-01).

## Decisions

### 1. Same look, same rule, same place

A standard group is dimmed with the tooltip "Not on this track" when a session is loaded and its camera file has no group a press on that name would reach. Otherwise it has no tooltip and draws as today. This is what the Remembered groups section already does, so one list has one meaning for dimmed.

"Would reach" is `matchCameraGroupName(name, session.groups)`, the matching a press uses (#1653 decision 6: exact, then the one case-insensitive match, after the legacy spelling fold). A file that spells it `tv static` therefore does not dim `TV Static`, because a press finds it. A name matching two groups that differ only in case is dimmed, since the press skips it.

### 2. A pure helper decides, the template draws

`standardGroupStates(catalog)` joins `camera-groups-view.ts` and reaches the template through `window.irdCameraGroups`, like `rememberedGroups`. The template's four lists share one renderer (`drawGroupCheckboxes`), so one change covers all four. A template without the helper draws nothing dimmed.

### 3. Dimmed is information, never a lock

A dimmed group can be ticked and unticked, and its tick is stored as today: the same key works on tracks that have the group. Select All still ticks every standard group, and nothing is written when a list redraws. Order does not change either: the standard groups keep their fixed sections, so a group is always found in the same place.

Rejected:
- **Hiding missing groups.** A key set up for another track would seem to have lost its choice.
- **Moving present groups to the top,** as Change Camera's picker does. With 25 fixed boxes, a layout that shifts with every track costs more than it gives.
- **Disabling the box,** for the reason above.

### 4. No session means nothing is dimmed

With `current: null`, or a session that reports no camera groups at all, there is nothing to compare with, and everything draws as today.

## Out of scope

- Change Camera's picker, which already marks such groups.
- The filter field for these lists (#1753). Dimming and filtering are independent: a filter must keep the dimmed look, and never treat dimmed as filtered out.
- What a press does when a group is missing.

## Testing

Unit, in `camera-groups-view.test.ts` and `camera-focus-pi.test.ts`:
- a file without `TV Static`; one that spells it in another case; one with the legacy `Pit Lane2`; two groups differing only in case;
- no catalog, no session, a session with an empty list;
- in the template: all four lists dim the same names, a catalog push redraws them without writing a setting or losing keyboard focus, and Select All ticks a dimmed group.

By hand, on one host: load a camera file that lacks a standard group, open a Cycle Camera key, check that only the missing groups are dimmed, then leave the session with the settings open and see them return to normal.
