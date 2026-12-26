# Halfway — a call that speaks for another family's mark

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1977 (epic #939). Extends #1975 and #1976. Demonstrates **two calls on one number, where the listener's switch decides which is heard**, and **an amount rounded to the clips there are**.

- **The detector publishes both and flags one.** `race.halfway.crossed` comes first, and a mark on the same number carries `atHalfway`. Dropping the mark in the detector would leave it unsaid for a driver who switched halfway off.
- **The flagged mark asks whether the other call will really be made** (`isHalfwayCalled`): its opt-in is on AND the active voice scripts it (`engine.isScripted`). The switch alone would lose the number in a pack that skips the halfway entry.
- **"About" only where the number is rounded.** Two to 30 laps have a line each and are said exactly, since a lap count is exact (Niklas, 2026-12-26). For more laps and for time, `halfwayAmountBase` takes the nearest recorded amount, and gives none where even that is more than a tenth off; the amount is an optional clause, so the opening line then stands alone. Every mark that can fall on a midpoint is a recorded amount, held by a test: a silenced mark's number must still be said. The speak-time gate allows the same looseness, and a cut line comes back (`dropWhenCut: false`) without being gated again, so the var reads what is left as the line is spoken rather than from the event.
- **Don't reuse number clips without listening.** The issue planned on the `position-number` clips, which say "P fifteen".
- **A call that others are left to can't be the one given up.** It has a family and supersede group of its own, so the next mark doesn't replace it, and waits longer than a mark by as much as a silenced mark can trail it.
- **An exception to stitching.** The amounts follow the opening line but carry no `previous_request_ids`: Niklas compared four of them per voice with stitched takes, joined to the opening line, and kept the unstitched ones (2026-12-26). Each is a whole sentence of its own. Not a precedent for a new clip.
