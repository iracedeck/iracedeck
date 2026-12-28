> **Issue:** [#2067](https://github.com/iracedeck/iracedeck/issues/2067) · **Related:** #1081, #1112, #1728, #2034, #2066 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Remember per track that the racing line clips the pit entry

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **It is built after #2111,** and adds one entry to the engine's table of sections instead of a third block written by hand.
2. **A file at another track length** is answered through the engine's "held" (#2111, decision 4). `heldLength` is not made general in `track-store`.
3. **The rule in decision 1 about the usual speed** asks #2066's model in `track-data`.

## Sim boundary

**Sim-neutral:** the clips, the rule for a known track and the section in the file, in `track-data` and `track-store`. **iRacing-only, in `sim-events-iracing`:** noticing that a car went through the zone and back. The file already names its sim.

## The problem

`diff/pit-zone-clips.ts` learns that a track's racing line runs through the pit approach zone, and forgets it at the disconnect or another track. Until it is learned, the player's first pass through the zone is called as a pit entry. So a driver hears one mistaken readback each time they come back to Oran Park.

The #1728 spec rejected saving it: a new record in a frozen format, for one false call a session, and at the price of the limiter reminder. This spec replaces that one rejection, and its out-of-scope line "Persisting anything about clips". Niklas wants the repeated call gone (2026-12-27), the format has since shown it takes a further section without a version bump (#1081), and #2066 brings the reminder back.

**It ships with or after #2066.** On its own it would take the reminder away at those tracks for good.

## Decisions

### 1. What is saved: clips, not a verdict

The track file gains a third section, `pitZone`, beside `pitLane` and `fuel`:

```json
"pitZone": {
  "version": 1,
  "trackLength": "2.55 km",
  "clips": [
    { "by": "player", "subSessionId": 0, "sessionNum": 0, "carIdx": 14, "lap": 3, "at": "2026-12-27T10:04:11.512Z" }
  ]
}
```

A track is **known to be clipped** when the section holds, from the last 12 months, clips by the player on two laps, or by two other cars in one session (the same `subSessionId`, at most 24 h apart, since offline ones are all 0). That is worked out on reading and never stored, so the rule can change without touching a file. One player clip and one other car's do not add up to it.

- **Two laps of the player**, where one settles a session: a single one can be a stop that was called off. Within a session that costs little, but saved it would mark an ordinary track for good.
- **Two other cars in one session**, as #1728 asks. Strangers' called-off stops would otherwise add up over the months until every track was marked. One car clipping in practice and again in the race is still one car.
- **12 months**, so that a wrong mark fades, while a track that really is clipped is renewed on every visit. The player's newest 5 clips are kept and the newest 5 of other cars, one per car and session, so that one car clipping every lap can't push the rest out. Clips are still added once a track is known.
- **No counting of clips against pit entries.** In the recorded Oran Park race other cars entered the pits 187 times and clipped the zone twice, so a rate would unmark the very track this is for.

What counts as a clip is #1728's rule, with one condition for the file (amended 2026-12-27): a clip by the player is saved only when the usual speed (#2066) is known and the player entered the zone at less than 10 % below it. Nobody's clip is saved before the player has completed the first racing lap. Without this, two mistakes within 12 months would mark an ordinary track, as the one at Paul Ricard East on 27 December 2026 would have begun to.

### 2. When it is forgotten

A `trackLength` other than the one in the section empties it, as it rebuilds the pit-lane landmarks: the pit entry may have moved. Clips older than 12 months stop counting. A renamed track sets the whole file aside, as today.

### 3. The model, the store and the seed

It takes the path of the other two sections. Where they differ it follows the landmarks (#1112), not the fuel laps, since a clip belongs to one track length:

- **`track-data`:** the pure model, `foldPitZoneClip`, the known test and the normalizer. The fold skips a clip it already holds: the same session and car within 10 s, whatever the lap, since two deck hosts record one clip a tick apart and that tick can be the start/finish line. `lap` and `at` are those of the tick the car left the zone, not of the one that settled the clip 5 s later. Two player clips count as two laps when their session or lap differs. That makes merge-on-write safe.
- **`track-store`:** a third slot, `pit-zone-slot.ts`, with `loadPitZone(track)` and `recordPitZoneClip({ track, clip })`. As in the landmark slot, own clips carry the track length they were learned under and are dropped when it changes, and a file at another length is not emptied without a new clip of this process's own (`heldLength`, today handled for the landmarks alone and made general here). Otherwise two hosts on two builds of a track would empty each other's section. The file's version stays; older builds carry the section through untouched, as they do every key they don't know.
- **`sim-events-iracing`:** the translator loads the section once per track through a loader `initSim` passes it, on the shared back-off while the file can't be read, and folds what it learns with the same function. A known track sets `PitZoneClips.clipped` whenever the answer arrives. A clip still settles the running session exactly as today, but folding for the store is a step of its own: `recordPitZoneClips` stops at the first player clip, and the second lap has to be saved. One function owns both the reset for another track or length and the seed, so neither undoes the other.
- **`event-bus`:** `pitLane.zoneClipped`, with the track and the clip, published only for a clip the fold accepted. The plugin's track-store phase hands it to the store. No callout listens to it.

It is shared by every deck host on the computer, as the rest of the file is. It never leaves the computer: the later shared upload is the `pitLane` section alone.

## Rejected

- **A flag inside `pitLane`.** That section is the later upload's frozen payload, and this is partly the player's own driving.
- **A saved yes or no.** Two hosts can't merge it, and it can't be judged again if the rule changes.
- **Saving after one clip.** See decision 1.
- **A list shipped with the plugin.** No source for it, hundreds of layouts, and out of date with every track update (#1728 rejected the same).
- **A setting or a reset button.** Nothing to choose. The Diagnostics tab already opens the folder.

## Accepted gaps

- The very first visit can still have one mistaken call, and a second visit too if the first had only one pass and no other cars clipped the zone.
- A player who calls off two stops at an ordinary track within 12 months marks it until they are that old. #2066 then makes the call once the usual speed is known, and in traffic or on the first laps it comes at the line.
- A track not visited for 12 months is learned again.
- A visit of two or three laps saves nothing from the player's own driving.

## Out of scope

- How a real entry is recognised at a marked track (#2066).
- Sharing the mark between users.
- `approachStart` learning at a clipped track (#1728's own out-of-scope line).

## Testing

- **`track-data`:** the known rule in each combination, 12 months and one car in two sessions included; the cap; duplicates from two hosts, one across the start/finish line included; offline sessions a week apart; a changed length; unknown keys and a newer version kept; a malformed section.
- **`track-store`:** store and load; two processes merging, and two at different track lengths; a file without the section; an older build's write keeping it; an unreadable file; the other two sections untouched.
- **`sim-events-iracing`:** a known track is silent on the first pass; an unknown one calls once and then not; one clip isn't known at the next connection, two are; a late load; a change of track, and of length alone; a replay publishes nothing; a slow clip, a clip on the first racing lap and one before the usual speed is known are not saved.
- **Scenario harness:** the event's entry in `event-names.ts`, and a button that starts at a known track, where the first pass is silent.
- **By hand (Niklas):** two passes at Oran Park, restart iRacing, and a silent first pass.
