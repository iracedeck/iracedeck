# The fuel used per lap, worked out once for every sim

> **Issue:** [#2306](https://github.com/iracedeck/iracedeck/issues/2306) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Goal

A sim hands over plain readings of the player's car. It gets back the laps that count for the fuel average, and which of them to store. It decides none of that itself. In iRacing the driver sees and hears exactly the same as before: this is a move, not a change of rules.

`track-data` already keeps the stored laps (#1081) and works out the average (#2142). What is missing is the part between: finding the laps, which is still in `sim-events-iracing` (`diff/fuel-laps.ts`).

## Decisions

1. **The tracker moves to `track-data`,** beside the laps it starts from and the average made of them. All its rules move as they are:
   - A lap ends when the car passes the line and its lap number goes up, within five seconds of each other and in either order.
   - A lap counts when it used fuel and took at least ten seconds, and had no pit road, tow, caution, running before the green, or qualifying in it, and did not start after the chequered flag.
   - Fuel added during a lap is not counted as negative use.
2. **One reading per step, in plain values:** the session time, the fuel in litres, the number of the lap the car is on, its place on the lap, and yes or no for each of these: on pit road, being towed, full-course caution, before the green, after the chequered flag, in the car on the track. A value the sim doesn't have at the moment is `null`, and a step without the time, the fuel, the lap or the place does nothing. A yes-or-no the sim can't tell is no, so missing data never costs a lap.
3. **The lap number goes up at every crossing of the line,** the one that starts the race included. Making it so is the sim's job. If a sim's number stays put at the start, the formation lap and the first racing lap look like one lap, and that one is not counted.
4. **The session is handed over beside the reading:** its kind, its ids, and the car and track. The kind says "can't be read" and "a kind we don't know" apart. A lap in a session that can't be read counts now but is not stored, because it might be qualifying. A lap in an unknown kind is stored, as today.
5. **The step answers with the lap to store, or nothing.** It publishes no event and writes no log. The iRacing side turns the answer into `fuel.lapRecorded`, whose content does not change.
6. **The sim reports two things that happen, and sets no fields of the tracker.** One is that the readings were interrupted, by a replay or a garage visit: the lap in progress is dropped and the finished ones stay. The other is that the session changed: the old figures stay until the driver is back in the car and the green is out, for planning fuel in the garage.
7. **Starting from the stored laps moves too.** That another car or track clears the laps, that stored laps go ahead of the driven ones, and that invalid laps are dropped first when the list is full, is the same for every sim. It answers with what it did, and the iRacing side logs it.
8. **The pit-lap rule moves with it** (`diff/pit-lap.ts`, what an out lap and an in lap are). The iRacing lap events read it from `track-data`, so there is still one rule.
9. **The statistics and the list of litres per lap move as well,** so no sim has to pick out the laps that count before it fills `fuel.usedPerLap`.
10. **No limit is a count of readings.** They are all in seconds or litres already, so nothing needs retuning for a sim that reports five times a second. On our recorded race at Oran Park, one reading in twelve (5 a second) finds the same 15 laps as all of them (60 a second), with the same seven counting. The fuel differs by at most 0.006 l a lap and the lap time by at most 0.15 s.

What moves is dropped from `sim-events-iracing`, with no re-export.

## Sim boundary

Neutral, in `track-data`: everything in the decisions.

iRacing's, in `sim-events-iracing`: reading the telemetry into the plain values, which flags mean a caution, which session states are before the green or after the chequered flag, the kind of session from iRacing's text, the car and track ids, publishing the event, the log lines, and when a replay or a session change begins.

Named exception: the fuel countdown (`diff/fuel-laps-left.ts`) stays. Which of its parts are iRacing's depends on how the race ends, which is work of its own.

## Out of scope

- The fuel countdown, as above, and every setting and key that shows fuel.
- Any change to which laps count.
- Energy other than litres of fuel.
- The format of the stored laps, which stays as it is.

## Testing

- The tracker's tests move with it and speak plain values. They keep every case they have today.
- The crossing, the refuel, the pit lap and the chequered flag also run at 5 readings a second.
- The recorded race runs through the iRacing side at 60 and at 5 readings a second, and its laps are held: the same laps, the same ones counting. It has four pit stops. This is new, since today's check of that race stores no fuel laps.
- Before the old code goes, old and new run side by side over that race and over made-up drives with refuels, tows, replays, session changes and restarts. Every lap has to be identical. This is done once and not kept.
- iRacing's translator tests for the fuel history stay as they are, apart from imports.
- No hand test: nothing a driver sees or hears changes.

## Rejected

- **Putting it in `race-model`.** It holds the race between cars. This is one car's own fuel, and the laps it starts from are in `track-data`, which `race-model` may not import.
- **One step that both tracks and loads the stored laps.** iRacing runs each step so that a failure in one costs only that one, and a failing store should not stop the laps from being counted.
- **Publishing the event from `track-data`.** It has no dependencies, and another sim may have to do something else with a lap.
