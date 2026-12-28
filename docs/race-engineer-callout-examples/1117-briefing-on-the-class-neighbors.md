# Briefing on the class neighbors: a clock over a shared memory

A point-in-time worked precedent, indexed in `.claude/skills/callout/examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or the `callout` skill, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1117, which took over #944. Spec: `docs/superpowers/specs/2026-09-04-issue-1117-neighbour-briefing.md`, whose amendment of 2026-12-28 wins over the text below it. In a race the engineer tells the driver about the car one place ahead and the one behind in class, when it is new and then every few laps: the gap and its trend, and the first time the driver's ratings. Five patterns are worth copying.

**The sim says when, the catalog says whether.** `race-model` (`class-neighbor-watch.ts`) decides when a neighbor has settled and when a lap with it is done, for any sim. The translator only reads the cars and publishes `classNeighbor.offered`, on every lap. How many laps pass between two lines is a setting, so it is the family's: a held-back line is simply taken up at the next offer.

**A lap that falls in a bad moment is owed, not lost.** The first version looked for the lap in the tick it was completed, so a neighbor that ran wide on the line, or a player who brushed the pit entry, cost a whole lap. It now remembers the laps at the last offer and compares.

**A memory shared between families decides the words, not the moment.** Ratings are told once per car, asked of the record of what was said (#2110). The closing-car call may have told them first; the line then holds only the gap and the trend, which is still worth saying.

**Every clause is optional, so the gate refuses the empty line.** A script whose parts are all optional would say "Car ahead" and stop. `speakGate.admit` sees which vars resolved and refuses when neither the gap nor a rating did.

**A line that comes back after a cut must read its own record as unsaid.** The gate has recorded the ratings by then, so asking the record again would leave them out. What the line tells is kept by its event, and the replay reads that.
