# Faster class approaching: a call that re-arms on its own rule

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1119 (epic #1973, on the measurement of #1981). Specs: `docs/superpowers/specs/2026-09-04-issue-1119-faster-class-approaching.md` and `2026-12-22-issue-1973-cars-closing-on-you.md`. A car of a faster class catching the player is called about fifteen seconds before it arrives, with the cars in between, again when that changes, and once as it gets there. Seven patterns are worth copying.

**Say what the driver takes the number for.** The first version spoke the gap, "Faster car closing, nine seconds.", and was driven once: the car came 72 seconds later. A gap in seconds sounds like an arrival. The call now estimates the arrival, from the mean of what the class laps give and what the last half minute showed, since either alone swings too far within a lap.

**Work the number out when it is heard.** The event carries the unrounded arrival and its timestamp. The var subtracts how long the fire waited and how far into the line the number comes, so the radio being busy does not make it wrong, and the `speakGate` drops the line when too little is left.

**Judge on the shared measurement, remember on your own.** `diffFasterClass` measures no gap: which cars are faster, how far behind and who is in between come from `stepRoadCars` in the same tick. What it keeps is what it has said about each car, and when that is forgotten: once the car has passed, or has stayed out of reach for a full lap. The measurement's approach id changes sooner. The pass is read from the two lap positions, so it also counts while the player is in the pits and nothing is measured.

**A follow-up needs its first call to have been heard.** "Two cars." on its own is a riddle. The translator cannot know what was spoken, so each first call has an id that the later ones carry; the first call's `speakGate.admit` notes it and `release` takes it back when the line is cut. The contracts have no `family`, because a family-mate cuts the line in flight and an update would cut the call it follows.

**One call for a group.** A first call covers the train behind its car, each closing car within three seconds of the one ahead, as `followers` on the event. A car that joins later is held back without being noted as called: it is judged again each tick, so it gets its call if the car it was following pits.

**Hand off to a flag at speak time.** The last call is dropped when the blue-flag line was spoken in the last five seconds. What counts is that it was heard, not that the flag is shown, so the blue flag's own `speakGate` always admits and records the moment (`wasBlueFlagSpokenWithin`), and a blue line cut before it was heard takes the moment back (#1199). Never wait for the flag itself: some sessions do not show it at all.

**Wait a lap after slow running.** The gap is a crossing time, so it shrinks for every car while the field speeds up at a start or a restart, which reads as closing. The calls therefore begin a lap of the player's class later, as the gap calls do.
