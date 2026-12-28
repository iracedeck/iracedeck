# The leader catches the pace car: a continuous measure armed by a transition that was seen

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or the callout rules, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1170 (extends #1127 and #1168). `pit-crew.caution-leader-caught` warns that the cars ahead are about to slow, at a moment no flag reports: the leader closing up to the pace car.

- **Arm a measurement on a transition you saw, never on the presence of what you measure against.** At a road course the pace car waits parked and reads `OnTrack` from before the start, so "the pace car is on track and the leader is close" is true every time the leader drives past it. Its *coming out* (`AproachingPits` to `OnTrack`, the edge that publishes `paceCar.deployed`) happens once per caution at both kinds of track. `diffPaceCar` returns that edge so it is read once.
- **The arming tick measures too.** The pace car can come out right in front of the leader. Waiting for an approach would lose the earliest warning.
- **The window closes where the call goes stale.** The pickup ends it, and the contract's `speakGate` asks for the same phase (`"waving"`), narrower than the family's "a caution is out", because a fire waiting for the bus is not asked its `where:` again.
- **The model decides, the diff reads (#2108).** `race-model`'s `leader-catch.ts` holds the state and the distance and takes places round the lap as numbers. It has two steps, so the diff resolves the leader and reads cars only while there is something to measure.
- **The event states a fact, and the contract decides who it is for.** `playerAtFront` is in the payload. That the front car hears nothing is the contract's `where:`, so no voice pack has to know.
- **No `family`, though it is a caution call.** It can come on the tick of "Pace car's out", and same-family preemption would cut that line.
- **The distance is metres, not a share of the lap or a time.** Braking distance does not grow with the track, and iRacing scores the pace car against another reference lap, so its `CarIdxEstTime` cannot be compared with the leader's.
