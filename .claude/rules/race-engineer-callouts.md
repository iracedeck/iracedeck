---
paths:
  - "packages/event-bus/**"
  - "packages/sim-events-iracing/**"
  - "packages/audio-scenarios/**"
  - "packages/audio-assets/**"
  - "packages/callout-script/**"
  - "packages/callout-settings/**"
  - "packages/scenario-harness/**"
  - "packages/settings/src/global-settings.ts"
  - "packages/iracing-actions/src/actions/pit-crew/**"
  - "packages/race-engineer-wiring/src/**"
---
# Race Engineer Callouts

**Adding, changing or removing a callout? Load the `callout` skill first.** It has the checklist, one file per step, and the index of past callouts. This rule is only what holds for any edit in these packages.

- **A callout is two artifacts that pair by id** (#1064). The **contract** (`ScenarioContract`, in code) decides whether and when the engineer speaks and how the fire is scheduled. The **script** (a `scenarios` entry in the voice's `callouts.json`, authored in `configs/<voice-id>.voice.json`) decides what he says. A pack can never change when a callout fires or what it may interrupt.
- **`where:` may stash what a resolver will read; it never claims** (#1137). A cooldown stamp, latch or spoken-marker is committed in `speakGate.admit`, and there the claim comes last. A registered condition stays pure.
- **A required step that resolves to nothing aborts the whole callout** (#835), never a fragment of it.
- **Every first-party voice makes every callout the default voice makes.** ElevenLabs is a paid API: never run an unfiltered `generate`.
- **The catalog reads the running sim only through `SimRuntime` and `PitCrewDeps`**, never a `sim-events-iracing` getter (#1378).
- **Never read `telemetry.IsReplayPlaying` for an "in a replay" decision** (#1324): `getReplayState().inReplay` is the one debounced answer. An event published before the translator's replay guard (`session.changed`, the start countdown) gates on `isReplayOnlySession(sessionInfo)` instead, never on that state: it must reach a driver who is out of the car (#568, #829). `driver.firstOnTrack` is the exception: it means the driver is in the car, so it reads `inReplay`.
- **A new imperative engine stops itself on a paused sim** (#1759) and never calls `stopAllChannels()`.
- **A `calloutEnabled*` key is never renamed, dropped or re-defaulted without a migration**, and is declared only in `packages/callout-settings/src/families/`.
- After a script or clip change to a packed voice the pack record is stale and `pnpm test` says so: `pack:voice`, on Linux only.

## Naming conventions

- **Per-callout opt-in setting key:** `callout<Polarity><Family><Subject>` (`.claude/rules/global-settings.md` is the canonical reference). Polarity is always `Enabled`; a callout ships on, so its registry entry carries no `default` — only an entry that ships the callout off writes `default: false`. Examples: `calloutEnabledFlagYellowLocal`, `calloutEnabledTrackWetness`.
- **Scenario id:** `pit-crew.<family>-<subject>` — `pit-crew.flag-yellow-local`, `pit-crew.pit-status-too-far-left`, `pit-crew.track-conditions-worsening-mostly-dry`.
- **Family identifier (for preemption):** matches the directory naming: `flag`, `damage`, `pit-status`, `track-conditions`. All contracts in a family share the same `family:` value, so a newer fire supersedes an in-flight one cleanly.
