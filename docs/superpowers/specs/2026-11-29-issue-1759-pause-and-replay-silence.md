# Silence on a paused sim, and nothing queued carried out of the live view

> **Issue:** [#1759](https://github.com/iracedeck/iracedeck/issues/1759) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

What the code does today, measured from `master` on 2026-11-29:

- **The controller sees a pause; nothing it serves does.** `SDKController.update()` reads iRacing every 10 ms (`TELEMETRY_INTERVAL_MS`). A read whose `SessionTick` equals the last delivered one is not delivered. A poll whose native read returns nothing (`IRacingSDK.getTelemetry()` → `waitForData(0)`, null when iRacing wrote no new buffer since the last read) re-delivers `lastValidTelemetry` to every subscriber. So "a paused sim delivers no ticks" holds only if iRacing keeps writing buffers with a frozen `SessionTick` while paused; if it stops writing, the subscribers get the last read again on every poll. Which of the two a pause produces is not measured (see *Sim facts*). Either way no subscriber is told the clock stopped, and the controller is the only part of the stack whose loop runs on a timer of its own. `stepFreshRead` already runs on every fresh read, before the dedupe, for the debounced replay state (#1324) and the context boundaries (#1656).
- **One engine guards itself.** The pit-speeding cue's `simFrozen` (`pit-speeding-engine.ts`, #912) compares `SessionTick` between two 300 ms cue ticks and plays nothing while it stands still. The radar's tick loop (180–250 ms) runs until a `radar.changed → clear` that a stopped translator never publishes. The spotter's still-there loop and its clear-confirmation poll run on their own timers and fire through the scenario engine. The limiter and pit-exit cues are one-shots on `AudioChannel.Cue`. The Background Test's built-in fallback (`background-test.ts`, used when the active voice has no `radio` frame) plays a tick on `AudioChannel.SFX` and a looping bed on `AudioChannel.Ambient` outside the engine, on a timer of its own.
- **The scenario engine is told of two resets, and neither is a pause or a view change.** `Scheduler.stopAll` (cut every bus, clear every queue, drop every focus floor) runs only from the Race Engineer master gate. `clearQueuesForSessionChange` (clear every queue, bump `sessionGeneration` so a line playing from the old session is not stashed if cut) runs only on `session.changed`. A queued fire lives `maxQueueWaitMs` from its due time (default 8000 ms, `Date.now()` clock), and an interrupt's stash is a queue entry carrying its due time (#1681).
- **The translator already has the edge.** Its guard (`translator.ts`, `inReplay && !self.lastTickInReplay`) runs `publishActiveStateTeardown` then wipes its state on the first tick the debounced state reads a replay; it clears `lastTickInReplay` on the first tick back (`translator.ts:3605`). `handleDisconnect` does not reset `lastTickInReplay`. Nothing on the bus says the live view was left, so the engine cannot react to it.
- **Leaving the live view is not a silent place today.** iRacing reports the garage with `IsReplayPlaying`, so the debounced state counts it as a replay (the catalog's `pitLane.landmarkLearned` note). The session-start and race-start briefs fire "even if you're still in the garage", and the standing-start countdown plays in the garage and the in-session replay view (`docs/actions/audio-voice/pit-crew.md`), because `session.changed` and `diffStartCountdown` run before the guard.
- **The race result waits in the queue by design.** `pit-crew.race-end` is `WEIGHT.CHATTER` and `queueable`, so that it waits behind a lap-time line fired on the same tick (`race-end.ts`, module header and contract).
- **Pausing works only alone.** iRacing pauses only when no other human is in the session (#1477's spec), so a pause is an offline test drive, an AI race or a hosted session with nobody else in it.

Niklas, 2026-11-22: a line the pause cuts off is dropped, not replayed after unpausing ("Drop it").

## Decisions

### 1. A pause is the sim's clock standing still for 500 ms while connected

The pause state is one rule, read on every poll of a connected controller, never from the clock alone:

- A poll whose read carries a numeric `SessionTick` different from the last one seen is an **advance**: the state is running, and the advance time is now. "Different", not "greater": a session change may restart the counter.
- A poll whose read carries the same `SessionTick`, or whose read is null, is **no advance**. Once `SIM_PAUSE_THRESHOLD_MS` (500 ms) has passed since the last advance, the state is paused.
- A read with no `SessionTick` field turns the rule off (never paused), as `simFrozen` does and for the same reason: the controller only dedupes when the field exists.
- The first read after a connect counts as an advance, so a sim already paused when iRaceDeck connects reads paused 500 ms later.
- Disconnecting ends a pause. The connection reset sets the state to running.

The decision is taken on a poll that read, never on the time since the last poll. After a stall of iRaceDeck's own main thread (a GC pause, a slow disk write), the first poll reads a `SessionTick` the sim advanced meanwhile, so a stalled plugin never reads as a paused sim. A hung sim does read as paused, which is correct: the screen stopped, and audio over a frozen screen is the same fault.

The rule decides a pause only while the controller's debounced replay state reads live (amended 2026-11-30, from Niklas's test drive on the wave-1 build). Out of the live view (the garage, the in-session replay view, a saved replay) a stall is never a pause, and a pause already decided ends when the view is left. What answered the open question: a pause by hand shows no replay view (`IsReplayPlaying` stays false), so the live-view edge does not come first over a paused game. What forced it: getting out of the car loads the garage view, and the load stalled `SessionTick` for about 0.9 s, which read as a pause and cut the radio check of a fresh connect, which the driver never heard. Cost: a sim hung or paused while out of the car does not silence the garage briefs or the start countdown, the only lines that play there; a paused saved replay no longer reads as paused, which changes nothing, since no Race Engineer line fires there and the sounds the driver starts play anyway (decision 5). Whether a load can stall `SessionTick` past 500 ms while the state still reads live (entering the car, a session restart) is what the remaining captures measure; a grace after a connect, a context boundary or a session change is added only if they show one.

500 ms is a choice between two faults (open question 4): shorter stops audio sooner, and turns more sim hitches into dropped lines; longer leaves more audio over a paused game. Half a second is 30 missed iRacing frames, a freeze the driver sees on screen as well. The constant sits beside `REPLAY_EXIT_GRACE_MS` in `telemetry-features.ts`.

### 2. The controller owns the pause state; the bus carries it as `sim.pauseChanged`

The rule is a pure function in `@iracedeck/iracing-sdk`'s `telemetry-features.ts` (`nextPauseState`), sequenced by a `PauseStateTracker`, as the replay rule is by `ReplayStateTracker`. `SDKController` keeps one, steps it on every poll that reads (in `update()`, before the dedupe and before the null-read re-delivery, and at the connect-time delivery), and resets it in `resetConnection()`. It exposes `getPauseState()` (paused, and since when) and `onPauseChange(listener)`, a listener in the shape of `onContextBoundary` (#1656): registering starts no poll, each call runs inside the controller's error boundary under its own `controller:pause:<n>` id, and the returned function removes it.

The listener has an interface of its own, declared beside `SimContextBoundarySource` in `SDKController.ts` and exported with it:

```typescript
/** Whatever reports the sim's pause state: `SDKController`, the scenario harness's mock, or a stand-in in a test. */
export interface SimPauseSource {
  /** Registers `listener`, told `true` when the sim's clock stops and `false` when it runs again; the returned function removes it. */
  onPauseChange(listener: (paused: boolean, atMs: number) => void): () => void;
}
```

`SDKController` declares `implements SimPauseSource`. The translator reads the controller through #1862's `TranslatorController` (`packages/sim-events-iracing/src/translator-controller.ts`, a `Pick` of `SDKController` and the one place a member the translator calls is added), so `onPauseChange` is added to that `Pick`; `MockSDKController` already `implements TranslatorController`, so a mock that lacks the member fails `pnpm typecheck`. `SimPauseSource` stays as a named type the `Pick` is intersected with. (Amended 2026-11-30 after #1862, which removed the harness cast this paragraph once guarded against.)

The order on a poll is fixed. A resume is told to the listeners before the subscribers hear the advancing tick, so everything that tick publishes comes after the resume. A pause is told on the poll that crosses the threshold, before that poll's re-delivery when there is one. A disconnect while paused tells the listeners "running" before the `connection-lost` boundary and before the subscribers hear `null`.

Pause is not a fifth `SimContextBoundary`. A boundary means sim-side state the plugin sent may be gone, and every boundary listener clears at it (the camera's director-focus record). A pause ends nothing on the sim side, so those listeners would clear wrongly.

`initializeSimEventsIracing` registers one pause listener for the life of the translator and publishes each change as `sim.pauseChanged` (the envelope's telemetry is the translator's latest tick). The event is a new catalog entry, and the catalog is a published contract, reviewed at `xhigh`. It names what a sim reports, not what iRaceDeck does about it. A second sim's translator owes `to: true` whenever the sim's clock has stopped advancing, whatever the cause, a hang included; an explicit pause flag alone does not meet this, since it never reports a hung sim, and the pit-speeding cue (which no longer has `simFrozen`) has `sim.pauseChanged` as its only guard against beeping over a frozen game, so the #912 hole would come back (amended 2026-11-30 after #1759's architect review). The 500 ms rule is iRacing's way of meeting that duty and stays in `iracing-sdk`. A sim with no notion of a pause never publishes it, and every consumer starts out running.

### 3. Leaving the live car view reaches the bus as `sim.liveViewChanged`

The engine does not need to know what a replay is. It needs to know the driver is no longer looking at the car he drives, live. That is the sim-neutral fact, and it is what the event carries: the live car view left the screen (a replay opened mid-session, a saved replay loaded, or the driver out of the car), or came back. iRacing happens to report all three through `IsReplayPlaying`, which is why one debounced state answers for them here; a second sim publishes `to: true` for each of the three however it learns of them, from a replay flag, a garage or spectator state, or anything else.

The name follows the fact: `sim.liveViewChanged`, with `to: true` meaning the live car view has left the screen and `to: false` that it is back. The `replay.*` names are taken by the replay store's frame records, and a replay is only one of the three causes.

iRacing's translator publishes it on its existing guard edges:

- **Leaving** (`to: true`): on the tick the debounced state first reads a replay, **first in that tick**: before the pre-guard events (`session.changed`, the start countdown) and so before `publishActiveStateTeardown`. A line those pre-guard events fire on the same tick then queues after the clear and plays, as decision 7 expects of lines fired outside the live view; published after them, the edge would drop a same-tick countdown mark that `startCountdownFired` has already recorded, or a same-tick brief (amended 2026-11-30, from #1759's CodeRabbit CLI round). Everything that reacts to the teardown (the radar's `radar.changed → clear`, `pitSpeeding.ended`, the traffic ends) then runs with the view already known to be left; the spotter relies on that (decision 7).
- **Returning** (`to: false`): on the first tick back, at the exit wipe (`translator.ts:3605`), before the live `pending` batch is flushed, so a returning tick's own live events come after it.
- **Across a disconnect:** `lastTickInReplay` survives `handleDisconnect`, so a translator that lost the connection while out of the live view publishes `to: false` on the first live tick after reconnecting, and nothing on a reconnect straight back into a replay view.

The edges follow the debounced state, so a seek of the plugin's own is no edge, and one with iRacing's own controls that outlasts the 1 s grace reads as a leave and a return, as #1656 documents for the boundaries. Both edges are published: the event states a fact, and a later consumer of the return should not need a second contract.

`TICK_ORDER` gains two rows, both `source: "translator.ts"`, `via: "direct"`, `events: ["sim.liveViewChanged"]`:

- `"sim.liveViewChanged (live view left)"`, placed at the top of the order, before every pre-guard row and so before the `"publishActiveStateTeardown (replay entry)"` row;
- `"sim.liveViewChanged (live view returned)"`, placed after that row and before the first live diff (`diffLifecycle`), since the return is published at the exit wipe ahead of the live batch.

`tick-order.test.ts` gets real ticks publishing from both sites in its translator-sites test. The pause event is published from the listener, not a tick, and has no row, like `handleDisconnect`.

```typescript
/**
 * The sim's clock stopped or started again (issue #1759), with the sim still
 * connected. `to === true` once the clock has stood still long enough for the
 * sim's translator to call it a pause (iRacing: no `SessionTick` advance for
 * 500 ms); `to === false` on the first advance after it, before anything that
 * advance publishes, and when the sim disconnects while paused. A hung sim
 * reads as paused too, and so may a paused replay. Published on change only,
 * never repeated. A sim without the notion never publishes it; consumers
 * start out running.
 */
"sim.pauseChanged": SimEvent<"sim.pauseChanged", { from: boolean; to: boolean }>;
/**
 * The live view of the driver's own car left the screen or came back
 * (issue #1759). `to === true` when the screen stops showing the car the
 * driver is driving, live: a replay opened mid-session, a saved replay
 * loaded, or the driver out of the car (the garage, the session screen,
 * spectating). A sim publishes `to: true` for each of those, however it
 * learns of it. Published on the first tick that reads it, before that
 * tick's teardown events; `to === false` on the first tick that shows the
 * live car again, before that tick's live events. Published on change only.
 * A connection lost while the live view was off does not count as a return:
 * `to === false` comes on the first live tick after reconnecting, and a
 * reconnect straight back to a view without the live car publishes nothing.
 * A sim without the notion never publishes it; consumers start out
 * with the live view on screen.
 */
"sim.liveViewChanged": SimEvent<"sim.liveViewChanged", { from: boolean; to: boolean }>;
```

Both take the value-change shape of `pitsOpen.changed`. Each gets a template in the scenario harness's `src/event-names.ts`. The two belong to a new sim-state family of the catalog, which the Architecture page lists (*Affected artifacts*).

### 4. What the pause stops, at once

Every audio owner subscribes to `sim.pauseChanged` on the bus it already registers with, and each stops its own sound, never relying on another owner to stop a channel it plays on. Nothing calls `IAudioService.stopAllChannels()` behind the engines' backs: the scenario engine would keep its fire recorded as active with its completion callback gone, which is the wedged bus of #587.

- **The scenario engine** (Race Engineer lines, the spotter's lines, the radio frame, key acks, the radio check, the frame preview): a new `Scheduler.cutForPause()` cancels the active fire on every bus (`Playback.cancelActiveFire`, which stops every channel the fire used, the frame's ambient bed and walkie clips included, and plays no closing tail), then clears every bus's queue and pending hold, logging each drop as `sim paused`. A cut line is not stashed, which is Niklas's "drop it". Focus floors are kept: they describe the sim, which is frozen, not over, and the spotter that holds one is still alongside its car on resume. Where the engine subscribes is decision 8.
- **The radar**: stops its tick loop and `AudioChannel.Radar`, aborts a running test preview as `setRadarEnabled(false)` does, and keeps `visualState`, so the key still shows the car the frozen sim shows. Its pause handler runs whether or not the radar is enabled.
- **The pit-speeding cue**: stops `AudioChannel.Radar` itself on the pause edge (`pit-speeding-engine.ts` plays its tone there), rather than relying on the radar engine, whose `radar.changed` handler returns early while the radar is disabled and whose disable path is not the cue's to depend on. `simFrozen` and `lastSessionTick` are deleted. The loop keeps running and plays nothing while paused, the shape #912 chose ("fall silent rather than stop"), because the diff holds `pitSpeedingActive` and will not publish `started` again.
- **The limiter and pit-exit cues**: each stops `AudioChannel.Cue`. The second stop is a no-op.
- **The spotter**: freezes its two timers, the still-there loop and the clear-confirmation poll, keeping its state, its `pendingClear` (with the elapsed time it had) and its floor.
- **The Background Test**: `background-test.ts` subscribes to `sim.pauseChanged` through a `registerBackgroundTestPauseStop(bus)` that `registerPitCrew` calls beside the engines' registrations. On a pause it stops its own built-in frame: clears `testTimer`, stops `AudioChannel.Ambient`, plays no closing tick, clears `testInFlight` and runs the caller's `onComplete`, so the Background-bus bypass is released as at any other end. A preview playing through the engine (the voice's own frame) is a fire on the Voice bus, which `cutForPause` cuts.

`AudioChannel.Feedback` (the press bleeps and the volume tick, each under 200 ms and never sim-driven) is left alone.

### 5. What is refused while paused

While paused, `Scheduler.attemptFire` refuses every fire and queues none, whether a bus event triggered it, a catalog engine called `fire()` (the spotter), or a `triggerDelay` / `settle` timer came due. Each refusal is logged at debug as `sim paused`. A queueable fire is dropped, not deferred: a deferred fire would play on resume as a line of unknown age (open question 1). Armed delay timers are not cancelled at the pause; one that comes due while paused is refused, one that comes due after the resume plays.

Not refused: the sounds the driver starts (open question 2): the code-owned clip lists (`playClips`: the key acks and the radio check, #1696 and #1698), the frame preview and the built-in Background Test, the radar's and the voice's Test buttons, and the press sounds. Also the Session Info readouts a key press asks for (`telemetryReadout.requested` → the five `pit-crew.readout-*` contracts): they are named fires that go through `attemptFire`, so a new code-owned contract field, `playsWhilePaused?: boolean` (default `false`, not surfaced by `contracts()` or the pack reference), set on those five, makes the refusal skip them; a key that stays silent while paused reads as broken, the reason Niklas gave for answer 2 (amended 2026-11-30 by #1759's lead). The pause edge cuts whichever of them is playing at that moment, like everything else; after it, a press is heard. While paused, a `playsWhilePaused` fire also passes a focus floor: a spotter SAFETY floor kept from a car alongside at the pause would otherwise hold the readout until its 8-second wait runs out, since a frozen spotter never lowers it, and no spotter call can come while paused for the floor to protect. While the sim runs the floor keeps its meaning (amended 2026-11-30 after #1759's `/code-review`).

The paused flag the scheduler reads is the scheduler's (decision 8). Each imperative engine keeps its own `simPaused` flag from the event and plays nothing while it is set. The flags cannot disagree: all are set inside the one synchronous publish. Every owner registers at plugin startup, before a connection can last the 500 ms a pause needs, so none misses an edge; each `_reset*` clears its flag.

### 6. Resume

`sim.pauseChanged → false` lifts the refusal and replays nothing: the queues were emptied at the pause. Then:

- **The radar** restarts its tick loop at once when `visualState` is not clear and its live checks pass (enabled, master on, not on pit road, not Lone Qualify), as a fresh `radar.changed` would.
- **The pit-speeding cue** beeps on its next tick, within 300 ms, when the episode is still live.
- **The spotter** restarts the still-there loop (first reminder one interval after the resume) when its state is not clear, and the clear-confirmation poll with the elapsed time it had.
- **The Race Engineer** plays the next line any event triggers. No line is said about the pause.

The translator's own diffs are not told: whatever the tick after the resume shows, they react to as they would after any gap.

### 7. The live-view rule

On `sim.liveViewChanged → true` the scenario engine runs the context clear (decision 8): every bus's pending hold is cancelled, and every waiting fire and every stash is dropped, logged as `live view left`, **except** a fire whose contract sets `keepOnLiveViewExit`. That is the whole rule: the edge empties the bus of what was about the live car, and the view the driver went to is not held silent afterwards.

- **A finished result survives the edge.** A new code-owned contract field, `keepOnLiveViewExit?: boolean` (default `false`), keeps a fire through a live-view exit: waiting, it stays in the queue; stashed, it stays; playing and cut afterwards, it is stashed as before. It is for a line reporting something already decided that leaving the car does not make false. It is not tied to `queueable`: a fire that is not queueable still waits when it is the heavier line behind a playing one, so the field means "kept through a live-view exit whenever it is waiting or stashed" (amended 2026-11-30: `pit-crew.lap-time-best` is not queueable yet waits behind a same-tick CHATTER line, and requiring `queueable` would have lost it). It is no exemption from anything else: it is still bounded by `maxQueueWaitMs` from its due time, still asked its `speakGate` at replay, and still dropped by a session change and a pause, both of which clear everything. Like `dropWhenCut`, it is not surfaced by `contracts()` or the pack reference. It is set on `pit-crew.race-end` (the race result, which is CHATTER and queueable so it can wait behind a same-tick lap-time line: leaving the car while the lap time plays must not lose the result), and on the two lap-time lines, `pit-crew.lap-time-best` and `pit-crew.lap-time-last`, whose lap is complete when they wait. The sweep also set it on `pit-crew.fastest-lap-race`, `pit-crew.tire-wear-report` and `pit-crew.flag-dq-scoring-invalid`, which report results already decided and have no gate that refuses outside the car. A line whose own gate refuses outside the car (the position calls, #1722) gains nothing from it and does not set it. The issue lead checks the catalog for any other contract that reports a finished result and that a waiting turn at the radio could carry past the driver leaving the car, and sets it there too, naming each in the PR.
- **A line already playing finishes**, its radio frame with it (open question 3). If something cuts it after the edge (a key ack), it is dropped, not stashed, unless its contract keeps it (decision 8).
- **Armed `triggerDelay` / `settle` timers are not cancelled.** The session-start and race-start briefs are armed by a `session.changed` that may land on the same tick that puts the driver in the garage, and they are meant to play there.
- **No hold while the live view is off.** A refusal for as long as the driver is out of the live view would silence the briefs and the start countdown in the garage and the in-session replay view, which play there today. Lines fired from outside the live view come from the pre-guard events only, and are fresh.
- **The spotter** clears its state on the edge, without a "Clear." call: loop, poll and floor go, as at a pit-road `forceClear`. Since the edge comes before the teardown's `radar.changed → clear`, that event then finds the spotter already clear and says nothing. Today the teardown's clear can start a "Clear." in the garage.
- **The radar and the cues** need nothing new: the teardown already ends them.

`sim.liveViewChanged → false` does nothing in the engine.

### 8. One owner for the context edges

`session.changed`, `sim.liveViewChanged` and `sim.pauseChanged` are one concern for the engine: an edge after which what was waiting is no longer about the sim on screen. They are handled in one place, not as three facade subscriptions, since the facade holds no state beyond its modules (`audio-scenarios/CLAUDE.md`).

- **The subscriptions** move into a small module, `context-edges.ts`, which subscribes all three on the engine's bus and calls the scheduler. The facade builds it in its constructor where it subscribes `session.changed` today, ahead of the two modules that subscribe, so all three run before any catalog engine or contract on the same event. Its one disposer, `unsubscribeContextEdges`, replaces the facade's `unsubscribeSessionChanged`, so `interpreter-facade.test.ts` keeps its field count; `dispose` calls it where it called the session one.
- **The state** is the scheduler's, which owns the schedule half of every bus: `sessionGeneration` becomes `contextGeneration`, and the scheduler gains the `paused` flag `attemptFire` reads.
- **The clears**: `clearQueuesForSessionChange` becomes `clearForContextChange(reason)`, called for a session change (`session changed`, clears everything) and a live-view exit (`live view left`, sparing `keepOnLiveViewExit` fires), and `cutForPause()` is that clear for `sim paused` (clears everything) plus the cut and the flag. `QueueDropReason`'s `cleared` carries its reason, so every drop's log line names its cause.
- **The stash rule**: a fire records the context generation it started in, and an interrupt that cuts it after a later bump drops it with that bump's reason instead of stashing it. The one exception is a `keepOnLiveViewExit` fire past a live-view bump only, which is stashed as before; the scheduler records each bump's reason with its generation so it can tell.
- **`stopAll`**, the master gate's reset, keeps its own meaning: it also drops the focus floors and is not a context edge.

`describeState` and the Telemetry Snapshot (#1387) report the scheduler's paused flag and context generation, the controller's pause state beside its replay state, and each imperative engine's `simPaused`.

## Rejected

- **Detecting the pause in the translator.** It runs only when the controller delivers. A stopped clock stops its input, or feeds it the same read over and over, depending on the unmeasured buffer behaviour, and it has no timer to measure anything with.
- **Each engine keeping a private check.** That is `simFrozen` copied five times with five thresholds, and the gap this issue is about.
- **A `SimRuntime` read as the only signal.** A read cannot stop audio already playing; something must push the edge. With the bus events every owner holds the state already, so no read is added. A read at drain time was also the cheaper live-view option, and it fails for the reason in the next entry.
- **Holding the Race Engineer silent while the live view is off.** It would take away the briefs and the countdown that play in the garage today.
- **Naming the edge after a replay (`sim.replayChanged`).** The garage counts only because iRacing reports it through `IsReplayPlaying`; a sim that reports the garage some other way would have to publish a "replay" for it, or leave the engine holding stale lines.
- **Clearing every waiting fire at the live-view edge, results included.** It drops the race result whenever the driver leaves the car while the last lap's time is still being said.
- **Pause as a `SimContextBoundary`.** Every boundary listener clears sim-side state at a boundary; a pause ends none.
- **`stopAllChannels()` on pause.** Stops channels behind the engines' backs and wedges the scenario engine's bus (#587).
- **Pausing the clip and resuming it after unpausing.** Niklas: drop it. The mixer has no per-channel pause either, so it would be native work in `audio-native`.
- **Keeping waiting lines over the pause.** Their max wait runs on wall-clock time, so after any pause over 8 s they expire anyway; after a short one they would replay lines of unknown age (open question 1).

## Decided by Niklas

Niklas answered each of these on 2026-11-30 and took every recommendation. The trade-offs stay as the record of what was weighed.

1. **Lines waiting when the pause comes: queued, stashed, or a delayed trigger coming due during the pause.** *Recommended: dropped, like the cut line.* Trade-off: a lap time or readback queued behind the cut line is lost too. Keeping them would only matter after a pause shorter than their 8 s max wait, and then they would play as lines of unknown age the moment the sim resumes.
2. **Sounds the driver starts while paused: key acknowledgments, the radio check, the Test buttons, press bleeps, the volume tick.** *Recommended: they play.* Trade-off: "nothing starts while paused" is then true of the sim's sounds only. The pause is where a driver sets up a pit stop from the deck, and a key that stays silent there reads as broken. The pause edge still cuts whatever is playing at that instant.
3. **Leaving the live view (opening a replay, getting out of the car) while lines are playing or waiting.** *Recommended: a line already playing finishes; waiting and stashed lines are dropped, except a finished result: the race result and the lap-time lines wait their turn as usual.* Trade-off: up to a few seconds of the engineer over the replay or the garage, and with the result kept, a race-end line can follow the driver into the garage within its 8 s wait. The common edge is the driver leaving the car, and what is playing or waiting then is usually about the run just ended. Cutting it would make getting out of the car sound like a pause, and dropping the result would lose it whenever the driver climbs out during the last lap's time.
4. **How long the clock must stand still before it is a pause.** *Recommended: 500 ms.* Trade-off: a shorter threshold stops audio sooner but turns more sim hitches into dropped lines (a cut line is never replayed). A longer one leaves more audio over a paused game. The capture in *Sim facts* measures how long a healthy sim's hitches run, and can move the number.
5. **The live warnings on resume.** *Recommended: the radar and the pit-speeding beeper start again at once if their condition still holds, the spotter's reminder after one interval, and no line says the sim was paused.* Trade-off: waiting for a fresh change instead would leave a car alongside, or speeding on pit road, unwarned after unpausing.

## Sim facts this rests on that no capture confirms

- **`SessionTick` stops advancing while iRacing is paused.** #912's `simFrozen` and the issue assume it; no capture shows it.
- **Whether iRacing keeps writing telemetry buffers while paused.** If it does, with a frozen `SessionTick`, a pause delivers nothing to subscribers (the dedupe). If it does not, the controller re-delivers the last read on every poll. The rule works either way. If buffers do keep coming, a pause (buffers, frozen tick) could later be told from a hitch (no buffers), allowing a shorter threshold for the first.
- **Whether pausing shows a replay view (`IsReplayPlaying` true).** If it does, a pause is a live-view exit first: queues clear at once, the playing line runs on, and the pause cut follows at 500 ms. Nothing breaks.
- **How long a healthy sim's `SessionTick` stalls.** For example, cars joining and their textures loading. This sets the false-positive rate of open question 4. *Settled 2026-11-30:* Niklas's ruling is that the game does not freeze for half a second while racing, and the probe agrees: in the car the longest gap between `SessionTick` advances was 61 ms (p99 32 ms) across car exits, entries and a session restart. The online-race capture below is no longer run.
- **What `SessionTick` does in a paused in-session replay and a paused saved replay.** #700's note says it does not advance on a paused or scrubbed replay, and `car-progress.ts` records that a paused saved replay repeats `SessionTime` while an in-session replay paused at its live edge keeps the live clock. Either way the result is harmless (decision 1).
- **What a load reports.** A track load, or a session transition, may be connected with a frozen `SessionTick`. It reads as a pause, and the resume comes before the first tick's events.
- **Whether a transition into the garage arrives on the same tick as `session.changed`.** This decides only which clear a brief that queued at that moment falls to.

Two captures settle all of it:

- **A throwaway hands-free probe** (a vitest file run with `IRACEDECK_REAL_NATIVE=1`) polls the native addon every 10 ms and logs, per poll: whether `waitForData(0)` returned a buffer, the header's newest `varBuf` `tickCount` (`getHeader()`), `SessionTick`, `SessionTime`, `IsReplayPlaying`, `ReplayPlaySpeed`, `ReplayFrameNum`, `IsOnTrack` and `IsInGarage`. Run it through an offline test drive: driving, then paused on track for 10 s and unpaused; paused in the garage; the in-session replay opened, played and paused; a saved replay loaded, played and paused; a session restart. This settles the first three facts and the last three.
- **`pnpm telemetry-watch --mode=all --vars=SessionTick,SessionTime,IsReplayPlaying,IsOnTrack`** through a full online race with cars joining. The largest gaps between consecutive records' `ts` give the stall distribution (the fourth fact). A threshold above its 99.9th percentile is one no healthy race trips. (Not run: superseded by Niklas's ruling, 2026-11-30, above.)

## Affected artifacts

- `@iracedeck/iracing-sdk`:
  - `telemetry-features.ts` (`SIM_PAUSE_THRESHOLD_MS`, `nextPauseState`) and `pause-state-tracker.ts` (new), both exported;
  - `SDKController.ts` (`SimPauseSource` beside `SimContextBoundarySource`, `implements` it, the step on every reading poll, the reset, `getPauseState`, `onPauseChange` and the order of decision 2), its snapshot section;
  - its `CLAUDE.md`.
- `@iracedeck/event-bus`: the two events and their doc comments, and `event-catalog.test.ts`. A published contract, so the review is `xhigh`.
- `@iracedeck/sim-events-iracing`:
  - `translator.ts` (the pause listener reached through `TranslatorController`, both live-view edges and their order);
  - the two `TICK_ORDER` rows and the translator-sites test in `tick-order.test.ts`;
  - its `CLAUDE.md`.
- `@iracedeck/audio-scenarios`:
  - `context-edges.ts` (new) and `interpreter.ts` (builds it, `unsubscribeContextEdges` in place of `unsubscribeSessionChanged`; `interpreter-facade.test.ts` keeps its count);
  - `scheduler.ts` (`contextGeneration` with each bump's reason, `clearForContextChange`, `cutForPause`, the `paused` flag and the refusal);
  - `dsl.ts` and `validation.ts` (`keepOnLiveViewExit` and `playsWhilePaused`), `pending-queue.ts` (the cleared reason);
  - `race-end.ts` and `lap-time.ts` (the field), and any further contract the issue lead finds;
  - the radar, spotter, pit-speeding, limiter-cue and pit-exit-cue engines, `background-test.ts` (`registerBackgroundTestPauseStop`), `index.ts` (registering it) and their debug states;
  - its `CLAUDE.md` (the context edges, the new field, the engines' pause handling).
- `@iracedeck/audio-service`: no change. Per-channel stops and the engine's cut are enough.
- `@iracedeck/race-engineer-wiring`: no new dependency, since every owner reads the bus it is registered with. `wire-race-engineer.test.ts` gains a check that a `sim.pauseChanged` on the wired bus reaches the engine.
- `@iracedeck/scenario-harness`:
  - `src/event-names.ts` templates for both events;
  - `MockSDKController` (already `implements TranslatorController`) gains `onPauseChange` over the real `PauseStateTracker`, stepped on each mock tick;
  - a **Pause sim** / **Resume sim** control that freezes the mock's `SessionTick` while it keeps ticking, so the real rule decides;
  - a live-view shortcut that queues a line behind a playing one and then sets `IsReplayPlaying`, and one that queues the race result behind a lap time before it;
  - heard tests for both.
- Website:
  - a `Bug Fixes` changelog fragment;
  - a short paragraph on the Pit Crew page (`docs/actions/audio-voice/pit-crew.md`): pausing iRacing silences the Race Engineer, radar and cues, and getting out of the car or opening a replay drops what was waiting, the race result aside;
  - the Architecture page (`docs/development/architecture.md`): add the sim-state family (`sim.pauseChanged`, `sim.liveViewChanged`) to the catalog family list in *Inbound* / *What the event bus provides*.
- Rules: `race-engineer-callouts.md`: `keepOnLiveViewExit` and `playsWhilePaused` in step 4a's field list, and a new imperative engine subscribes to `sim.pauseChanged` and stops its own channel.

## Out of scope

- Pausing a clip and resuming it mid-word.
- The translator's wall-clock timers (the pit-speeding under-limit window, the limiter delays, the contracts' `triggerDelay`), which keep running through a pause. Only the refusal in decision 5 touches them.
- Changes made in iRacing's menus while paused, such as a pit-service toggle. The dedupe holds them until the first tick after the resume, so their confirmations speak then, as today.
- A paused look on any deck key, or a pause read for actions.
- A hold while the live view is off, and cancelling armed delay timers at the edge (decision 7).
- `AudioChannel.Feedback`.
- A setting to turn any of this off.
- Narrowing the translator's controller parameter: done in #1862 (`TranslatorController`), which lands before this issue.

## Testing

**Unit, `iracing-sdk`:**

- The rule:
  - an advance keeps it running;
  - no advance for 499 ms keeps it running, and 500 ms makes it paused;
  - null reads count as no advance;
  - a `SessionTick` that goes backwards is an advance;
  - an absent field never pauses;
  - the first read after a connect is an advance;
  - a poll arriving 2 s late whose read advanced does not pause, which is the main-thread stall.
- The controller:
  - each edge is told once;
  - a resume is told before the subscribers hear the advancing tick;
  - a pause is told before a null read's re-delivery;
  - a disconnect while paused tells "running" before `connection-lost` and before the subscribers' `null`;
  - a listener's throw is reported under its own id and stops nothing.
- A type-level check that `TranslatorController` includes `onPauseChange` and that `SDKController` satisfies `SimPauseSource`; the mock is held to it by `implements TranslatorController`.

**Unit, translator:**

- `sim.pauseChanged` follows the listener.
- A `SessionTick` stall of 500 ms or more while the debounced state reads a replay (the garage after leaving the car, a replay view) decides no pause and cuts nothing; the same stall in the live view does. Replayed from the 2026-11-30 drive: replay-entered, a 900 ms stall, no `sim paused` and the radio check plays on.
- Leaving the live view (a replay opened, the driver out of the car): `sim.liveViewChanged → true` comes before that tick's pre-guard events (a same-tick `session.changed` brief and start countdown mark still play) and before the teardown's `radar.changed`, `pitSpeeding.ended` and traffic ends.
- `→ false` comes on the first live tick, before that tick's live events.
- A disconnect while out of the live view publishes nothing; the first live tick after the reconnect publishes `→ false`, and a reconnect into a replay view publishes nothing.
- A seek held by the plugin publishes neither.
- The `TICK_ORDER` table matches the spies, both new rows included.

**Unit, scenario engine:**

- A pause:
  - cuts the active fire on every bus, stopping its frame channels and playing no closing tail;
  - clears queues and stashes, `keepOnLiveViewExit` fires included, each logged `sim paused`;
  - keeps a focus floor.
- While paused:
  - a bus-triggered fire, a `fire()` and a `triggerDelay` coming due are refused and queued nowhere;
  - `playClips` and the frame preview play.
- After a resume, nothing replays, and the next fire plays.
- Leaving the live view:
  - clears a line queued 2 s earlier, inside its 8 s max wait (the #1702 case), and a stash, each logged `live view left`;
  - lets the playing line finish, and drops it unstashed if an ack then cuts it;
  - leaves an armed `triggerDelay` to fire;
  - with a lap-time line playing and the race result waiting behind it, the result survives the edge and plays when the lap time finishes;
  - a kept fire past its `maxQueueWaitMs` is still dropped as expired, and a session change drops it.
- A `keepOnLiveViewExit` fire that is not queueable, waiting as the heavier line behind a playing one, survives a live-view exit; a `playsWhilePaused` readout fires while paused, and the pause edge still cuts one that is playing.
- A fire started before any context bump is dropped, with that bump's reason, when cut after it; a `keepOnLiveViewExit` fire cut after a live-view bump is stashed.
- `interpreter-facade.test.ts` passes unchanged in its field count, and a `dispose` unsubscribes all three edges (a later `session.changed`, `sim.liveViewChanged` and `sim.pauseChanged` reach nothing).

**Unit, catalog engines:**

- **Radar:** a pause stops the loop and the channel and keeps `visualState`, with the radar enabled and disabled. A resume restarts the loop for a non-clear state, and does not on pit road or with the master off. A test preview is aborted by the pause.
- **Pit speeding:** the pause stops `AudioChannel.Radar` with the radar engine not registered at all. Silent while paused. It beeps within one interval of the resume while the episode is live, and stops on `ended` as before. `simFrozen`'s tests are replaced.
- **Spotter:** a pause freezes the loop and the clear poll. A resume restarts them with the elapsed time kept. Leaving the live view clears it with no "Clear." fire, and the teardown's `radar.changed → clear` after it says nothing.
- **Cues:** a pause stops `AudioChannel.Cue`, and a trigger while paused plays nothing.
- **Background Test:** a pause during the built-in fallback stops `AudioChannel.Ambient`, clears the timer, plays no closing tick, clears the in-flight flag and calls `onComplete` once.

**Harness:** the Pause sim control silences a playing line, the radar and the speeding beeper within the threshold, and Resume brings the radar back. The live-view shortcut's queued line never plays, and the race-result shortcut's result does.

**Manual (Niklas, Stream Deck, an offline test drive and an AI race):**

- Pause during a Race Engineer line. It stops within about half a second with no closing radio click, and nothing of it plays after unpausing.
- Pause with a car alongside. The radar and the spotter stop; unpaused, the radar beeps again at once if the car is still there.
- Pause while speeding on pit road. The beeper stops; unpaused, it resumes while still speeding.
- Press the Background Test with a voice that has no radio frame, then pause: the bed stops.
- While paused, press a Pit Crew toggle key: its acknowledgment plays. Press the radar Test: it plays.
- Trigger two lines back to back (a lap time with a position change), then open the replay while the first is playing. The first finishes and the second never plays.
- Take the chequered flag in an AI race and get out of the car while the lap time is still being said: the race result plays after it.
- Leave the car during a lap-time readout in practice. The readout finishes and nothing but a kept result follows in the garage.
- In a session change while sitting in the garage, the session brief still plays.
- Mirabox, a lighter check: one pause and one exit to the garage.

Before the PR, the hands-free probe is run (see *Sim facts*); its results go in the PR body. The telemetry-watch race capture was dropped on Niklas's ruling that the game does not freeze for half a second while racing (2026-11-30); the 500 ms constant stays.
