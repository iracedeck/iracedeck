# Faster class approaching: a call that re-arms on its own rule

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1119 (epic #1973, on the measurement of #1981). Specs: `docs/superpowers/specs/2026-09-04-issue-1119-faster-class-approaching.md` and `2026-12-22-issue-1973-cars-closing-on-you.md`. A car of a faster class catching the player is called at the driver's notice window and once more at about three seconds. Six patterns are worth copying.

**Judge on the shared measurement, remember on your own.** `diffFasterClass` measures nothing: which cars are faster, how far behind and whether they are closing come from `stepRoadCars` in the same tick. What it keeps is only what it has said about each car, and when that is forgotten: once the car has passed, or has stayed outside the window for a full lap. The measurement's approach id changes sooner, when a car has dropped ten seconds back, which would repeat the call for a car that lost time in a fight. A consumer with a stricter rule than the shared one keeps its own memory rather than bending the shared rule. The pass is read from the two lap positions, not from the measurement, so it also counts while the player is in the pits and nothing is measured.

**One call for a group.** A notice covers the train behind its car, each closing car within three seconds of the one ahead. The event lists them as `followers`, the var picks the plural pool when there are any, and all of them count as called: a payload that says which cars were covered lets another callout skip them too.

**Hold back, don't mark as said.** A car that joins later, within three seconds behind one already called, is not called, and nothing is recorded about it: it is judged again each tick, so it gets its call if the car it was following pits.

**Hand off to a flag at speak time.** The second call is dropped when the blue-flag line was spoken in the last five seconds. What counts is that it was heard, not that the flag is shown or its opt-in is on, so the blue flag's own `speakGate` always admits and records the moment (`wasBlueFlagSpokenWithin`), as the traffic family's one-off ends do; a blue line cut before it was heard takes the moment back (#1199). The translator publishes the event either way.

**Cut only what comes back.** Both calls have `WEIGHT.NORMAL` with `interrupt`: they cut the lighter background lines, which wait and return, and wait behind an ordinary line, which a cut would lose for good. The number counts down, so the wait is short (four seconds, two for the second call) and `dropWhenCut` is set.

**Wait a lap after slow running.** The gap is a crossing time, so it shrinks for every car while the field speeds up at a start or a restart, which reads as closing. The calls therefore begin a lap of the player's class later, as the gap calls do.
