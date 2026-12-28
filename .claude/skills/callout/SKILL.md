---
name: callout
description: Use before adding, changing or removing a Race Engineer callout, a spotter or radio line, a warning cue, or an entry in a voice's script. Holds the checklist from sim event to spoken line, with one file per step and the index of past callouts.
---

# Race Engineer callouts

How to add or change a Race Engineer voice callout. It threads through seven packages. Work down the table and **read each step's file when you reach the step**, not before.

| Step | File beside this one |
| --- | --- |
| 1. Define the bus event; 2. Translator diff and state | `event-and-detection.md` |
| 3. Voice lines; 4b. The script entry in the voice config | `script-and-clips.md` |
| 4a. The contract in code | `contract.md` |
| 5. Declare the opt-in in the registry; 6. Family wiring | `settings.md` |
| 7. Test fixtures; 8. Scenario-harness shortcut; 9. Verify, and audition a voice change in the sim | `harness-and-verification.md` |

`examples.md` is the index of past callouts and the pattern each established. Look there when a callout needs a variation the steps don't cover (continuous-distance triggers, multi-class projection, replay gating, payload-extension cadence anchors, cause classification, a self-managed running order), then open the entry files its lines name. A new callout, or a change that establishes a new pattern, adds its entry file and its index line in the same change.

**Before you generate a clip**, Niklas approves its text, and he hears it on a review page before it is committed (`issue-workflow.md`).

## How a line reaches the driver

```text
iRacing telemetry (TrackWetness, PitSvStatus, …)
        │
        ▼ diff module — `packages/sim-events-iracing/src/diff/<name>.ts`
@iracedeck/event-bus  ───────────────────────────────────►  publishes a SimEvent
        │                                                   on `IEventBus`
        ▼ contract `where:` predicate — at event arrival
@iracedeck/audio-scenarios  ─────────────────►  the CONTRACT decides whether and when
        │                                       (wrapped with master-gate + opt-in);
        │                                       the active voice's SCRIPT says what
        ▼ script entry → `pool:<group>/<base>` → `voice/<voice>/<group>/<base>-NN.mp3`
@iracedeck/audio-assets  ───────────────────►  `voice/<voice>/callouts.json` + clips
        │                                       (grammar: @iracedeck/callout-script)
        ▼ contract `speakGate.admit` (#1138) — the code's second look, after the
        │   body expanded and before the line takes the bus
        ▼ playback via `@iracedeck/audio-service`
Driver hears the line.
```

Seven layers, one direction. The **opt-in** wraps the contract's `where:` so a
toggle in the settings window's Callouts card silences future fires without cutting an
in-flight clip; the **master gate** (`pitCrewRaceEngineerEnabled`) wraps every
voice callout as the outermost short-circuit. A contract may take one more
look at the world after its body has expanded and before the line takes the
bus — its `speakGate` (#1138), the last thing between a fire and the speaker,
and the only one of these gates that can run seconds after the event arrived.

**Since #1064 a callout is two artifacts that pair by id.** The **contract** (`ScenarioContract`, in code) decides *whether and when* the engineer speaks and how the fire is scheduled — `when` / `where`, the optional `speakGate` (#1138), `weight`, `family`, `interrupt`, `queueable`, `cooldown`, `channel`, `bus`, `base`, the default `frame` — and registers every var, condition and case a script may name. The **script** (a `scenarios` entry in the voice's `callouts.json`) decides *what* he says: the `sequence`, plus `comment`, `test`, an optional `skip` and an optional `frame` override. A pack references the vocabulary by name and can never define one, change when a callout fires, or change what it may interrupt — scheduling, pacing and triggers are withheld deliberately, because a pack that got them wrong would present as a plugin bug. **#1138 closed the one leak in that:** the re-checks that keep a queued nag from arriving stale had been migrated into the script as `if` steps, which held the pacing promise only for a pack that kept them; they are contract `speakGate`s now, asked by the engine for every voice whatever its script says. **Absent means skipped:** a voice whose script has no entry for a contract is silent for it, at debug level, never an error. **Every family is scripted.** The flags went first (#1064) and #1065 moved the other 125 callouts across, one conditional step at a time; nothing in the catalog registers a `Scenario` (a contract with an inline `sequence`) any more — that type is an engine primitive the interpreter's tests use. A new callout, in an existing family or a new one, is a contract in code plus a script entry in the voice config, always both.

## Which steps apply

When adding to an existing family (e.g. another flag colour) whose moment an existing event already carries, you skip steps 1–2 and the bus-side wiring; when introducing a brand-new family you do all of it. Step 4 has two halves since #1064 — 4a is the contract in code, 4b is the script entry in the voice config — and every callout does both: the contract decides whether and when, the script entry decides what is said, and neither exists without the other (a contract with no entry is silent; an entry with no contract is a warn and a skip).

**An SFX cue is not a scenario: it skips steps 3 and 4 entirely, and the scenario half of step 6** (issue #912, the first one). A cue that must react instantly plays direct from an imperative engine — `getAudio().playOnChannel(...)`, the `radar-engine.ts` model — instead of firing through the interpreter, so it has no voice lines, no pool, no scenario, no `SCENARIO_ID_TO_*` map, no `wrapCalloutScenario` loop and no row in `callout-settings-coverage.test.ts`. Step 6 therefore splits: its **wiring** half is still required — the `<Family>CalloutId` type and the family's `enabledIn(...)` gate, handed to the engine's options in `registerPitCrew` (`registerPitSpeedingEngine`'s `getCueEnabled` is the precedent) — while its scenario-registration half does not apply. It still needs everything else too: the bus event (1), the diff and state (2), the registry entry (5), the fixtures (7) and the harness entries (8). The opt-in is read live inside the engine — on each tick of a repeating cue, at each event of a one-shot (#1161) — rather than by a scenario wrapper. Note what direct playback costs and buys: no weight, family or focus contest — so nothing to tune against other callouts, but equally no interpreter to keep it from overlapping one.

**A new imperative engine stops itself on a paused sim** (#1759). It subscribes to `sim.pauseChanged` on the bus it registers with, and on `to: true` stops its own channel and timers and keeps a `simPaused` flag (in its state reader, cleared by its `_reset*`) that makes it play nothing until `to: false`. On the resume it restarts only what is still true (the radar loop for a non-clear state, the speeding beeper while the episode is live), a sound it starts at once deferred to a microtask, since two edges are told as a resume before their teardown in the same synchronous run: a disconnect while paused, and leaving the live view while paused (the controller tells "running", then hands the translator that frozen-tick read past its dedupe, which publishes `sim.liveViewChanged` and the teardown), and it says nothing about the pause. It never relies on another owner stopping a channel it plays on, and never calls `stopAllChannels()`, which wedges the interpreter's bus (#587). An engine that fires through the interpreter (the spotter) freezes its own timers the same way; the interpreter cuts and refuses its lines. The pause is the controller's (`iracing-sdk`'s `PauseStateTracker`), so an engine never keeps a private `SessionTick` check. `pause-stop.single-policy.test.ts` fails on a module under `audio-scenarios/src/` that names an `IAudioService` play method without subscribing to `sim.pauseChanged`, unless its allow-list names it with the reason.
