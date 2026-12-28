# No routine line just before a more urgent call

> **Issue:** [#1999](https://github.com/iracedeck/iracedeck/issues/1999) · **Related:** #652, #867, #1113, #1185, #1995, #1996, #1998 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **Decisions 1 to 3 are now #2109's.** The two holds are entries in the bus's list, of the kinds `pit-exit` and `alongside`. `playsThroughHold` is not built: the five limiter warnings get `passes: ["pit-exit", "alongside"]`, and so do the five Session Info readouts and the clips a key press plays. None of them passes #1996's `quiet`.
2. **The car comes from `road-cars`,** which #2108's Work Item 3 moves to `race-model`. It already knows the nearest car on each side. Decision 6's `findNearestCarOnTrack` would be a second choice of car that could name another one. `road-cars` gives a gap in seconds and a trend over about a tenth of a lap, which is too slow for this, so the model works out that car's distance in meters and its closing speed over the last half second itself.
3. **Order:** the pit-exit part needs only #2109. The alongside part also needs Work Item 3, and still ships only if decision 7's measurement passes.
4. **Two more calls pass the pit-exit hold.** The limiter's still engaged reminder (`limiter-on-track`) and the pit-service confirmations also play during the wait, since a long exit lane would lose them.

## Sim boundary

**Sim-neutral, in `race-model`:** the prediction that a car is about to come alongside. **Sim-neutral, in `audio-scenarios`:** both holds, their limits and who passes. **iRacing-only, in `sim-events-iracing`:** the time to the end of pit road, as today, and the radar's reading that a car is alongside.

## Context

Of 19 cut lines in the maintainer's logs up to 2026-12-23, two were cut by pit-exit calls and five within 0.3 s of starting (one line is both). #1998 and #1995 handle a line once a cut is due. This avoids starting it when we can tell that an urgent call is coming.

The two cases differ in what we know. On the way out of the pits the translator times the player's arrival at the end of the exit blend, so the moment is known. A car coming alongside has to be predicted, and nothing measures yet how well that works. Niklas approved the pit exit, and the second case only if the prediction holds up.

## Decisions

1. **A hold on the voice bus.** While it is on, a line below `WEIGHT.SAFETY` does not start: a queueable one waits, another is dropped, as under the spotter's focus floor. A line already playing goes on.
2. **Some lines pass a hold**, though not the spotter's floor. A contract field `playsThroughHold` is set on the pit limiter warnings, which are of ordinary weight and are true only on pit road: `limiter-speeding`, `limiter-dropped`, `limiter-missing`, `no-limiter-speeding` and `no-limiter-entry`. What the driver asked for with a key passes too: acknowledgments and Session Info readouts.
3. **The bus takes several floors at once**, one per owner. Today `acquireFocus` replaces whatever floor there is, so a hold and the spotter would end each other's. A fire is held by the highest floor that its `focusOwner` does not own. `belowFloor`, `heavierThanClips`, `busHeldBy`, `releaseFocus` and `stopAll` (which clears them all) follow, and `focus` in the debug state becomes a list.
4. **Held time counts towards a line's max wait.** Several lines have no speak gate and rely on that limit alone: the opponent-pit calls, and the sector call with its 1.5 s. So a line that becomes due early in a long hold is dropped as too old. That is accepted: for a routine line, late is worse than unsaid.
5. **Pit exit.** The pit-exit diff publishes `traffic.pitExitApproaching` once per exit, when the player is 7 s or less from the end of pit road (`secondsToPitRoadEnd`) or already past it, and before any `traffic.pitExit` on the same tick. The pit-exit call comes 3 s before that same point, which leaves about 4 s for a routine line to finish. `traffic.pitExitEnded`, which exists and covers every way an exit ends, ends the hold. Without learned landmarks there is no event and no hold, and no pit-exit call either.
6. **A car about to come alongside.** The translator publishes only the prediction, as `radar.approachStarted` and `radar.approachEnded`: the nearest car on the road, ahead or behind (`findNearestCarOnTrack`), is within 40 m, and its closing speed over the last 0.5 s brings it alongside within 2 s. It ends when the car is alongside or the prediction no longer holds. When the car is alongside, `radar.changed` is published before `radar.approachEnded` on that tick, pinned in `TICK_ORDER`: releasing a floor on an idle bus starts the next waiting line at once, so the spotter's floor must be up first. `radar.approachEnded` is also a teardown event.
7. **Decision 6 ships only if it is good enough.** Replayed over recorded races with traffic, against the radar's real changes: at least half of the cars that come alongside are predicted 1 s or more ahead, and at most a third of the holds are for a car that never does. If it fails, the pit-exit part ships alone and the result goes on the issue. The capture that confirms it is a race in close traffic recorded at full tick rate, with `CarLeftRight` and the per-car lap distances.
8. **One engine in the catalog owns both holds and their limits.** The pit-exit hold ends after 20 s at the latest and the alongside hold after 4 s. After an alongside hold that no car followed, none starts for 10 s, so close racing does not silence the engineer. These limits are the engineer's pacing, not facts about the sim, so they stay out of the translator.
9. **The engine ends its holds** on a pause, on leaving the live view, on a session change and when the engineer is switched off. The scheduler keeps focus floors through a pause, which the spotter needs, so its floor is left alone. A pit-exit hold is not taken again after a pause.
10. **Nothing is held for a call that will not come:** a hold is taken only when the calls it protects are switched on and the active voice has them, the rule the spotter's floor already follows.
11. **With the neighbouring changes.** #1998's waiting call obeys a hold unless it weighs `SAFETY` or more. Time under a hold does not count towards #1995's quiet moment. #1996's quiet window stays separate, and both can be on.

## Rejected

- **Holding lines for the whole of pit road.** A long pit lane would silence the engineer for half a minute.
- **Reading the ETA from the engine.** The catalog reacts to events; a poll would be a second reader of the pit exit.
- **Skipping the measurement** and shipping the alongside part on a guess. A wrong prediction makes the engineer late for no reason.
- **Stopping the clock on waiting lines during a hold.** A sector call could then play up to 20 s late.
- **A setting.** A hold lasts seconds and costs only routine lines that would be late, so there is little to choose.

## Out of scope

- Any other moment with a predictable call, such as the start lights or the pit box count.
- What happens to a line that is cut (#1995) or almost done (#1998).

## Testing

- Unit, scheduler: floors of two owners, released in either order; the owner's own lines under the other's floor; a waiting line past its max wait; a queueable and a non-queueable line; a line already playing; `playsThroughHold` under a hold and under the spotter's floor; an acknowledgment and a readout.
- Unit, hold engine: each edge of decision 9, both limits, the 10 s pause between alongside holds, and a protected call that is switched off or missing from the voice.
- Unit, pit-exit diff: the event once per exit at 7 s, with a long and a short blend; at once when the exit starts below that, and before the call; never without landmarks; always followed by the end event.
- Unit, tick order: `radar.changed` before `radar.approachEnded`, with a routine line waiting that must not start in between.
- The logged exit of 17:33:41 as a test: the pit line does not start until the player is on the circuit.
- The alongside prediction: the measurement of decision 6, kept as a test over the recorded race if it passes.
- Scenario harness: shortcuts that start and end each hold, with a routine line fired into it.
- By hand (Niklas): speeding on the way out of the pits still gets its warning; a stop in a race with others pitting, and close racing with the engineer still talking in between.
