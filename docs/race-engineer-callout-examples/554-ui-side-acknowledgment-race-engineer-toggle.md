# UI-side acknowledgment (Race Engineer toggle)

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #554. Not a sim-event-driven callout — the scenario engine isn't involved. The Pit Crew action's `toggleRaceEngineer()` plays "going silent" / "resuming" directly via Pit Crew's `playVoiceSequence(...)` (now `audio-toggles.ts`' `playVoiceLineDirect`, #1743) on `AudioChannel.Voice`, gated by a per-callout opt-in (`calloutEnabledToggleRaceEngineer`). Reuses the same `in-flight` bypass shape as the PI Voice Test (`raceEngineerToggleInFlight` ↔ `raceEngineerTestInFlight`) so `applyRaceEngineerAudio` leaves Voice audible after the master gate flips off, until the ack clip finishes. Reach for this pattern when a Stream Deck button itself needs to speak a confirmation; reach for the scenario-engine pattern when telemetry should drive the speech. Since #1698 the ack plays through the engine's `playClips` with `whenBusy: "interrupt"` rather than that direct play while the engine is up (see that entry).

*Later:* #1698 refined this — see `1698-a-key-press-acknowledgment-cuts-in.md`.
