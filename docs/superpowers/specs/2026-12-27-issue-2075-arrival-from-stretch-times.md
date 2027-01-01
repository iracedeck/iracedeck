# When a faster car will be right behind you, from each car's own times

> **Issue:** [#2075](https://github.com/iracedeck/iracedeck/issues/2075) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-31: the timer is #2260

Decision 8 and step 2 of *Order of work* are now an issue of their own, #2260, which this one needs. The timer already runs in every session when this starts, so decision 9 asks nothing more of it. Decision 4's opening lap is left out here, from the lap number of each pass. What it takes and answers is in the [Personal bests spec](2026-12-31-issue-2257-personal-bests.md), under *Interfaces*. This issue gives it the 200 m stretches as marks and keeps the history and the estimate.

## Goal

Estimate when a faster car will be right behind the player from how fast these two cars have been driving the track ahead of them, instead of from their classes' reference laps. The faster class call (#1119) uses it to decide when to speak. It says a number of seconds again only if a recorded race shows the number can be trusted.

It is worked after #1199 has merged, and keeps that version's calls and limits.

## Why the reference laps are not enough

- **Online race, Paul Ricard East, 2026-12-27:** eight cars of the two faster classes gained 3.4 to 5.9 s a lap on the player. The reference laps say 0.7 to 1.6 s.
- **Approaches between classes, from the same race:** up to 75 s out and closing 3 s a lap or more, 16 predictions in 10 approaches. Each car's own sector times were off by 12 s in the middle case and 20 s in nine of ten. A rough copy of the reference-lap method was off by 43 s and 92 s.

That is much better, but not yet good enough to speak. The sample is small and its sectors were a third of a lap long, so the recording under *Testing* decides.

## Decisions

1. **"Arrives" means right behind,** at a gap of 0.7 s, where "right behind us" is already said. When a car then gets past can't be predicted.
2. **The lap is split into equal stretches of about 200 m:** the track length divided by 200, rounded. That is 19 at Paul Ricard East and 35 at Spa. A fixed length keeps a short track from getting tiny stretches. The length is one constant. It hardly changes the accuracy: assuming an even pace inside a stretch misses by 0.29 s at worst at 200 m, 0.12 s at 100 m and 0.55 s at a third of a lap. Without a track length there is no estimate.
3. **Five clean passes are kept per car and stretch, and the median of the newest three is used.** One lap predicts a car's next time through a third of a lap to 0.21 s, three to 0.15 s, and more gain nothing. The other two serve decision 6.
4. **A pass is left out, not the whole lap,** when any part of it was in the pit lane or on its approach, off track, under a full-course caution, on the opening lap, or across a gap in the data. So a pit stop or an off costs a few stretches, not the lap. A driver change clears that car's times. A new session clears everything.
5. **Too little history falls back in steps.** A car needs two clean passes of a stretch. Until then the median of its class on that stretch is used. Without that either, there is no estimate: the call is timed as it is today and has no number. The reference laps never give a spoken number.
6. **A number needs a likely error of 5 s or less.** The time over the whole way ahead is added up once per kept lap, for each car. How far those sums differ is how much that car varies. The two cars' variation together, divided by how fast the gap closes at the end, is the likely error. Adding up whole laps matters, because a slow lap is slow in many stretches at once. A car with fewer than three such laps uses its class's variation. Cars of similar pace will therefore often get no number, which is right.
7. **The sim stays out of it.** The timing, the history and the estimate know nothing about iRacing. *Sim boundary* has the split.
8. **One timer.** #1572 already measures when each car crosses a mark, between two readings and never across a gap in the data. That part moves to `track-data`, and both the track's own sectors and the stretches use it. #1572's calls, its whole-lap rule for clean laps and its eight laps of history stay as they are. How far apart two readings may be, 0.25 s today, is given by the caller, since another sim may send them 0.2 s apart (added 2026-12-28).
9. **In races and in practice.** The times are kept in both, so a faster car in practice gets the same estimate.
10. **The seconds have to earn their place.** They return only if, on the recording, at least 8 of 10 numbers that would be spoken are within 5 s. If not, the estimate still times the call and the line stays without a number.

## The estimate

1. Take the gap as measured now: how long ago the car ahead passed the point where the car behind is.
2. Go forward from the car behind, stretch by stretch. Add its expected time and take off the time of the car ahead. Where the car ahead has already driven the stretch, its real time is used. A part of a stretch counts in proportion.
3. Stop where the gap reaches 0.7 s. The car behind's time to that point is the arrival.
4. If that takes more than one lap, there is no arrival to give.

It assumes both cars can drive at their own pace. A car held up by others comes later than estimated, and the call already says how many cars are in between.

## Sim boundary

- **Sim-neutral, in `track-data`:** the timer, the stretch history with its rules for what counts, and the estimate with its likely error. The package has no dependencies and reads no file or clock. It takes the time, the track length, and for each car its lap position, class, driver and whether it is driving cleanly. A second sim supplies the same and gets the same estimate.
- **iRacing-only, in `sim-events-iracing`:** reading those values from iRacing's telemetry and session info, since only their source and format are iRacing's. That includes what makes a car's driving clean: the track surface, the pit road and the caution flags.
- **Also there for now:** deciding when to call. Nothing in it needs iRacing, but the faster class call already lives there, and moving it is a refactor of its own.

## What changes in the calls

- **First call:** at the driver's notice before the arrival by this estimate, or at a gap of 3 s, whichever comes first. The 3 s is Niklas's choice after the second race of 2026-12-27 and stays.
- **Last call:** at 0.7 s, or about six seconds before the estimated arrival, as now.
- **With a number, if decision 10 is met:** the arrival is worked out as the line starts, for the moment it is heard, and rounded to five seconds, from 10 to 30. Proposed line: "Faster car approaching. Two cars in between. Right behind us in about fifteen seconds." It says "right behind us" because "with us" sounded like alongside. Niklas approves the text and hears the clips first. A voice pack without them says the line without a number.

## Cost

Measured with the current timer and 64 cars: 5 to 6 µs an update with 3 marks and 10 to 14 µs with 127, about the longest Nordschleife layout. The history stays under 0.5 MB. Nothing is saved to disk.

## Order of work

1. The recording, and a test fixture cut from it.
2. The shared timer in `track-data`, with #1572 on top of it and no change in what it says.
3. The stretch history and the estimate, compared on the recording at 100, 200 and 400 m and with 1, 3 and 5 laps.
4. The faster class call timed by the estimate.
5. The number, if it is good enough.

## Rejected

- **Twenty stretches on every track.** They would be about 40 m on a half-mile oval and over a kilometre on the Nordschleife.
- **Ten laps of history.** It is no more accurate, and holds on to times from older tires and a heavier car.
- **Whole-lap times only.** They hide where on the lap the gap closes: 14 s and 29 s off in the same test, against 12 s and 20 s.
- **Corrected reference laps.** They describe a class, and drivers differ within one: the GR86s gained from 3.4 to 5.4 s a lap.
- **Always saying a number.** Between cars of similar pace a gap error of a quarter of a second is several seconds of arrival.

## Out of scope

- When a car will get past the player.
- Dropping the seconds in 3.12, which belongs to #1199.
- Moving the decision of when to call out of `sim-events-iracing`.
- The gap calls (#933), the rejoin warnings (#1724) and the class of a car ahead (#2064). They could use these times later.
- Saving the times between sessions.

## Testing

- **The recording:** every car's position through a multi-class race, taken with `pnpm telemetry-watch` while iRacing plays a saved replay at normal speed, or live in a race. The replay of the race of 2026-12-27, 15:22 UTC, is the first choice: Niklas's own calls and the passes are already listed for it. The first check is that the replay gives the same positions as the race did.
- **The estimate, on made-up cars without any iRacing data types:** steady cars, a gap that opens and closes within a lap, cars on both sides of the start/finish line, a lapped car, a car that never arrives.
- **The history:** no laps yet, one and two passes, a class with and without times, a pit stop, an off, a caution, the opening lap, a gap in the data, a driver change, a new session, a track without a length.
- **#1572:** its tests pass unchanged on the shared timer.
- **On the recording:** the share of numbers within 5 s, and the first and last call of each approach beside those of #1199's version.
- **Harness:** the call with and without a number.
- **By hand:** Niklas drives a multi-class race. The calls come in good time, and any number is about right.
