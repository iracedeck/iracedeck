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

#1974 merges first. The other three then run in parallel. No flag: every slice is complete on its own. The epic lead settles the payloads and the shared family in detail before #1974 starts, and amends this spec.

## Decisions

1. **One detector, three events:** `race.lapsRemaining.crossed { count }`, `race.timeRemaining.crossed { minutes }` and `race.halfway.crossed { unit, remaining }`, as #939 names them. The time event always counts in minutes, hours included.
2. **The limit that ends the race comes from `session-limit.ts`** in `@iracedeck/iracing-sdk`, written after #939 was filed. It already decodes both sentinels and holds the whichever-ends-sooner rule. #1974 adds no second comparison. Marks are published for the binding limit only, so a 10-lap race with a 23.7-hour clock never says "Twenty-three hours to go."
3. **Silent seed, then falling edges.** The first reading after the green sets the floor without an event. A drop over several marks publishes only the smallest. A sustained increase (an admin extends the race) clears the floor.
4. **Halfway wins over a mark on the same crossing** and advances the marks' floor. This is decided in the detector, not by the callouts, so the slices do not have to know about each other. Halfway needs a known total: none is guessed from an estimate.
5. **The old pair is removed with #1975,** end to end: events, settings, clips and harness buttons. A stored choice for the old pair is not carried over; the new defaults (10 and 5) match it.
6. **Marks keep speaking under a full-course caution.** The clock runs and the information matters for strategy.

## Rejected

- **One issue with one PR.** About 42 clips per voice, three behaviours and a removal give one long review and a test nobody can do in one sitting.
- **Each callout reading the telemetry itself.** Three copies of the binding rule and the seed would drift.
- **Keeping the sim's own pair beside the new marks.** The driver would hear "Ten to go" twice.

## Out of scope

- A mark at one lap to go: the leader's white-flag callout owns that moment.
- Marks in practice and qualifying.
- An estimate of the laps left in a timed race.

## Testing

- #1974: translator tests for the seed, a drop over several marks, an extension, the halfway collision, and the recorded 10-lap race with a 23.7-hour clock.
- Each slice: scenario tests, harness buttons per kind of mark, clips approved on a review page after their text is approved.
- By hand, once per slice: a lap race, a timed race, and either one through its midpoint.
