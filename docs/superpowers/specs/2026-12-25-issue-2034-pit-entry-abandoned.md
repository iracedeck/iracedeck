> **Issue:** [#2034](https://github.com/iracedeck/iracedeck/issues/2034) · **Related:** #476, #650, #1201, #1407, #1728, #1869 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Drop the pit-entry callout when the driver doesn't pit

## Amended 2026-12-31, before the work starts

Where this section and the text below differ, this one holds.

1. **What has shipped since.** #1728, #2066 and #2227 are on master. Where the racing line is known to run through the zone, a stop is now called at the pit-road line or when the driver brakes for the pits, and distance in the zone calls nothing there. So the false call this issue is about is left where a track isn't known yet, and where a driver calls the stop off. Nothing in the decisions depends on which sign announced the entry.
2. **The rule moves to `race-model`.** Whether an announced entry is off is the same question in every sim, so it is a step there, `pit-entry-abandoned.ts`, with its state as a slice. Each step gets four plain values: whether an entry was announced on it, where the car is (on the track, in the entry zone, off the track, or in the pits or gone), its speed in m/s or none, and the session time in seconds. It answers whether the entry was abandoned on this step. The two constants live there. Without a speed only the 2 s rule counts. When the session time jumps back, the entry closes without an event. Decision 3's fallback to `SessionTick` stays: the translator turns ticks into seconds before the step sees them.
3. **`diff/pit-entry-abandoned.ts` in `sim-events-iracing` only translates:** it reads the car's surface, its pit-road flag, its stall, its speed and the clock, calls the step and publishes the event. Decision 3 on where it runs in the tick stands.
4. **Three contracts end on the event, not two.** #2157 is built first and makes the limiter reminder a call of its own, `pit-crew.limiter-entry`, which gets the same `endsOn` and the `pit-entry` frame. When the reminder is cut while the readback waits, there is still one dismissal.
5. **Pack version.** This change needs no newer plugin by itself, but #2157 has raised both packs to 3.14.0 by then, and that stays.

## Sim boundary

Neutral: the event, the rule and its constants (`race-model`), the contracts and the words. iRacing only: reading where the car is, how fast it goes and what time it is (`sim-events-iracing`). The step works on times and never counts readings, and is tested at 60 and at 5 readings a second.

## The problem

`pitLane.approaching` is published as the player reaches the pit entry zone, so that the readback's limiter reminder comes in time. A driver who then stays out still hears the whole plan. #1728 holds the call back once a track is known to be clipped, but its spec accepts one false call before that, and a stop called off late on a long pit entry is called too.

Niklas, 2026-12-25: "don't talk the whole pit callout with fueling and all when I'm speeding away. We could dismiss it with something like '...oh, you didn't pit. My bad.' if the car speeds up and is not on the pit road." And: "Add multiple callouts for that situation."

The audio side exists: a contract's `endsOn` ends its line wherever it is, and the frame's `cut` is what he says as he abandons it (#1407). What is missing is the event, and words that fit.

## Decisions

### 1. A new event, `pitLane.entryAbandoned`

An empty payload: "a pit entry that `pitLane.approaching` announced will not happen; the car is back on the circuit without having reached pit road." It is published at most once per announced entry, and never for an entry that was not announced. Any sim that can announce an entry can tell this.

### 2. When an entry counts as abandoned

A tracked entry opens with `pitLane.approaching`, and closes silently on any tick that reads the car on pit road, in its stall or out of the world (a tow, a reset). That is a condition, not an edge, and it holds on the announcing tick too: a dirt oval announces on pit road, and so does a short entry at a track known to be clipped, and neither may open one.

While it is open and the car reads `OnTrack`, it is abandoned at the first of:

- **Speeding up:** the car is `PIT_ABANDON_SPEED_GAIN_MPS` = 3 m/s (about 11 km/h) faster than its slowest since it came back onto the track.
- **Time:** `PIT_ABANDON_ON_TRACK_S` = 2 s on the track, by `SessionTime`. This covers a car already at top speed, or held up by traffic.

Back in the zone, both start over. `OffTrack` neither counts nor starts over, since a car can run wide on its way in.

The numbers are judgements. In #1728's Oran Park recording one car read the track for 0.35 s between two zone readings and then pitted. Gaining 3 m/s in that time takes nearly 0.9 g, which a car on its way into the pits does not do. A car at full throttle gains it in roughly 0.5 to 1.5 s, depending on its speed. The recording is replayed before the constants are committed. It is a file on Niklas's PC, not in the repository.

- **Niklas's own car** checks both rules: every pass without pitting is abandoned, and no entry that ended on pit road is.
- **The other cars' 187 pit entries** check the 2 s rule. The sim gives no speed for them, so for the speed rule it is worked out from their lap position, smoothed, since those positions repeat and jump.

`OnTrack` is required even when the car speeds up inside the zone. Speeding up there proves nothing until it has left, and the zone ends within a second or two at that speed.

### 3. Its own step, after the readback's

A new diff, `diff/pit-entry-abandoned.ts`, with a slice of its own. It reads the announcement from `pending` and the rest from telemetry, so it knows nothing of #1728's episodes and works the same whether the call came at the zone's edge or at 100 m.

It reads the stall and the clock as `diffPitApproach` does (`isPlayerInPitStall`, `readPitApproachClock`), so the 2 s still run on `SessionTick` when `SessionTime` is missing.

It runs after `diffTireWear`, which has to follow `diffPitReadback` directly. `endsOn` needs the end never to be published before its trigger on the same tick, and the triggers are `pitLane.approaching` and `pitService.readbackRequested`. Publishing it from `diffPitApproach`, the obvious place, would come before the readback's trigger and fail `ends-on-order.test.ts`.

The replay wipe and a session change drop the slice without an event. The engine drops waiting lines there, and a line being spoken finishes, as it does today.

### 4. Two contracts end on it

`pit-crew.pit-readback-entry` and `pit-crew.no-limiter-entry` get `endsOn: { event: "pitLane.entryAbandoned", … }`. The engine's existing rules then give:

| The line is | The driver hears |
| --- | --- |
| waiting, or cut by another call and stashed | nothing more |
| in its opening click | nothing |
| being spoken, its last clip included | a cut, then a dismissal |
| finished | nothing more |

On a car without a limiter both lines are called, but only one is playing at a time and the other is waiting, so there is never more than one dismissal.

No dismissal follows a finished readback. That is more likely with Shawn (Short callouts), whose readbacks are shorter. An apology after the fact would be one more call on a lap where nothing happened.

Each line keeps its own switch. With both off there is nothing to end, so nothing is said. No new setting.

### 5. The words are a frame of their own

Both first-party scripts gain a frame `pit-entry`: `open` and `close` as in `radio`, and a `cut` that draws from a new pool, `radio/not-pitting`, before the same closing steps. The shared steps move into two fragments, `radio-open` and `radio-close`, which both frames include, so the beeps cannot drift apart. The two entries name it with `frame: "pit-entry"`. The grammar has had both parts since #1407, so there is no grammar change, and the packs' `minPluginVersion` stays.

| Clip | `default` | `shawn` |
| --- | --- | --- |
| `not-pitting-01` | "Oh, you didn't pit. My bad." | "Not pitting. My bad." |
| `not-pitting-02` | "Oh, we're not pitting. Never mind." | "Oh, staying out." |
| `not-pitting-03` | "Wait, you're staying out. Forget all that." | "No stop. Never mind." |
| `not-pitting-04` | "Ah, you stayed out. Scratch that." | "You stayed out. Scratch that." |
| `not-pitting-05` | "Hang on, that wasn't a pit stop. Carry on." | "No pit, then. Carry on." |

The words belong to a frame and not to a callout, so they are heard exactly when the readback was cut, and need no switch, weight or cooldown.

A third-party pack needs no change: its readback is cut too, followed by its own `cut` line or its closing click. The release's "Audio changes" post says how to add lines.

## Rejected

- **A callout of its own, triggered by the event.** It would have to know whether the readback was cut, waiting or finished, which only the engine knows, and it would say "my bad" about a call nobody heard.
- **The existing "Never mind".** It costs no clips, but Niklas asked for words about the pit stop, and several of them.
- **Dismissing on the first tick back on the track.** A car that wavers over the zone's edge would be told it isn't pitting on its way into the pits.
- **#1728's 5 s rule for a clip.** It decides what to remember about a track, where waiting is free. Here, 5 s is most of the readback.
- **Speeding up alone.** A car at top speed or behind another would hear the whole readback.
- **A second `endsOn` event or a per-line dismissal in the engine.** The frame does it already.

## Accepted gaps

- A driver who is back on the track for 2 s and then pits after all hears the dismissal. If that is within 10 s of the first call, #650's cooldown keeps the readback from starting again.
- A driver who is towed, resets, leaves the car or changes session while the readback is being spoken hears it to its end, as today. The event means the car is back on the circuit, so it is not published there.
- A car that goes off at the pit entry and stays off hears the readback to its end.

## Order of work

After #1728, whose branch changes the pit-entry detection, the tick order and the event's documentation.

## Affected artifacts

- `event-bus`: the event. `sim-events-iracing`: the diff, its slice, `TICK_ORDER`, `CLAUDE.md`.
- `audio-scenarios`: `endsOn` on two contracts and their descriptions. `audio-assets`: the frame, the two fragments, ten clips, both packs' versions and catalog entries.
- `scenario-harness`: `event-names.ts` and two buttons.
- The tests that hold these two entries to no frame of their own (`readback.test.ts`, `no-limiter.test.ts`) change.
- Website: the Pit Crew page, the voice pack format page (which explains `cut` through "never mind" alone), the pack reference, a `Features` changelog fragment. A callout example in `docs/race-engineer-callout-examples/`.

## Out of scope

- The autofuel lines (#1869). They report a change the sim made to the plan, which is still true out on the track.
- The exit readback and tire-wear report that `pitLane.approaching` cancels. An abandoned entry does not bring them back.
- When the entry is called, which is #1728's.
- Other cars' pit calls.

## Testing

- **The diff:** abandoned by speed, and by time at a steady speed; a 0.35 s waver that then pits; back in the zone starts both over; `OffTrack` holds; pit road, the stall and a tow close it silently; once per announced entry; nothing without an announcement; nothing on a dirt oval; nothing for an entry called at the pit-road line, its way out included; a missing `SessionTime`; a call at 100 m on a long entry; a replay wipe.
- **The Oran Park recording,** as in decision 2, cut into a fixture.
- **Order:** `tick-order.test.ts` with the new row, and `ends-on-order.test.ts` over both contracts with no exemption.
- **Engine, over the real contracts and both scripts:** every row of the table in decision 4, and a car without a limiter gets one dismissal. A pack without the frame plays its own `cut`.
- **Scenario harness:** "Drive through the pit entry" (the readback is cut and dismissed) and "Waver at the pit entry, then pit" (the full readback, no dismissal). Both drive the speed and the session clock, which no preset sets. The first says in its description that it also teaches the mock that the zone is clipped, so the next press is silent until a reconnect.
- **By hand (Niklas):** the clip texts before they are generated and the clips on a review page; both buttons in both voices; and in the sim, at a track not yet known to be clipped, a pass through the pit entry at speed, then a real stop.
