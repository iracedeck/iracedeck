# Laps to go — one contract per shared mark, and a retired pair of calls

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1975 (epic #939). Demonstrates **a family generated from a constant the translator shares** and **retiring a callout end to end**.

- **The marks are data.** `RACE_LAPS_REMAINING_MARKS` in `@iracedeck/event-bus` is what the detector publishes at, and `race-marks.ts` maps it to the contracts, the scenario-to-opt-in map and the clip sources. Only the settings registry spells the marks out, since a stored key is a published contract; the coverage test holds the two lists together.
- **The detector decides, the contract filters.** Which limit ends the race, the silent first reading and "never late" are `diff/race-distance.ts`'s (#1974). The contract asks two things: is it my count, and is this a race with the driver live in the car.
- **One `family` and one `supersedeGroup` for every mark**, so a newer mark replaces an older one playing or waiting. The time marks join the same two.
- **Retiring a pair.** The `flag.ten-to-go.raised` / `flag.five-to-go.raised` events, contracts, clips, harness buttons and settings went in the same change. A retired opt-in key leaves the registry, keeps its baseline row (marked `retiredBy`, and named in `RETIRED_KEYS`), and joins `RETIRED_SETTING_KEYS`, which deletes the stored value at the next start; the baseline test fails when that last step is missing.

*Later:* #1976 extended this (`1976-time-to-go-marks.md`); #1977 extended it to the halfway call, in a family of its own (`1977-halfway.md`).
