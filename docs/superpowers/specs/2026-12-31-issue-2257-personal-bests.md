# Personal bests: the epic

> **Issue:** [#2257](https://github.com/iracedeck/iracedeck/issues/2257) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

This spec holds the order, the split and the interfaces. What is stored, when a time counts and what is said are decided in the specs of [#1810](2026-11-28-issue-1810-sector-bests.md) and [#1811](2026-11-28-issue-1811-all-time-best-lap.md), which were written before the epic. #2260 and #2261 need no spec of their own.

## Goal

The engineer says when the driver beats their best sector or lap, for this session or of all time, dry or wet, and by how much. All-time bests are kept on the PC per driver, car, track configuration and conditions.

**Users** get feedback on their driving right after each sector, also in practice, where today they hear nothing about sectors. **We** get one timer that #2075 needs too, and a store that a second sim can use unchanged.

## Work Items

| Order | Issue | Kind | What it ends with |
| --- | --- | --- | --- |
| 1 | #2260, one sector timer | Groundwork | Every car's times in every live session. Nothing sounds different |
| 1 | #2261, the store | Groundwork | Files that can be read and written, with nobody writing to them yet |
| 2 | #1810, the sector calls | Complete slice | The feature becomes visible |
| 3 | #1811, the all-time best lap | Complete slice | The lap line and the laps section of the file |

#2260 and #2261 share no code and can be built beside each other. There is no flag: nothing is heard before #1810, and #1810 is complete without #1811.

#2075 builds on #2260 as well, but is no part of the epic. The two can run in either order after #2260.

## Interfaces

### 1. The timer (#2260 gives, #1810 and #2075 use)

It lives in `track-data` and knows nothing about iRacing. Its state is the caller's, one per set of marks, so the track's own sectors and #2075's stretches are two uses of one timer.

- **Set up with** the marks, as fractions of the lap, and how far apart two readings may be. iRacing gives 0.25 s, as today.
- **Each step takes** the time, the time of the reading before it (none if there was a break), and for each car: its progress or none, whether its motion was continuous, and whether it is driving cleanly on this reading.
- **Each step answers** with the passes that closed on it: the car, its lap, the stretch, the session time at both its marks, and whether the pass was clean. A pass is clean when every reading of it was, the two at its marks included. With both times, #1810 can tell which readings of wetness, incidents and "in the car" belong to the sector.
- **After a break** in a car's readings, its passes start again at the next mark, so a break costs a stretch or two and not the lap.
- **It has no rule about the opening lap.** Its users have three different ones: the comparison leaves out the whole lap, #1810 only its first sector, #2075 every pass of it. Each applies its own, since a pass has its lap number.
- **It keeps no history.** The sector comparison builds its eight laps from the passes, outside the timer, by the rules it has today: a lap with a break in it is not recorded. #2075 keeps its own five passes.

**Outside races.** `stepCarProgress` runs in every live session that has a session kind. The tick says whether it is a race, as today's classifier decides it.

- **The gate outside a race** asks for no canonical order, no green flag and no completed lap by the player. Otherwise nobody would be timed during the player's out-lap.
- **A car before its first crossing of the line** has no progress for the rankings, and that stays. The timer also gets the reading from before that crossing, which the line-progress step remembers. Without it, a car's first flying lap would be lost.
- **These answer nothing unless the tick is a race's:** the gap calls, `getLiveGapBetween` and the sector comparison.
- **The nearby-car step (`stepRoadCars`) takes the tick only when it is a race's**, and the track-gap store otherwise. Today it relies on the tick being absent outside races. With the tick there, the faster class call would change its source in practice and start speaking in the lone sessions, where it must stay silent.

This replaces the `"player"` scope in decision 1 of #1810's spec: every car is timed everywhere, since #2075 needs the other cars in practice too.

### 2. The store (#2261 gives, #1810 and #1811 use)

- **`personal-bests`** has the record types, the rounding, `beats`, `classifyConditions`, the loader's type and its "can't be read" answer. The tracker that decides what is a best comes with #1810, which is the first to need it.
- **`personal-best-store`** has `load(combo)`, `recordSector(record)` and `flushSync()`, on the shared-folder engine (#2111). `recordSector` takes plain values: the combination, the sector starts, the sector, the conditions and the time. #1810's `sectorBest.set` carries all of them, so the store never depends on that event. #1811 adds `recordLap(record)` the same way.
- **`PersonalBestCombo`** goes in `event-bus`: `{ driverId, car: CarIdentity, track: TrackIdentity }`. `sim-events-iracing` resolves it, through one reader of the driver's id that the replay recorder shares.
- **`plugin-runtime`** starts the store and flushes it on exit. Reading at session start and writing from the bus come with #1810.

The back-off for a file that can't be read is `load-retry.ts` in `track-data`, which exists by now. #1810 exports its two functions from the package, and its tracker uses them.

## Alternatives rejected

- **The timer as part of #2075.** #2075 waits for a recording of a multi-class race, and the bests would wait with it for something they don't need.
- **The store as part of #1810.** It would put two new packages, a file format and new calls in one review.
- **Building #1811 beside #1810.** Both change the tracker, the store and the start-up reading, so the second would be rebuilt on the first.
- **A flag.** Each Work Item that is heard is complete by itself.

## Sim boundary

**Sim-neutral:** the timer (`track-data`), the records and their rules (`personal-bests`), the files (`personal-best-store`), and the calls. Both new packages join `SIM_NEUTRAL_PACKAGES`. Each file names its sim.

**iRacing only, in `sim-events-iracing`:** reading each car's progress, whether it drives cleanly, the wetness, the incident count, whether the player is in the car, and the ids of the driver, car and track.

## Out of scope

- Looking at or clearing the records from a key or the settings window. Deleting the file is the reset.
- Other drivers' bests, and any comparison between drivers.
- Sharing or uploading the times.
- The arrival estimate (#2075).

## Testing

- **#2260:** the sector comparison's tests pass unchanged. In practice and qualifying, sectors are timed for every car while the gap calls and the comparison stay silent, with the race as the twin of each test. The nearby-car and faster class calls are unchanged in practice and silent in the lone sessions. After an out-lap, the first flying lap is timed. The timer itself is tested with made-up cars at 60 and at 5 readings a second. The recorded line crossings (`line-crossings-live-20261223`) give the same times before and after.
- **#2261:** two processes writing at once in both orders, a changed sector layout, a damaged and an unreadable file, and a file of another sim.
- **#1810 and #1811:** as their specs say.
- **By hand (Niklas):** once with #1810 and once with #1811, in offline practice. Nothing for the other two.
