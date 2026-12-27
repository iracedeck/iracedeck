# Faster class approaching: a call that re-arms on its own rule

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1119 (epic #1973, on the measurement of #1981). Specs: `docs/superpowers/specs/2026-09-04-issue-1119-faster-class-approaching.md` and `2026-12-22-issue-1973-cars-closing-on-you.md`. A car of a faster class catching the player is called as it comes near, with the cars in between, again when those get fewer, and once as it gets there. Six patterns are worth copying.

**Do not speak a number you can only guess at.** The first version spoke the gap, "Faster car closing, nine seconds.", and the driver took it for an arrival: the car came 72 seconds later. The second estimated the arrival and said "With us in about fifteen seconds.", and the first online race (2026-12-27) proved it wrong too: the class laps put the two classes about one second a lap apart, and the cars gained four to five. The estimate now only decides when to call, and the line names what is certain, the cars in between.

**Give an estimate a floor it cannot miss.** With that estimate alone, the first call came less than three seconds before the last one in both approaches of that race. A closing car three seconds behind is therefore called without waiting for the estimate to reach the notice, unless its last call is due within five seconds. Two seconds put the calls 14 and 24 seconds apart in the replay, but the blue flag comes at about 1.5 seconds, too soon after it, as the next race showed.

**Judge on the shared measurement, remember on your own.** `diffFasterClass` measures no gap: which cars are faster, how far behind and who is in between come from `stepRoadCars` in the same tick. What it keeps is what it has said about each car, and when that is forgotten: once the car has passed, or has stayed out of reach for a full lap. The measurement's approach id changes sooner. The pass is read from the two lap positions, so it also counts while the player is in the pits and nothing is measured.

**A follow-up needs its first call to have been heard.** "Two cars." on its own is a riddle. The translator cannot know what was spoken, so each first call has an id that the later ones carry; the first call's `speakGate.admit` notes it and `release` takes it back when the line is cut. The contracts have no `family`, because a family-mate cuts the line in flight and an update would cut the call it follows.

**One call for a group.** A first call covers the train behind its car, each closing car within three seconds of the one ahead, as `followers` on the event. A car that joins later is held back without being noted as called: it is judged again each tick, so it gets its call if the car it was following pits.

**Hand off to a flag at speak time.** The last call is dropped when the blue-flag line was spoken in the last five seconds. What counts is that it was heard, not that the flag is shown, so the blue flag's own `speakGate` always admits and records the moment (`wasBlueFlagSpokenWithin`), and a blue line cut before it was heard takes the moment back (#1199). Never wait for the flag itself: some sessions do not show it at all.

**Wait a lap after slow running.** The gap is a crossing time, so it shrinks for every car while the field speeds up at a start or a restart, which reads as closing. The calls therefore begin a lap of the player's class later, as the gap calls do.

*Later:* #1199 refined this: no arrival time is spoken, a three-second floor for the first call, and a blue-flag line cut unheard no longer counts (`1199-closing-car-safety-rating.md`).
