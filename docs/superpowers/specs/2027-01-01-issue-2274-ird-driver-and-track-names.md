> **Issue:** [#2274](https://github.com/iracedeck/iracedeck/issues/2274) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# `ird.` names for the drivers, the track and strength of field

Builds on `2026-12-28-issue-714-neutral-deck-contract.md` and changes the part of its decision 21 that left the driver names and `track` outside `ird`. Needs #2143 and #2146, which fill the `camera` group.

## Decisions

1. **One driver shape, six groups.** `sim-contract` gets a `DriverState` and the groups `self`, `trackAhead`, `trackBehind`, `raceAhead`, `raceBehind` and `focused`, each holding one. They keep the names people know from the older prefixes, in the contract's spelling. A group with no driver in it, such as `raceAhead` for the leader, has every field `null` rather than being `null` itself, so a path always exists.

   | Field | Kind | From today's |
   |---|---|---|
   | `name`, `firstName`, `lastName`, `shortName` | text | `name`, `first_name`, `last_name`, `abbrev_name` |
   | `carNumber` | text | `car_number` |
   | `positionOverall`, `positionClass` | count | `position`, `class_position` |
   | `lap`, `lapsCompleted` | count | `lap`, `laps_completed` |
   | `rating`, `ratingProjected` | count | `irating`, `irating_new` |
   | `ratingChange` | change | `irating_change` |
   | `license` | text, as the sim writes it | `license` |

2. **Blank is `null`.** A name the sim leaves empty is `null`, not an empty text, as everywhere in the contract. So `empty()` is the test in an expression. Lap counts below 0 and ratings of 0 or less are `null` too.
3. **A driver group speaks of the moment on screen.** Live that is now; in a replay it is the replay's moment. Names, number, rating and license come from the list of drivers and are always there. Everything else is filled only when it is known for that moment, and is never the live value in its place:
   - **Positions** come from `raceOrderOnScreen` in `deck-iracing`, as `ird.camera.position` does. In a race that is the canonical order, and in any other session the official standings, judged by the session on screen. Today it takes the canonical order in practice and qualifying too, which ranks by laps driven, so this changes `ird.camera.position` and the camera's step by position as well, and both are tried again. `positionClass` follows the same rule through `classPositionOrOfficial`.
   - **`lap` and `lapsCompleted`**, live, are the sim's own counts, the player's own for the driver's car. In a replay `lap` is the reading behind `ird.replay.lap`, for any car instead of only the one on camera, and `lapsCompleted` is one less.
   - **A recorded lap counts only until the recorded start of the lap after it.** Laps driven while the driver was in the garage or in a replay are missing from the record, and the last one before such a gap says nothing about the time after it. The lap is then `null`. This is fixed where the record is read, so `ird.replay.lap` and the replay dial get it too.
   - `trackAhead`, `trackBehind`, `raceAhead` and `raceBehind` have no driver while the order or the places on track aren't the replay's.
   - `ratingChange` and `ratingProjected` are blank whenever the order is.

   When #1972 gives `raceOrderOnScreen` an order for a session's own replay, the positions and the race neighbours fill by themselves.
4. **`ird.race`, `ird.session` and `ird.car` don't change.** They are about the driver's own session, also while a replay is on screen. Live, `ird.self` agrees with them: the number with `car.number`, `lap` with `session.lap`, the rating change with `race.ratingChange`, and the positions with `race.positionOverall` and `positionClass` in a race and `standingOverall` and `standingClass` in practice and qualifying. The page explains the difference in a replay.
5. **`deck-iracing` fills the six groups**, beside `camera` and with its signal, since it is the one package that has both the race order and the replay's moment. A program without a replay, such as the scenario harness, gets empty ones, as it does for `camera`. It only reads and translates: the list of drivers, the order, the places on track and the lap counts. What another sim would decide the same way is in `race-model`, as functions over plain values that take the car to start from: who is next in the order, who is nearest on the track, the class place counted from an order, and a `DriverState` built from a driver's plain facts, with the name split, blanks turned to `null` and the projected rating added up.
6. **A `track` group** with `name` and `shortName`, filled by the translator.
7. **`ird.race.strengthOfField`**: the strength of the driver's class, a count, `null` where `session.sof` is blank today. "Rating" and "strength of field" are racing terms, and a sim without them leaves them `null`.
8. **The older names stay exactly as they are**, in the code too. They are not rebuilt on the new groups, since a stored template must show what it shows today, a wrong position in a scrubbed-back replay included. The page sends people to the new names.
9. **`telemetry.*` and `sessionInfo.*` stay outside `ird`.** They are one sim's raw data. A value people want from there gets a neutral field of its own.
10. **The website lists the driver fields once**, with the prefixes above the table, instead of one table for each group. `scripts/lib/template-variables-table.mjs` knows which groups are drivers. A test holds that each of them has every `DriverState` field. One may have more, which get rows of their own.

## Rejected

- **Filling the older names from the new groups.** One source less, but text that is an empty string today would become missing and blank stored expressions, and the wrong values are what some keys show now.
- **Removing or deprecating the older names.** Keys and chat messages that hold them would go blank.
- **`ird.drivers.focused.…`.** One more level in every name, and it says nothing.
- **Extending `ird.camera` with the driver's name.** The car on camera would then be the one driver with a shape of its own.
- **The live value with a mark that it is live.** A key has no room to say it, and the contract's answer to "not known" is `null`.

## Sim boundary

Neutral, in `sim-contract`: the shape, the groups, their catalog entries and "not available". In `race-model`: the functions of decision 5. `deck-core` needs no change. iRacing's, in `deck-iracing`: reading the driver list, the order and the places on track, and knowing when those are the replay's. In `sim-events-iracing`: `track` and `strengthOfField`, whose estimate is iRacing's own formula. The older names stay in `iracing-sdk`. Another sim reads its own facts and hands them to the same functions.

## Out of scope

- The cars around the car on camera, and its gear and engine speed (#2275).
- Lap times, the leaders, car, class and team (#1264).
- Positions when scrubbed back in a session's own replay (#1972).
- An `ird` name for every raw telemetry value.

## Testing

- Every field of every group: a full driver, blanks in the driver list, no car ahead, the leader, the pace car on camera, a scenic camera, and no sim.
- The three cases of a replay: a saved one, the live end of a session's own, and scrubbed back in it. In the last one the names show, the laps where they were recorded, and the rest is blank. A moment inside a gap in the record gives no lap.
- Live, `ird.self` against the fields decision 4 names, over the recorded race, its formation lap included, and in practice and qualifying.
- In practice and qualifying, `ird.raceAhead` and `race_ahead` are the same driver.
- The template golden over every older name, unchanged and not regenerated.
- The benchmark of #714 with six templated keys on driver names.
- By hand: a key with `{{ird.focused.lastName}}` and `{{ird.focused.positionOverall}}` while stepping through cars, live in a race and in qualifying, in a saved replay, and scrubbed back during a session; the older names beside them. Camera Controls and Replay Control by position, in qualifying.
