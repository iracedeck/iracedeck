# Epic: a race model any sim can use

> **Issue:** [#2108](https://github.com/iracedeck/iracedeck/issues/2108) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Goal

The 3.13 calls about nearby cars are built once, for any sim. The driver hears no difference from this epic itself, except where a pit window in Work Item 4 was timed by the wall clock.

## Decisions

1. **A new sim-neutral package, `@iracedeck/race-model`.** It holds the race around the player: how far away the other cars are in time, which way that is moving, and which of it is worth a call. It depends on `event-bus` for types and on nothing else. It reads no clock, file or setting.
2. **The measurements come with the calls.** A package holding only the calls would leave the gaps and trends they decide on in the iRacing packages, and each feature would sit half in each place.
3. **The translator reads, passes on and publishes.** For each step it builds a small input of plain values, calls the model and publishes the result. The event order (`TICK_ORDER`), logging, settings and per-car units stay with it. Each function declares its own input; there is no general model of a sim (#714).
4. **The race order arrives as a value.** The model never ranks cars. `race-positions.md` stays the owner and gets a line saying so.
5. **One clock: session time in seconds**, given with each call. `opponent-pit`'s windows, now on wall-clock time, move to it. A session clock that jumps back ends every open window. One that stands still holds them, since nothing on track moves either; on wall-clock time they ran out, and that is a listed difference.
6. **Any update rate.** A sim may send positions 5 times a second instead of 60. So every input carries the time its positions were read, and a repeated reading is ignored: a clock that runs on over old positions puts the gaps off by a tenth of a second. A reading that has to hold before it counts holds for a time, not for a number of readings: `GAP_STABLE_TICKS_FOR_CALLOUTS`, 10 readings, is 0.17 s here and would be 2 s there. The number of cars has no fixed limit, and "on the racing surface" may be unknown.
7. **One lap position, read once.** One reader in `iracing-sdk` replaces today's three. It returns the raw reading or nothing, unwrapped, which is what adding laps and fraction needs. One function in the model turns a reading into [0, 1), for distances round the lap. The lap-count correction at the line is iRacing's own quirk and stays in `car-progress`. Work Item 2 lists each caller whose accepted range changes by this.
8. **One set of facts about the moment**, worked out once per tick: green running, slow running, the lap after a start or restart, the player's own finish, whether the player is on the racing surface, and whether they are on pit road. The last two are separate facts, since a car can be on pit road without being on the racing surface, and today's callers do not all ask the same one. A call says which of them it needs. It is a set and not one yes or no, because the calls differ on purpose: a faster class is called in practice too, a closing car only in a race.
9. **Memory a neutral package owns is a slice like any other.** The slice guard accepts a slice whose type and `create<Type>()` are imported from a package in `SIM_NEUTRAL_PACKAGES`. The package also says what a replay keeps. The translator decides when to wipe. `TranslatorInstance` gets no new member for this.
10. **Moved names have one home.** Consumers import the gap names from `race-model`; `iracing-sdk` drops them and does not re-export them.
11. **`track-data` keeps what is learned about a track:** landmarks, fuel laps, #2066's usual pit-entry pace and #2075's sector and stretch times. `race-model` may take such a figure as input and never imports the package.
12. **What stays in `sim-events-iracing`:** iRacing's caution phases, pace cars, the correction at the line, pit-surface readings and flags. `faster-class` and `closing-car` move when #2075 and #2064 change them, not before.

## Work Items

All are groundwork: no changelog fragment and no hand test. They merge in this order.

| # | Work Item | Gives the next ones |
| --- | --- | --- |
| 1 | The before-and-after replay check with its recordings, the package, the slice guard, `gap-utils.ts` and the pure half of `diff/gaps.ts` | The proof every later one uses, the home, and gaps with their trend |
| 2 | The one lap-position reader and the facts about the moment | The inputs of every call |
| 3 | The core of `road-cars` with the `RoadCar` types | Nearby cars, for #1999 and #2064 |
| 4 | The decision half of `opponent-pit`, on session time | The start of #1994 and #1995 |

#1170 and #1117 need only the first, #1999 and #2064 the third, #1994 and #1995 the fourth. Those issues are not part of the epic.

## Sim boundary

This epic is that boundary: decisions 1 to 12 say what is neutral and what is not. Car and class ids keep iRacing's number shape until #714.

## Rejected

- **`track-data` as the home.** It holds data tied to a track, with file formats and a licence. Cars racing each other are something else.
- **Moving all of `gaps`, `overtakes` and `caution` now.** No 3.13 issue needs it, and half of `caution` is iRacing's.
- **Making the slice guard looser for any type.** The neutral-package condition keeps what the guard is for.

## Out of scope

- The calls themselves, new events and new clips.
- The race order, and replacing `getLatestTelemetry` across the seam (#714).

## Testing

- The existing tests pass unchanged. Those of moved functions move with them.
- Whole recorded sessions are not in the repository, only short cuts per family of calls. So Work Item 1 first adds a check that replays full ticks through the translator and compares every event, and recordings for it, cut from named captures on Niklas's PC: a multi-class race with pit stops, line crossings and a caution.
- Each Work Item runs that check before and after: the same events, with the same payloads, on the same ticks. Work Items 1 and 3 may differ by a tick where a count of readings became a time, Work Item 2 where a caller's accepted range changed, and Work Item 4 where a window was measured in wall-clock time. Each difference is listed in its pull request.
- A recorded race thinned to 5 readings a second gives the same calls, each within half a second.
- The slice guard gets a planted failure for a type imported from an iRacing package.
- By hand: none, apart from Niklas's PC being on once so the captures can be read.
