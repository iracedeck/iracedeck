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
3. **One incident per place.** Cars close together on the road merge into one incident, announced once. The thresholds in #937 are the starting values; the run over recordings tunes them.
4. **The local yellow wins.** While it is out for the player the call is dropped, also at speak time, and does not come back afterwards.
5. **The corner's slug travels on the event,** so the audio layer never reads track data. A missing corner or clip falls back to "Seems there's an incident ahead."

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
