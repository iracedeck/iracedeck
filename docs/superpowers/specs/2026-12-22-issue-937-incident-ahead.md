# Epic: incident ahead

> **Issue:** [#937](https://github.com/iracedeck/iracedeck/issues/937), [#1978](https://github.com/iracedeck/iracedeck/issues/1978), [#1979](https://github.com/iracedeck/iracedeck/issues/1979) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Goal

The driver is warned of a stopped or crashed car ahead before the yellow shows, with the corner's name when it is known. #937 carries the detection rules, the window and the wording.

## Work Items

| Work Item | Kind | Changelog fragment | Hand test |
| --- | --- | --- | --- |
| #1978, detect a stopped or crashed car ahead | Groundwork | None | None: agents verify it on recordings |
| #1979, the call, with the corner name | Complete slice | Its own | Niklas, once |

They run one after the other. **The gate between them:** #1979 makes no clip until #1978 has been run over recorded sessions and its list of detections, right and wrong, has been read. The epic lead settles the event's payload before #1978 starts, and amends this spec.

## Decisions

1. **Detection is proven before it is voiced.** iRacing reports no crash, so a wrong rule is a false alarm in the driver's ear. That is why this is split although it gives one thing to test.
2. **Standing cars are read through the measurement #1113 added** (`traffic-arrival.ts`: progress along the lap over a window of session time), not through a second speed calculation as #937's text proposed before it existed. If the threshold or window must differ, the shared reader takes it as a parameter.
3. **One incident per place.** Cars close together on the road merge into one incident, announced once. The thresholds in #937 are the starting values; the run over recordings tunes them. Decision 10 adds the corner.
4. **The local yellow wins.** While it is out for the player the call is dropped, also at speak time, and does not come back afterwards.
5. **The corner's slug travels on the event,** so the audio layer never reads track data. A missing corner or clip falls back to "Seems there's an incident ahead."
6. **The event is `incidentAhead.raised`,** published once per incident with: the first car the player reaches, how many cars are stopped there, the distance in meters, how many corners start before it, the corner (name and slug), and whether it was seen to happen within range (`crash`) or was already there when the player came up to it (`entered-range`). The corner count and the corner are `null` where the track has no corner data.
7. **A stopped car** is one on the circuit, on or off the track, under 30 km/h for 2 s. Stopped cars within 200 m of each other are one incident. A car that has been called counts as driving again above 45 km/h, so one limping round the lap is called once. The place is remembered for 10 s after the last called car has left it. A new crash beside a limping car somewhere else is called.
8. **In range** is up to 1 km or up to three corners ahead, whichever reaches further, and never more than half a lap.
9. **When it stays silent.** Before the green, under a full-course caution, after the race, in lone sessions and in replays. For 5 s after a green, a connect or a return from a replay view, slowness does not count, so a standing grid is no incident. A look at the replay of up to a minute does not repeat a call. While the player is slow themselves, an incident around them is used up, and one further on waits until they drive. Everything waits while the player is in the pit lane.
10. **One call per corner.** Incidents in the same corner at the same time are one call, also when they are more than 200 m apart: "Seems there's an incident in Attwood Curve. Involving multiple cars." That takes in a car further on in the corner that is not in range yet, and one that stops there within 10 s of the call. A later incident in that corner is called again. Two incidents in different corners get a call each.
11. **Nothing under three seconds away.** An incident the player would reach in less than 3 s at their speed is not called, and not later either: they see it before the line ends. A call that had to wait is checked again before it is spoken.
12. **The same car is called again.** A car that drives on and crashes again is a new incident, however soon and in the same corner too, except within the 10 s of decision 10 or beside a place that was just called. Niklas, 2026-12-26: "It's important to hear it even if it's the same car in different places." A quiet period per car was rejected for that reason.

Decisions 10 to 12 come from the first run with real drivers, a practice at Okayama on 2026-12-26: 12 calls in 12 minutes, one with the car 45 m ahead, and one corner named twice in a row.

## Rejected

- **Tuning it on a test drive.** Incidents cannot be ordered up; recordings hold many.
- **Using the off-track flag alone.** Cars run wide every lap.

## Out of scope

- Repeating the call for a wreck that stands for many laps.
- Incidents behind the driver.
- Meatball and black-flag calls about other cars (#936), beyond not speaking about the same car back to back.

## Testing

- #1978: tests for the debounce, the merge, the silent phases #937 lists, and a report over recorded sessions naming every detection as right or wrong.
- #1979: scenario tests for the three wordings, the yellow at speak time and a missing corner clip; harness buttons for each.
- By hand: Niklas, in a race or a replay-backed harness run with an incident ahead.
