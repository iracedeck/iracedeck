# Epic: race distance calls

> **Issue:** [#939](https://github.com/iracedeck/iracedeck/issues/939), [#1974](https://github.com/iracedeck/iracedeck/issues/1974), [#1975](https://github.com/iracedeck/iracedeck/issues/1975), [#1976](https://github.com/iracedeck/iracedeck/issues/1976), [#1977](https://github.com/iracedeck/iracedeck/issues/1977) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Goal

A driver hears how much of the race is left at the marks they chose, in laps or in time, whichever ends the race, and once when it is half done. Today only "Ten to go" and "Five to go" exist, and only when iRacing raises them. #939 carries the marks, the defaults and the behaviour; this spec records how the work is split and what is settled across the pieces.

## Work Items

| Work Item | Kind | Changelog fragment | Hand test |
| --- | --- | --- | --- |
| #1974, race distance events | Groundwork | None | None: agents verify it |
| #1975, laps to go | Complete slice | Its own | Niklas, once |
| #1976, time remaining | Complete slice | Its own | Niklas, once |
| #1977, halfway | Complete slice | Its own | Niklas, once |

#1974 merges first. The other three then run in parallel. No flag: every slice is complete on its own. The payloads are settled in *Decisions* below.

## Decisions

1. **One detector, three events:** `race.lapsRemaining.crossed { count, atHalfway }`, `race.timeRemaining.crossed { minutes, atHalfway }` and `race.halfway.crossed { unit, remaining }`, with `unit` `"laps"` or `"minutes"`. The time event always counts in minutes, hours included. The marks are constants in `@iracedeck/event-bus` (`RACE_LAPS_REMAINING_MARKS`, `RACE_TIME_REMAINING_MARKS`), shared by the detector and the callouts.
2. **The limit that ends the race comes from `session-limit.ts`** in `@iracedeck/iracing-sdk`, written after #939 was filed. It already decodes both sentinels and holds the whichever-ends-sooner rule. #1974 adds no second comparison. Marks are published for the binding limit only, so a 10-lap race with a 23.7-hour clock never says "Twenty-three hours to go." A race with both limits has no answer until the leader has set a racing lap; a mark reached before then is published once the answer is in, if it is still true.
3. **Silent seed, then falling edges, and only what is still true.** The first reading after the green, or on connecting, is taken without an event. A mark is published at that very lap count, or less than 30 seconds after that time; one jumped over is passed in silence. More laps (a higher total) or a minute or more added to the clock starts the count again. The lap count also rises when the leader drops out, and that alone does not. Watching a replay repeats nothing and calls nothing late.
4. **Halfway and a mark on the same number: the listener's setting decides** (Niklas, 2026-12-25). With halfway on, only the halfway line plays; with it off, the mark is still called. So the detector publishes both, halfway first, and flags the mark `atHalfway: true`; the calls in #1975 and #1976 stay silent on a flagged mark only while the halfway setting is on. In a timed race the two can lie up to half a minute apart and still be the same number of minutes, and they are treated as one. Halfway is published once per race, needs a known total (none is guessed), at least two laps or a minute left, and is given up once less than 40 % of the race is left.
5. **The old pair is removed with #1975,** end to end: events, settings, clips and harness buttons. A stored choice for the old pair is not carried over; the new defaults (10 and 5) match it.
6. **Marks keep speaking under a full-course caution.** The clock runs and the information matters for strategy.

## Rejected

- **One issue with one PR.** About 42 clips per voice, three behaviours and a removal give one long review and a test nobody can do in one sitting.
- **Dropping the mark at the midpoint in the detector.** It would stay unsaid for a driver who turned halfway off.
- **Each callout reading the telemetry itself.** Three copies of the binding rule and the seed would drift.
- **Keeping the sim's own pair beside the new marks.** The driver would hear "Ten to go" twice.

## Out of scope

- A mark at one lap to go: the leader's white-flag callout owns that moment.
- Marks in practice and qualifying.
- An estimate of the laps left in a timed race.

## Testing

- #1974: translator tests for the seed, a drop over several marks, an extension, the halfway collision, a leader dropping out, a replay view, and a 10-lap race with a 23.7-hour clock, built from that capture's published figures because the recording is not in the repository.
- Each slice: scenario tests, harness buttons per kind of mark, clips approved on a review page after their text is approved.
- By hand, once per slice: a lap race, a timed race, and either one through its midpoint.
