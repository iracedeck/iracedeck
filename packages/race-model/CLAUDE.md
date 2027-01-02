# @iracedeck/race-model

The race around the player, worked out the same way for any sim (#2108). Design and the order the rest moves in: `docs/superpowers/specs/2026-12-28-issue-2108-race-model.md`. No runtime dependencies and no IO.

What is here:

- **The gap between two cars** (`pair-gap.ts`, over `gap-utils.ts`): `readPairGap` for cars on the same lap count, `readRoadGap` for neighbours on the road. A gap is the time since the leader was where the chaser is now, read from the leader's trace and, for a chaser closer than one step of it, from the leader's place now (#2133), unless the leader stopped or crawled on that stretch, since a stop would count as gap; behind a crawling leader it is the chaser's arrival instead.
- **Which way a gap moves** (`gap-trend.ts`, `lap-rate.ts`): the display trend over the last checkpoints, and the change per lap measured against the same place a lap back.
- **Where every car was when** (`car-traces.ts`, #2297): one trace per car, recorded in race progress (`recordRaceTraces`) or by an odometer of each car's own (`recordRoadTraces`), which needs no lap count. On the road a car without a reading is held for half a second and then forgotten.
- **The gaps to the two neighbours** (`neighbor-gaps.ts`, #2297): `stepRaceGaps` to the class neighbours in the race order, `stepRoadGaps` to the nearest cars on the road. Both are handed the traces and answer with what the step did, for a caller that remembers more about a gap. `gapScope` says which of the two a session gets.
- **What ends a session, its laps or its clock** (`session-end.ts`, #2297): `raceEndsOn` for a decision, which can answer `"unknown"`, and `sessionEndsOn` for showing. `crossingAfter` turns seconds into a car's line crossings.
- **Whether a gap can be trusted** (`gap-stability.ts`): it has held for a time without a jump or a hole in the readings. A jump is judged against how the gap was moving, up to `GAP_MAX_RATE`, since a real gap can lose half a second between two readings at 5 a second.
- **Where a lap-distance reading sits on the lap** (`lapPosition`): in [0, 1), for distances round the lap. Adding laps and fraction takes the reading as it stands. Whether a reading is one at all is the sim's own reader's question.
- **The facts about the moment** (`RaceMoment`): green running, slow running, a start or restart lap, the player's finish, the racing surface and pit road. The translator works them out once per tick; a call names the ones it needs with `Pick`. A set, not one yes or no, because the calls differ on purpose.
- **The cars around the player on the road** (`road-cars.ts`, slice in `road-cars-state.ts`): the nearest car on each side and every faster-class car behind, each with its gap, trend, approach and how its class compares. What ends an approach, and what a replay glance keeps, is in the module header. A sim hands it one `RoadCarReading` per competitor; an index it leaves undefined is no competitor.
- **When a closing car is offered** (`closing-car.ts`, slice in `closing-car-state.ts`): the nearest car on each side within four seconds, again every five while it stays. Whether to say it is the catalog's.
- **Which pit entries of the other cars are called** (`opponent-pit.ts`, slice in `opponent-pit-state.ts`): the leader's and the near ones, a pit train as one call. What makes an entry is the sim's: the caller names the cars whose entry was confirmed on the step.
- **What a pit visit did to the player's place** (`pit-visit-places.ts`, #2027): `comparePitVisitPlaces`, the net places lost car by car, and for how many of the cars that were behind the outcome is certain or unsure, which is what makes a zero worth saying. Following the visit, and who is in which slot, is the sim's.
- **Where the driver stands, for showing** (`driver-standing.ts`, #2142): which of the grid, the live order, the official standings and the result counts, by where they are in the session. It ranks nothing; each place arrives as a value.
- **The next car along a list** (`car-walk.ts`): `walkCars`, by whatever order the caller's list is in, wrapping, one car or several at a time.
- **The next position in the race order someone holds** (`position-walk.ts`, #1448): `computeRacePositionTarget`, which steps past a rank nobody holds and wraps at the ends. It is handed the order.
- **The class neighbours in an order** (`resolveClassNeighbors`), and when there is something to say about them (`class-neighbor-watch.ts`, #1117): one has settled, offered again every few seconds while it stays. Whether to say it is the catalog's.
- **When the leader has caught the pace car** (`leader-catch.ts`, #1170): a distance along the track, measured only from the pace car seen coming out until the pickup. Never from its presence, since a waiting one can read as on track. Also `forwardDistanceMeters`, the one forward distance round the lap, and `hasDrivenOff`, which tells a pace car that came out unseen from a parked one.
- **When a car that left its box without the pit limiter has got going** (`box-departure.ts`, #1993), above a crawl (`PIT_CRAWL_SPEED_MPS`): the car is standing or crawling as it leaves, so the departure is remembered until then, and only then is the limiter looked at.

## Rules

- **Plain values in, plain values out.** No telemetry type, no iRacing name, enum or bit field, no clock, file, setting or logger. `event-bus` may be imported for types only, once something needs one; `track-data` never. The lint rule over `SIM_NEUTRAL_PACKAGES` refuses an iRacing package.
- **Nothing here ranks cars.** The race order arrives as a value, from the one canonical order (`race-positions.md`).
- **The only clock is the session time at which the positions were read**, in seconds. When it stands still (a pause, or the same reading handed over twice), nothing changes. When it jumps back, every open window ends. A new step judges it with `judgeClock` (`session-clock.ts`, #2297), which tells a correction of up to a second, when the remembered times move along, from a session that started again.
- **A hold is a time, never a count of readings.** iRacing reads 60 times a second, Le Mans Ultimate about 5 (0.19 s apart), so a count means something else in each. Test new logic at both rates.
- **One car's throw costs that car.** A step over the field takes a `CarRunner` and runs each car's part through it.
- **No fixed number of cars.** Traces and arrays are as long as the caller's.
- **State is a slice the caller holds**: a type and its `create<Type>()` exported here, and a reset that clears it in place. The translator puts it on `TranslatorState`, whose guard (`state-slices.test-support.ts`) accepts a slice from a sim-neutral package only, and decides when to wipe it.
- **A name has one home.** What moves here is dropped where it was, with no re-export.

## Constants tuned at 60 readings a second

`GAP_STABLE_SECONDS` is 0.16 s: just under ten steps at 60 a second, the count the gap calls used before, so an iRacing call comes on the same tick. At 5 a second the second agreeing reading reaches it.
