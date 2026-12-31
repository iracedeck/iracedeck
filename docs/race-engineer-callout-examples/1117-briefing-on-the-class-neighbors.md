# Briefing on the class neighbors: a clock over a shared memory

A point-in-time worked precedent, indexed in `.claude/skills/callout/examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or the `callout` skill, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1117, which took over #944. Spec: `docs/superpowers/specs/2026-09-04-issue-1117-neighbour-briefing.md`, whose amendment of 2026-12-28 wins over the text below it. In a race the engineer tells the driver about the car one place ahead and the one behind in class, when it is new and then every few laps: the gap and its trend, and the first time the driver's ratings. Six patterns are worth copying.

**The sim says when, the catalog says whether.** `race-model` (`class-neighbor-watch.ts`) decides when a neighbor has settled, for any sim. The translator only reads the cars and publishes `classNeighbor.offered`. How many laps pass between two lines is a setting, so it is the family's.

**An offer is repeated until it has been spoken, never spent when it is published.** The first version offered a new car once and then once a lap. The usual way to lose a place is an incident, and the offer came within the ten seconds of silence after it, so the new car went unbriefed for a lap; a hairpin eight seconds after the line would have silenced every briefing of the race. The same car is now offered every five seconds, as `closingCar.entered` is, and the catalog drops what is not due.

**The memory is per car, not the last car per side.** Two cars trading a place would otherwise each be a different car than the last, and be briefed at every swap.

**A memory shared between families decides the words, not the moment.** Ratings are told once per car, asked of the record of what was said (#2110). The closing-car call may have told them first; the line then holds only the gap and the trend, which is still worth saying. The other way round the closing-car readout, which has nothing but the ratings, is not said at all while the car is still in the approach they were told in; its warning is, since no other line warns.

**Every clause is optional, so the gate refuses the empty line.** A script whose parts are all optional would say "Car ahead" and stop. `speakGate.admit` sees which vars resolved and refuses when neither the gap nor a rating did.

**A line that comes back after a cut must read its own record as unsaid.** The gate has recorded the ratings by then, so asking the record again would leave them out. What the line tells is kept by its event, and the replay reads that.

**Who the line is about is a condition, not an optional clause.** "Car ahead, Chris, the gap is…" was the name dropped into a line written without one. A name and a car need sentences of their own, so the script branches on `briefing.hasName`, and on `briefing.isClosing` and `briefing.isOpening` inside each branch. Every voice then words the twelve lines as it likes, the terse one with the figure first.

*Later* (#2248): `briefing.hasName` and `briefing.name` became `briefing.hasWho` and `briefing.who`, which is the first name or the car number, as the user chose for every call about another driver.
