# The gaps to the neighbours, and what ends a session, in the race model

> **Issue:** [#2297](https://github.com/iracedeck/iracedeck/issues/2297) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Goal

A sim hands over where its cars are. It gets back the gap ahead and behind with their trends, and whether laps or time ends the session. It writes none of that itself. In iRacing the driver sees and hears the same as before, with one exception: a trend is no longer lost to a moment without a reading (decision 5). This builds on `2026-12-28-issue-2108-race-model.md`, which moved the measuring of one pair and left the steps around it.

## Decisions

1. **Recording and measuring are two steps.** A trace is where a car was and when. One slice, `CarTracesState`, holds every car's, recorded in race progress or by an odometer. The gap steps are handed each car's progress and trace, as `stepRoadCars` already is. So iRacing's race passes the traces it also uses for the sector times, no trace is kept twice, and both sims run the same gap step.
2. **Two gap steps over the field.** `stepRaceGaps` measures to the class neighbours in the race order. `stepRoadGaps` measures to the nearest cars on the road, of any class. Which car is next and what its absence means differ, so one step with a switch would be two in disguise. Each answers per side with the gap, whether the neighbour changed, whether the sample that was due could be taken, and whether the player jumped back. The gap calls hang their own memory on that answer.
3. **One record per car,** with its progress, trace, place, class and whether it is in the pits. `null` is unknown. A car that doesn't compete, such as a pace car, has no record. A car in the gravel is not "in the pits" and stays traffic.
4. **On the road each car has an odometer,** counted from its place on the lap. A lap counter can change a moment before or after the line, and before the first crossing it may say nothing.
5. **Away for a moment is not gone.** On the road, a car without a reading is held for half a second with what was last said about it, and then forgotten. In a race the order says it is still there, so it keeps its side and shows no seconds. A trend sample that is due and can't be taken stays due for the same half second, and only then breaks the trend. Today it breaks at once. That costs little at 60 readings a second and a lot at 5, where one reading in ten is a sample.
6. **A car in the pits has no trend.** On the road it isn't there, and its way through the pits is never measured. In a race its seconds are still shown.
7. **One judge of the clock.** The same session time again is no news. Up to a second earlier is a correction, which a game online can make: the recorded times move with it. Further back is a new start.
8. **The kind of session decides which gaps are shown:** the class neighbours in a race, the road in practice, qualifying and testing, and none when the player is alone on the track. `race-model` holds that rule.
9. **What ends a race is counted in the leader's line crossings.** `raceEndsOn` turns a running clock into crossings by the leader's faster lap and compares them with the laps left. A tie is the laps'. The caller says whether the race goes on for a lap after the clock has run out, because games differ: iRacing does. The crossing formula moves from `leader-finish.ts`, and the fuel estimate reads it from `race-model`.
10. **Unknown is an answer.** With both limits and no lap time of the leader's, `raceEndsOn` says `"unknown"`, and the distance calls wait. With no limit it says `null`. `sessionEndsOn`, which a key shows, says laps while it is unknown, and time once the clock has run out after the leader's first racing lap. The iRacing side still decides when that lap's time can be trusted.

## Order

1. `race-model` gets the traces, the gap steps and the rules, with their tests. Nothing uses them yet.
2. `gaps.ts`, `track-gaps.ts`, `car-progress.ts`, `session-state.ts`, `race-distance.ts` and the translator use them, and the code they had goes. `TrackGapsState`, `GapNeighborState` and the separate gap fields of the translator's state are replaced by the shared slices. `race-positions.md` and `race-model/CLAUDE.md` follow.

## Sim boundary

Neutral, in `race-model`: everything in the decisions. iRacing's, in `sim-events-iracing`: which cars compete, which are in the pits, the correction of a lap count at the line, the race order, the kind of session, and when the leader's lap time can be trusted.

Named exception: the gap calls stay in `gaps.ts`, with the lap history they keep. What makes a gap worth a call is not iRacing's either, but it is a step of its own.

## Out of scope

- The gap calls, as above.
- The player's own laps to the flag (`resolveGapLapsRemaining`) and the rest of the fuel estimate, and with them `resolveBindingLimit` in `iracing-sdk`, which they and the start of a race use.
- The clock in `road-cars.ts`, where any step back ends an approach. It moves to the one judge when a sim with such corrections feeds it.

## Testing

- The new steps run at 60 and at 5 readings a second, on cars with known gaps: both neighbours, the line, a stop in the pits, a car away for a moment and for long, one bad reading exactly when a sample is due, a crawling car ahead, a tow, a restart, a pause and a corrected clock.
- `raceEndsOn` has the close case: five laps left and a clock worth 4.3 laps end together, so it is the laps.
- iRacing's own tests stay as they are, except where they read a replaced slice or pin the lost trend of decision 5. The recorded race gives the same events as before.
- No hand test: the one difference can't be brought about on purpose, and the tests cover it.

## Rejected

- **The traces inside the gap step.** iRacing would keep each car's trace twice, or keep its own copy of the race step.
- **Dropping the trend the moment a car reads as in the pits.** One wrong reading would cost a tenth of a lap of trend.
- **Leaving it in each sim's package.** Two sims would soon differ in what "closing" means.
