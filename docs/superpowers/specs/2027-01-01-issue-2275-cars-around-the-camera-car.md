> **Issue:** [#2275](https://github.com/iracedeck/iracedeck/issues/2275) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Placeholders for the cars around the one on camera

Builds on `2027-01-01-issue-2274-ird-driver-and-track-names.md`: its `DriverState`, its groups and its rule that a value not known for the moment on screen is blank.

## Decisions

1. **The four neighbours sit inside `focused`**: `ird.focused.raceAhead`, `raceBehind`, `trackAhead` and `trackBehind` (Niklas, 2027-01-01). `race` and `track` stay in the name, since one position ahead and next on the road are often different cars. Each has the fields of `DriverState` and `gap`. Like the groups, one without a driver has every field `null`.
2. **A template name can be one level deeper.** The catalog's paths go into an object inside a group when that object is never `null` and not a list, and no further. `deck-core` follows a path of any length the catalog has. The objects readers use now (`race.gapAhead`, `replay.canStep`, `camera.beside`) stay out: each either can be `null` or holds only objects, and a test lists what the catalog leaves out. An object the catalog goes into needs no entry in that list. The website's driver table gets the four as more prefixes, with rows of their own for `gap`, `gear` and `engineSpeed`.
3. **Who they are.** The race neighbours hold the next better and next worse place among all cars, as `ird.raceAhead` does for the driver, and the leader has nobody ahead. The track neighbours are the nearest cars round the lap, without the pace car and spectators. The functions in `race-model` that #2274 adds take the car to start from, and serve `ird.raceAhead` and `ird.focused.raceAhead` alike, so the two agree when the camera is on the driver's own car.
4. **`gap` is seconds, never negative, one decimal**, and `null` before a race's green flag and when one of the two is in the pits or not on track. What it means follows the neighbour: to a **race** neighbour it is the gap in the race, `null` at a lap or more apart; to a **track** neighbour it is the gap on the road, however many laps apart they are, since a lapped car a second up the road is a second away. It comes from two places:
   - **Live**, it is measured from where the cars have been, with the readings `race-model` has for the two meanings (`readPairGap` and `readRoadGap`), the same ones Session Info and the callouts use. It is blank for a while after the driver comes back from the garage or a replay, as theirs are.
   - **In a replay**, it is an estimate: the difference between the times each car takes to get to where it is on the lap, across the line when the line lies between them, with the same two meanings. It needs one reading, so it is right while paused, in slow motion, backwards and straight after a jump. A measured gap would be blank after every jump until the cars had driven that far again.

   The page says that a replay's gap is an estimate and can differ from the live one by a few tenths.
5. **The live gap reaches `deck-iracing` through a reader that `initSim` injects**, beside the race order it injects today. The translator keeps the cars' traces, in one store for a race and another for the other sessions, and the reader covers both. The traces change in place and hold for one tick, so the neighbours and their gaps are worked out when the group is captured, never when it is read later. That is only done when the group's state before it was read, so nobody pays for a gap no key shows, and a key that has just appeared shows its gap one tick later.
6. **The estimate is a sim-neutral function in `race-model`**: two places on the lap, two times to get there and a lap time in, seconds or `null` out. iRacing's side reads `CarIdxEstTime` and the class's estimated lap time. When the two cars' classes differ, both times are taken from the chasing car's class, by its share of the lap, since that is the car that has to cover the distance.
7. **`ird.focused.gear` and `ird.focused.engineSpeed`**, with the kinds of `ird.car`'s. Only on `focused`: nobody asked for the neighbours' gear. They are `null` where the per-car readings aren't the replay's.
8. **Scrubbed back in a session's own replay**, everything here is blank. #1972 brings the race neighbours, without a gap.

## To confirm in iRacing, before the code

The model above is decided; these captures confirm it. `pnpm telemetry-snapshot` in a saved replay, playing, paused and after a jump, with the camera on another car:

- `CarIdxEstTime`, `CarIdxGear` and `CarIdxRPM` hold the replay's values. If `CarIdxEstTime` doesn't, the time to a place is the car's share of the lap times the class's estimated lap time. If gear and engine speed don't, those two names are left out of the change and the issue says so.
- Which of `SessionNum` and `ReplaySessionNum` names the session on screen, in a saved replay with more than one session. #2274's choice between the race order and the standings depends on it, so that issue takes this capture first.
- In a team race after a driver change, whose name the driver list gives. If it is the present driver's, the page says so.

## Rejected

- **`ird.focused.ahead`** for one of the two kinds. It doesn't say which.
- **`ird.focusedRaceAhead`**, without the extra level. It works today, but reads worse.
- **The measured gap in a replay too.** Decision 4.
- **The estimate live too.** One method, but then the key and the engineer would give two gaps for the same pair.
- **Speed of the car on camera.** iRacing gives none, and one worked out from movement is wrong around a jump and empty while paused.
- **Fuel, pedals, tire wear and damage.** iRacing doesn't send other cars' values.

## Sim boundary

Neutral: the fields and the deeper paths in `sim-contract`, the lookup in `deck-core`, and both gaps in `race-model`, beside the neighbours from #2274, which get plain places, orders and times. iRacing's, in `deck-iracing` and `sim-events-iracing`: reading those from telemetry and knowing when they are the replay's. Nothing new is decided in an iRacing package.

## Out of scope

- Lap times, the leaders, car, class and team (#1264).
- Neighbours in the car's own class, and how many laps apart two cars are.
- A gap for `ird.raceAhead` and the other groups that start from the driver.
- Positions when scrubbed back in a session's own replay (#1972).

## Testing

- Both gaps, for both kinds of neighbour: same place, across the line both ways, a lap apart, two classes, a missing time.
- The neighbours from any car: the leader, the last car, a car with no place, the pace car nearby, two cars alongside.
- With the camera on the driver's own car, `ird.focused.raceAhead` and `ird.raceAhead` are the same driver over the recorded race, and live the gap is Session Info's where both name the same car.
- The catalog: no list and no object that can be `null` gets in, and no two paths differ only in case.
- Every new name resolves in any case in a key title, Telemetry Display, Chat and Race Admin.
- By hand, in a saved replay of a race: a key with the car on camera and the one ahead with the gap, compared with the replay's own standings and relative box while playing, paused and after a jump; then scrubbed back during a session, where it is blank.
