> **Issue:** [#934](https://github.com/iracedeck/iracedeck/issues/934) · **Related:** #838, #880, #1065, #1127, #1714 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# On ovals the fuel calls say "pit" instead of "box"

## Context

Oval drivers do not say "box". The word is spoken only in the laps-of-fuel-left family: three lines in the Default voice and one in Short callouts. Niklas chose on 2026-12-25 to change them **on ovals only**; road courses keep "box".

The issue was written before the callouts became scripts (#1065). Its variable-resolver design no longer fits: a line is now a step in each voice's `callouts.json`, and a script branches with `if`.

## Decisions

### 1. Same callouts, a branch in the script

Contract ids, opt-in keys, triggers and scheduling do not change. Each affected script line becomes an `if` on a new condition, with the oval clip in one branch and today's clip in the other.

### 2. One new condition, `track.isOval`, from the oval test we already have

`isOvalTrack` (`sim-events-iracing/src/track-type.ts`) already answers this for the caution lines. It reads `WeekendInfo.Category` first, which answers both ways, and falls back to `TrackType`. The issue proposed `TrackDirection` instead; that is the spotter's left and right, and a second definition of an oval would let the two families disagree at one track.

- A new translator getter, `getPlayerOnOvalTrack(): boolean | null`, answers over that function, with `null` for no session info. `SimRuntime` exposes it as `isOvalTrack()` and `PitCrewDeps` takes it as `getOvalTrack`. `getSpotterTrackDirection` stays as it is, so nothing is renamed.
- `registerPitCrew` defines the condition for every script to use, since it is a fact about the track and not about fuel. It has no payload, and is read when the line is spoken.
- **Unknown reads false, and only in the condition**, so a track we cannot place keeps "box". Dirt ovals are ovals.

### 3. The clips and their wording

| Voice | New clip base | Text |
| --- | --- | --- |
| Default | `fuel/laps-left-1-oval` | "We're estimating only 1 more lap of fuel after completing this one. Plan to pit." |
| Default | `fuel/laps-left-box-oval` | "Pit this lap for fuel. Pit this lap." |
| Default | `fuel/race-covered-oval` | "We have enough fuel to finish the race. No need to pit for fuel." |
| Short callouts | `fuel/laps-left-box-oval` | "You'll run out of fuel, pit now." |

The text was sent to Niklas on 2026-12-25 and is settled when he approves it for generation. The other two Short callouts lines never say "box", so that script branches only for the box call. `FUEL_LAPS_LEFT_CLIP_SOURCES` gains the three oval bases; its completeness test compares it with the Default script only, so nothing there changes. Nothing holds the Short callouts script to a list of its own today, so this change adds a test of its exact fuel references.

### 4. A voice without the oval lines keeps saying "box"

A third-party pack that does not use the condition is untouched. Inside a first-party script the oval branch is a plain step, so a missing clip is caught by the coverage tests and never in a race.

### 5. Both packs need 3.12.0

An older plugin does not know `track.isOval` and would skip every entry that names it, so the fuel calls would go silent. Both packs get `minPluginVersion` 3.12.0 and a new version; older plugins keep the pack they have.

### 6. Labels name both words

The checkbox "Box this lap" becomes "Pit this lap (box)", and the text under the fuel settings quotes that label. The key `calloutEnabledFuelLapsLeftBox` does not change. The website's Pit Crew page gives both wordings.

## Rejected

- **"Pit" everywhere.** Simpler, and it needs no condition, but Niklas chose to keep "box" on road courses.
- **Separate oval contracts.** Three more opt-ins or ids for a choice of words.
- **A driver setting for the word.** The track already answers it.

## Out of scope

- "Box" in internal names, and in callouts that do not speak it, such as the pit-box count-in.
- Any other oval wording.
- The spotter's track direction.

## Testing

- **Condition:** true for oval and dirt oval categories, false for road, dirt road and missing session info, and equal to what the caution lines use.
- **Scripts:** for each voice and each of the three contracts, the expanded clip on an oval and on a road course. The Short callouts one-lap and enough-fuel lines are the same on both.
- **Coverage and freshness:** bundled scripts, clip sources, the pack reference and the settings label test.
- **Harness:** a control that sets the mock session's track to an oval or a road course, used by oval versions of the three buttons.
- **By hand (Niklas):** the four clips on a review page, then the three oval buttons and one road button in the harness.
- A changelog fragment under Improvements.
