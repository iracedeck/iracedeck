# Halfway — a call that speaks for another family's mark

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1977 (epic #939). Extends #1975 and #1976. Demonstrates **two calls on one number, where the listener's switch decides which is heard**, and **an amount rounded to the clips there are**.

- **The detector publishes both and flags one.** `race.halfway.crossed` comes first, and a mark on the same number carries `atHalfway`. Dropping the mark in the detector would leave it unsaid for a driver who switched halfway off.
- **The flagged mark asks whether the other call will really be made** (`isHalfwayCalled`): its opt-in is on AND the active voice scripts it (`engine.isScripted`). The switch alone would lose the number in a pack that skips the halfway entry.
- **"About" buys a small clip set.** `halfwayAmountBase` takes the nearest of 84 recorded amounts, and gives none where the nearest is too far off; the amount is an optional clause, so the opening line then stands alone. The speak-time gate allows the same looseness, a tenth of the laps or a minute.
- **Don't reuse number clips without listening.** The issue planned on the `position-number` clips, which say "P fifteen".
