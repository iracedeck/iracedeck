# The car ahead after a pass — a line that asks who, as it is spoken

A point-in-time worked precedent, indexed in `.claude/skills/callout/examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or the `callout` skill, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #2239 (extends #2110's shared record; uses #2230's names). Spec: `docs/superpowers/specs/2026-12-31-issue-2239-name-the-car-ahead-after-a-pass.md`. "Sam ahead." after a pass you hold, when the next car in your class is under three seconds away.

**The event says when, the live readers say who.** `overtake.completed` names no car ahead, and gained no field for it: the line may wait, and a payload would then name a car that has pitted. One function, `carToCall`, answers the vars, the condition and the `speakGate`, so the words and the check are about the same car. This is the exception to "read the car from the event": there the line is about the event's car, here it is about whoever is ahead now.

**Between two lines on the same event.** "Nice pass." and the position fire on it too. The weight is one above background talk, so the line waits for the first and goes before the second in the queue. When "Nice pass." isn't said, both reach an idle radio, and there the order of registration decides, so the contract is registered before the readouts. A test holds both orders. It has no `family`, which would cut "Nice pass." short.

**One fact for the subject, one for the speaker.** `isAhead` in `said-about-car.ts` is written by every line that says who the car ahead is, seen in the vars its script used, and keeps this line from repeating it. `calledAhead` is written by this line alone, because only this one makes the briefing wait. One shared fact would have made the briefing wait after itself. A line writes all its facts in one `recordSaid` call, since a second call for the same event replaces the first.
