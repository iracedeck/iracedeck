# Terse time-sensitive callout that must never defer or cut — pit-box count-in vs service readback

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #646. **SUPERSEDED by #758** (see the #758 entry), which reversed this pairing after field experience: the countdown is the time-critical callout on approach and now outranks + interrupts the readback. What survives from #646: `queueable: false` on the count-in (a stale number must drop, never defer/replay — that half of the design was right and is unchanged), and the general engine semantics it exercised (TRANSIENT-band fires drop when busy; a higher-weight `interrupt` fire cuts a running lower-weight one). (Today: a fire drops when its bus is busy because it is not `queueable`, whatever its band, so the count-in drops for its `queueable: false`, not its TRANSIENT band — `queueOrDrop` in `scheduler.ts`.) Do NOT copy #646's readback-outranks-countdown weights — consult #758 for the current pairing.

*Later:* #758 superseded this, reversing its pairing — see `758-countdown-outranks-the-readback-resume-from.md`.
