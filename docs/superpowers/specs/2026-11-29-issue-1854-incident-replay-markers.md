# Automatic replay markers at the driver's own incidents

> **Issue:** [#1854](https://github.com/iracedeck/iracedeck/issues/1854) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Builds on the replay store and Replay Markers (#1162) and the incident record (#1426), and restates neither.

## Decisions

1. **One global setting, `replayIncidentMarkers`: `off` | `1x` | `2x` | `4x`, default `off`** (maintainer, 2026-11-29). It joins `GlobalSettingsSchema` as `z.enum(REPLAY_INCIDENT_MARKER_LEVELS).default("off").catch("off")`, the values and the default exported from `@iracedeck/app-constants` beside `REPLAY_JUMP_PLAYBACK_MODES`. Off by default so markers a user curates by hand never fill with automatic ones until they ask. It is global, not a Replay Markers key setting, because the marker is added whether or not any key is on the deck, and two keys could not hold two thresholds for one marker list.
2. **A level means that size or larger.** `1x` marks every incident, `2x` skips off-tracks, `4x` marks heavy contact only. The size compared is the folded total of #1426's incident entry: rises of the same car within `INCIDENT_FOLD_FRAMES` (600, ten seconds) of the entry's first frame are one incident, so an off-track that escalates to a loss of control (1x, then the count rises 1 more) is one 2x incident, which is the total iRacing scores for it (#938).
3. **Only the driver's own incidents**: entries from the driver's own counter (`source: "telemetry"`, `PlayerCarMyIncidentCount`). Other cars' YAML counts are recorded by #1426 but never marked. The recorder already records only from the car, so nothing is marked while watching a replay.
4. **The marker is added the moment the entry's total crosses the level**, once: the rise that takes the entry from below the level to at or above it adds the marker, and later rises in the same entry do not. So a marker the driver deletes while the fold is still open is not brought back by its next rise.
5. **At the entry's first frame minus 300 frames (five seconds), floored at 0, in the record's raw live numbering.** Five seconds is the lead-in #1426 and #1641 chose for a recorded incident and the default Seconds back of a hand-placed marker. No `REPLAY_FILE_FRAME_LAG` correction: a marker added from the car is stored raw (#1162's *The saved-file lag*), and this one is added from the car too, so both kinds land in one numbering and the saved file's one-second lag only lengthens the run-up. Its `sessionNum` and `sessionTimeMs` are the entry's, `sessionTimeMs` less the same five seconds, floored at 0.
6. **An automatic marker is an ordinary marker with `origin: "incident"`** and the level-crossing total as `incidentCount`. Add's dedupe (60 frames), Delete, Next, Previous and the dial treat it exactly like a hand-placed one; a deleted one stays deleted. The field rides the marker's existing index signature, so an older build carries it through its writes (#1162's forward compatibility) and the envelope version does not move. A marker without `origin` is a hand-placed one, which every marker recorded before this issue is. Decision 10 reads it.
7. **Where it happens: `plugin-runtime`'s `initReplay`**, in the `replay.incident` subscription that already records the event. To decide the crossing without a second fold, `incidents.record` returns what it did: the folded entry (a copy, with the total before and after this rise) or `null` when it recorded nothing (another subsession, a newer-format section). The subscription reads the setting at that moment, so a change applies to the next incident, and calls `markers.add` with the same `SubSessionScoped` id as the record. The store stays free of settings and of the marker policy; the event catalog does not change.
8. **The Settings window's Replay section** (`global-common-replay.ejs`) gains an **Incident markers** dropdown — Off, 1x and up, 2x and up, 4x — with supporting text saying the marker lands five seconds before the incident and that a deleted one stays deleted. It reaches all three plugins through the shared partial.
9. **Offline sessions** behave as a hand-placed marker does: the in-memory record of `SubSessionID` 0 holds them for the connection and nothing is written (#1162).
10. **Each key shows the kind of marker its press acts on, and the dial the marker being watched** (asked on Discord the evening the feature was announced, 2026-11-29; the keys' rule changed by the maintainer after testing the first build, 2026-12-25). A marker without a recorded `origin` is one somebody pressed a button for, so it counts as manual. An origin this build does not know is shown as neither kind.
    - **Keys** (every host, Ulanzi's only surface) draw a band across the marker, in the key's Graphic 2 colour: the incident's count on red, or a pressing hand on blue. A Graphic 2 colour the user sets, on one key or for all, replaces both defaults; the count and the hand still tell the kinds apart, and turn dark on a light band.
        - **Next / Previous Marker:** the marker a press would jump to. With none in that direction, and from the car, where a press sends nothing, the key is grey and has no band.
        - **Delete Marker:** the marker a press would remove, in the replay and from the car. With none in its Delete Window the key is grey and has no band.
        - **Add Marker:** always the hand, since the marker it makes is a manual one.
        - **Add / Delete Marker:** as whichever of the two it shows. From the car an automatic marker never turns it to Delete: it lands five seconds back, inside the default window, so a driver pressing the key to mark a crash would remove the marker instead, and it is not added again. A Delete Marker key still reaches it, and in the replay this key does too.
    - **Dial** (Stream Deck + and the Mirabox knob): one box for both directions, so its caption names the marker being watched: `INCIDENT 2x` (the marker's `incidentCount`) or `MANUAL`, for the last marker at or before the current replay frame while the frame is no more than `MARKER_DELETE_WINDOW_FRAMES` (600, ten seconds) past it, and empty otherwise. That covers an automatic marker's five-second lead-in and the incident after it, where the `k / N` window (120 frames) would end before the incident is on screen. From the car the caption stays the press's (#1230).
    - The band is part of the graphic rather than the title's sub-label, because a key's title text override replaces the sub-label. The busy look and the Added / Deleted flash replace it. Both surfaces are re-read on the ticks that already re-render them (#1162, #1230) and redraw only on a change. The art is approved by the maintainer on a review page.

## Rejected

- **Markers read on the fly from the incidents section**, Next / Previous merging recorded incidents into the marker list at the chosen level. It would mark every session recorded since #1426 retroactively and follow a change of level, but Delete could not remove a marker that is not stored without a second, suppressed list, and every marker reader (keys, dial, unavailable look) would need the merge. Stored markers keep #1162's model whole.
- **A per-key setting on Replay Markers.** The marker is added with no key involved; see decision 1.
- **"Exactly" levels** (2x marks only 2x). Nobody wants a 4x crash skipped because they asked for 2x.
- **Marking when the fold closes** (ten seconds after the first frame), so the marker carries the final total. The marker's frame is the entry's first frame either way, and marking at the crossing is simpler and shows the marker at once.
- **Applying `REPLAY_FILE_FRAME_LAG`.** It would put the two kinds of marker in two numberings; decision 5.
- **The origin on the key's title sub-label** (`INCIDENT` in place of `MARKER`). No new art, but a title text override hides it; decision 10.
- **Labelling only automatic markers.** A blank would mean "manual" only to someone who knows the rule.
- **The marker being watched on Next and Previous too.** Built first; in the hand test the keys read as describing the marker a press goes to, and were wrong.
- **The dial's 120-frame `k / N` window for the origin.** At play speed it closes before an automatic marker's incident is on screen.

## Out of scope

- Re-marking sessions recorded before the setting was turned on, or after its level changes.
- Other cars' incidents, and the viewed car's (#1641 steps through those).
- 0x incidents: they move no count and are not recorded (#1426).
- Separate Next / Previous stepping or filters per kind (only automatic, only manual).
- A setting for the lead-in.

## Testing

- **`@iracedeck/replay-store`:** `incidents.record` returns the folded entry with the before and after totals for a new entry and for a fold, and `null` for another subsession and for a newer-format section; a marker carrying `origin` and `incidentCount` survives a write and a reload; an older-shaped marker list reads unchanged.
- **`@iracedeck/settings`:** the key parses each value, defaults to `off` when absent and falls back to `off` for an unknown value.
- **`plugin-runtime` replay phase:** with each level, an own incident below it adds nothing, the rise that crosses it adds one marker at first frame − 300 (floored at 0) with `origin: "incident"`, and a later rise in the same entry adds nothing, also after the marker was deleted; a `sessionInfo` entry never adds one; `off` never adds one; a level change between two incidents applies to the second.
- **Replay Markers** (deck-core mock): the reviewed marker is the last at or before the frame within 600 frames and none past it, outside a replay or from the car; the dial caption reads `INCIDENT <n>x`, `MANUAL` or nothing accordingly and an unchanged caption pushes no frame; Next, Previous and Delete draw the band of the marker the press acts on and none when greyed, Delete also from the car, Add always the hand, an Add / Delete key stays on Add beside an incident marker from the car, the flash replaces the band, and a title text override leaves the band in place.
- **Scenario harness:** a shortcut button that publishes an own 1x and a following 1x within ten seconds, so 2x is seen crossing on the second.
- **By hand (Niklas):** an AI race with the setting on 2x: an off-track adds no marker, a spin with contact adds one; in the replay, Next Marker lands about five seconds before it; before the jump the Next key shows the incident's count, or the hand for a hand-placed marker; at the marker the dial reads `INCIDENT 2x` through the incident, or `MANUAL`, and clears ten seconds past it; Delete removes it and it stays gone after reopening the replay; with the setting Off, nothing is added.
