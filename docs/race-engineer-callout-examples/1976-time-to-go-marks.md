# Time to go — one contract for a uniform set, one per mark for the rest

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1976 (epic #939). Extends #1975 (`1975-laps-to-go-marks.md`). Demonstrates **when a value becomes a var instead of a contract**.

- **The opt-in decides the split.** The seven minute marks have a switch, a contract and a pool each. The 23 full hours share one switch, so they are one contract whose line is the var `raceMarks.hoursToGo`, with every pool it can name declared in `draws`.
- **The hour clips are a group of their own** (`race-hours`). A group a script addresses by path must have all its clips addressed by path, so clips reached through a var don't share it.
- **The speak-time gate asks the clock.** A mark is said less than 30 s past its time, the same lateness the detector allows itself, so waiting for the radio adds nothing to it. The harness mock has a session clock of its own, so the buttons take it away first.

*Later:* #1977 extended this — see `1977-halfway.md`.
