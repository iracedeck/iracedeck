# A line that is almost done finishes before another cuts in

> **Issue:** [#1998](https://github.com/iracedeck/iracedeck/issues/1998) · **Related:** #652, #867, #1185, #1995, #1996 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **`mayCut(running, incoming)` gets a third answer,** "when the line ends" (#2109). The two settings, `cutsAtOnce` and the time left are asked there, for contracts and clips alike, and nowhere else.
2. **The waiting call asks `heldBy` before it starts,** so a hold it does not pass stops it too.
3. **Order:** after #2109, #1999 and #1996.

## Sim boundary

None: how a playing line ends is in `audio-scenarios` and `audio-service`, with no sim in it.

## Context

An `interrupt` contract of a higher weight stops the playing line at once, however little of it is left. The Stream Deck logs on the maintainer's machine up to 2026-12-23 hold 19 cuts of a queueable line: 16 by the spotter, two by pit-exit warnings, one by the pit box count. Three had under 1 s left, eight under 2 s, and seven were more than half said (lengths estimated from file sizes at 32 kbps).

Niklas asked for a nearly finished line to be left alone, with a setting for users who want the spotter to cut in whatever happens, and approved the defaults below.

## Decisions

1. **The measure is time left, not the share said.** Half of a long readback can be five seconds or more, which is too long to hold a warning back.
2. **Setting "Let a line finish"**, `raceEngineerLetLineFinish`: `off`, `1` (default) or `2` seconds. A line with that much left or less finishes when a cut is due.
3. **Setting "Spotter calls always cut in"**, `raceEngineerSpotterAlwaysCutsIn`, default off. Turned on, `pit-crew.spotter-call` and `pit-crew.spotter-info` never wait. With it off and the default limit, "Car left" is at most about a second late; the Radar ticks are on their own channel and are not delayed.
4. **Lines whose moment is exact never wait**, whatever the settings: a contract field `cutsAtOnce`, set on `start-light-ready`, `start-light-go`, the pit box count marks, `traffic-pit-exit-merge` and `traffic-rejoin-right-behind`.
5. **Time left is measured, not estimated.** The native addon reports the playing sound's position and length and the length of a file; `audio-service` caches lengths by path. The scheduler asks only when a cut is due: the rest of the playing clip plus the clips still to come, and it stops adding once the limit is passed. The frame's closing sound does not count: it is skipped when a call is waiting. A length that cannot be read means "cut", as today.
6. **The waiting call has a place of its own, ahead of the queue.** It is not a queued fire, since the spotter's contracts are not `queueable`. It starts in the same step in which the line ends, with no hold in between. One call waits per bus: a newer one of the same family replaces it, and a heavier one replaces a lighter one, which is then queued or dropped by its own rules.
7. **The wait is bounded.** A timer of the time left plus 500 ms cuts the line if it has not ended.
8. **The spotter decides its words when it plays.** While a call waits, the spotter keeps only the latest radar state. When the line ends it speaks for that state; if the cars have gone and the driver was never told of them, it says nothing, not even "Clear". Its focus floor is raised at the transition, as today, so no other line starts in between.
9. **Only cuts by weight wait.** A newer line of the same family replacing its predecessor, a pause, a session change, the engineer being switched off and #1996's quiet window all stop the line at once.

## Rejected

- **A percentage.** See decision 1.
- **The spotter exempt by default.** It makes 16 of the 19 cuts, so the feature would do almost nothing.
- **Finishing the current clip and dropping the rest.** Many lines are one clip, and the others would end in half a sentence.
- **Lengths in the pack manifest.** Every published pack would need a new build; reading the file works for all of them.

## Out of scope

- What happens to a line that is cut after all (#1995).
- Lowering the engineer under the spotter instead of cutting.
- Holding a line back because a cut is likely.

## Testing

- Unit, scheduler: 0.9, 1.0 and 1.1 s left with each setting; time left over several clips; an unreadable length; the waiting call before heavier queued lines; replacement in the waiting place; the bound; `cutsAtOnce`; each edge of decision 9.
- Unit, spotter: left becoming three wide while waiting speaks the latter; left and gone says nothing; "always cut in" on.
- Unit, audio: the mock and the fake report lengths and position; a missing file.
- The real addon, by the `qa` agent with `IRACEDECK_REAL_NATIVE=1`: reported lengths against the clips' real ones.
- Settings: defaults, stored strings, `usageMeta`.
- Scenario harness: a long line with a "Car left" button at 3 s and at 0.5 s before its end.
- By hand (Niklas): traffic in a race; whether a late "Car left" bothers him, and that the start, the pit box count and the merge call are as quick as before.
