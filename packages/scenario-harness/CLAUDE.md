# @iracedeck/scenario-harness

Local QA tool for auditioning Race Engineer / Pit Crew audio without launching iRacing. Boots the REAL event-bus / sim-events-iracing translator / audio-service / audio-scenarios stack against a mock SDK controller (`src/mock-sdk-controller.ts`) and a mock platform adapter, and serves a web UI for live telemetry/session mutation, presets, one-click scenario shortcuts, raw bus-event injection, and audio activity monitoring.

For the end-to-end "how to add a callout" walkthrough (which includes this package's harness steps), see the `callout` skill — the notes below cover harness-only mechanics.

## Running

```bash
pnpm --filter @iracedeck/scenario-harness dev   # tsx watch src/main.ts
```

UI at `http://127.0.0.1:5750/` (`DEFAULT_HOST`/`DEFAULT_PORT` in `src/server.ts`). No iRacing, no deck hardware.

## Audio pipeline

Boot processes the audio-assets clips through the pipeline the voice packs ship with (`packages/audio-assets/CLAUDE.md`), so the harness auditions the exact clips users get. The processed cache is shared (`packages/audio-assets/.cache/<pipeline-hash>/`); a clip's loudness warning is logged only when the run re-encodes it. The UI's audio refresh overwrites in place (`wipe: false`), because Windows/miniaudio holds a lock on every loaded clip; `/api/audio/wipe-cache` empties the ffmpeg cache and reprocesses everything, a last resort.

## Callout scripts and voice packs (#1064)

A voice's callouts are data it ships (`voice/<voice-id>/callouts.json`), so the harness has to hand the engine a script or every callout is silent. `src/voice-scripts.ts` reads them and `src/main.ts` wires them **after** `wireRaceEngineer`: earlier, every entry compiles to "no contract".

- **Every published voice's script comes from the audio-assets source tree** (`loadBundledVoiceScripts`, over `PUBLISHED_VOICE_IDS`). It throws, naming the file, on a missing or broken artifact, and that ends the boot, deliberately: this is a dev tool, and such a build would ship a silent engineer. After editing `configs/<voice>.voice.json`, regenerate the artifact (the post-edit hook, or `pnpm generate:callout-scripts` by hand), since the harness reads the artifact and not the config; then press **Reload audio**, which re-copies the clips and re-reads the scripts without a restart.
- **Installed voice packs load when `IRACEDECK_VOICE_PACKS_PATH` names a packs directory** (`loadInstalledVoiceScripts`), through the plugins' own `createVoicePackService`. Their voices arrive under composite ids (`<pack id>::<voice id>`, #1144) beside the published voices' bare ids, so a downloaded `default` is listed as `default::default` and played from its own root. The Voice and Driver Name dropdowns are re-issued from the merged manifest.
- **How a broken script shows after a Reload depends on that path.** Without it the Reload request fails, naming the file. With it nothing throws: a published voice keeps the last script it read cleanly, so an OLDER script stays live, and an installed pack's voice is left out. Read the harness log.

The radio frame's two opt-outs, `raceEngineerRadioBeeps` and `raceEngineerPitAmbience`, are seeded on and read live at frame expansion; the UI's settings grid has a checkbox for each.

## Mock SDK controller

`MockSDKController` implements `@iracedeck/sim-events-iracing`'s `TranslatorController`, the `Pick` of `SDKController` the translator calls, without a cast (#1862): a member the translator starts to call that the mock lacks fails `pnpm typecheck`. Its replay state, pause state and error boundary are the real rules, imported, and its header comments have the detail. What a tester or a new shortcut has to know:

- **Leaving a replay takes time.** `IsReplayPlaying: false` is still a replay for `REPLAY_EXIT_GRACE_MS` (1 s, #1324), so every sequence that closes a replay-mode bracket holds `REPLAY_EXIT_SETTLE_MS` before the step it expects live behaviour from.
- **A subscriber that throws is reported and stays subscribed** (#1558), as in the plugin.
- **`SessionTick` is the sim's clock and belongs to the mock** (#1759): with `sessionClock` (`main.ts` and the heard rig) every connected tick advances it, overwriting whatever a write left. The header's **Pause sim** holds it while the mock keeps ticking, so the 500 ms pause rule decides as in iRacing; while it is held the subscribers hear nothing, and a patch made then, `tick: true` included, arrives on the first tick after **Resume sim**. A mock built without `sessionClock` writes no `SessionTick` and never pauses.
- The default tick is 14 ms, the real poll rate. Default telemetry is in the garage, engine off, no flags, off track, so boot fires nothing.

## Seeded settings

`src/bootstrap-settings.ts` seeds the global-settings store so scenarios fire on a fresh boot with no UI interaction: the voices and driver names from the manifest, Race Engineer and Radar on at volume 100, and the opt-ins that ship off for users but have shortcuts here (the two pit-lane beeps, the rejoin traffic warnings). It runs BEFORE `initGlobalSettings`. A grid key that ships on has to be seeded too, because the grid ticks a checkbox only for a stored `true`; `bootstrap-settings.test.ts` holds that. The harness runs with every development flag on (`HARNESS_DEVELOPMENT_FLAGS` in `src/development-flags.ts`), given to the translator, the wiring and the heard rig alike.

**The Race Engineer is wired by the plugins' own code (#1349).** `src/main.ts` calls `wireHarnessRaceEngineer` (`src/race-engineer-wiring.ts`), which calls the same `wireRaceEngineer` the plugins do, over the real translator started with the plugins' own settings-backed options. So every `registerPitCrew` dependency is the one a plugin gets, and a new dependency reaches the harness with no edit here. The only overrides are in `src/race-engineer-overrides.ts`: four snapshot stubs (session start, race start, qualifying invalidation, sector comparison), whose snapshots a shortcut or the UI composes whole, the neighbours, and the live gaps of a shortcut that sets a car ahead (`carAhead`, #2239, cleared as any other shortcut starts or the session or connection changes). `race-engineer-overrides.test.ts` pins that key set, since an override silently replaces a real dependency; add one only for a snapshot the harness must compose itself.

**So the gates are real.** Each reads the seeded store when a callout fires: every gate is open at boot except the fuel countdown counts that ship off, and `POST /api/settings {"patch": {...}}` on a `calloutEnabled*` key or a master is heard on the next fire. What still needs a real plugin is the settings UI writing the key.

Gates that read telemetry are real too, and refuse on the mock's in-garage defaults:

- **The overtake gate** (speed, on track, off pit road, no car alongside, no recent incident) covers the overtake and gap callouts, so their shortcuts are wrapped in `atRacingSpeed`, which puts the car on track at speed and requires `sdk-connected`. `overtake-gate-shortcuts.test.ts` derives which shortcuts need it. The raw injector does no setup, so those events' templates in `src/event-names.ts` carry `OVERTAKE_GATE_NOTE`.
- **The position readouts** are silent on pit road and out of the car (#1722), so their shortcuts are wrapped in `inCarOnTrack`; `position-pit-road-shortcuts.test.ts` derives which.
- Both wrappers leave `OnPitRoad` alone (and `atRacingSpeed` `CarLeftRight`), so a car parked on pit road hears the real suppression.
- **A line that says the LIVE position needs a seeded race order** (`pitStopRaceOrder`), deleted by a teardown inside a replay bracket (`raceOrderTeardown`): deleted live, the translator remembers it and reads the next button's order as an overtake. The race-lap buttons go through `inRaceOrder` (#1952), the "readout only" overtake ones through `gainedOnRetirement` (#1874).
- **No shortcut leaves the car on pit road or a race order behind (#1952)**; `position-pit-road-shortcuts.test.ts` holds that over the catalog.

Use the harness for gating and content alike: that scenarios register and fire, that a gate silences its line, and that the resolvers deliver the right *content* (a corner-name call that names no corner is a resolver reaching the wrong key, even though audio played).

## Presets

`presets/telemetry/*.json` and `presets/session/*.json`; the filename is the preset name. Dropping a valid JSON file in registers it at the next boot; a malformed one is skipped silently (`loadPresets` in `src/server.ts`).

- **A session preset with another track, or another `WeekendInfo`, gets its own `TrackID`**, because the translator caches corner markers and track length under `${TrackID}|${SessionNum}` and a shared id keeps the previous track's.
- Every race preset carries a `WeekendInfo.TrackLength` (#1168): a caution gap is a lap fraction times it.
- `race-oval` is `race` with an oval's `WeekendInfo`, for the caution shortcuts, whose pace arrays are indexed for that 18-car roster. The inside/outside lane wording needs it: a lane is named only when the field is double file on an oval.
- `race-clipped-pit-entry` (#2067) is `race` at the one track the harness's pit-zone loader (`src/clipped-track.ts`) knows from an earlier visit; the harness has no track store.
- `race-multi-class` (#1874) splits that roster into two classes, for the readouts that say the place in class; `race-multi-class-start` (#2074) has the player's class behind a second pace car. The Gaps buttons' cars are 3, whose name `race` records, and 5; `race-car-numbers` (#1172) numbers them `09` and `105`. `testing` is an `"Offline Testing"` session (#1702).
- `practice.json` names a player car with an empty driver list, so it passes the player-car precondition and still resolves fewer lines than a description promises.

## Deleting a telemetry field (capability gates)

`/api/telemetry` merges **`body.patch`** into the current snapshot (`POST {"patch": {"dcPitSpeedLimiterToggle": null}}`; the bare object is a 400):

- An explicit `null` **deletes** the key (#1051). iRacing's capability fields (`hasPitLimiter`, `hasVisor`, `hasWipers`) read whether a `dc*` field EXISTS, not what it holds, so this is how the no-limiter pit-speed callouts are auditioned. The fields ship present by default.
- A numeric field takes `{"setBits": n, "clearBits": m}` (`BitsPatch`, #1548), which leaves the other bits as they were. The Pit Limiter buttons set only `EngineWarnings.PitSpeedLimiter` that way: that bit, never the `dcPitSpeedLimiterToggle` value, says whether the limiter is engaged.
- `"tick": true` ticks the translator once, synchronously, after the write (#1349). Without it the translator sees the write on the next timer tick, which the tester can slow to 5 s or pause.

## Snapshot endpoints vs telemetry patch

The four overridden snapshots have an `/api/<name>/snapshot` endpoint each. A shortcut may carry one inline, which the UI POSTs BEFORE the trigger event, so the resolver returns it at fire time.

- **Sector comparison** (`src/sector-comparison-snapshot.ts`): every other shortcut that publishes a `lap.completed` posts `null` first, so a stored comparison adds no stray call to it. The family remembers what it last spoke, so each "Sectors" button owns its lap and cars: any order speaks each once (the short leader line only 15 minutes after another leader line), a repeat press is silent, and a `session.changed` clears it. `sector-comparison-shortcuts.test.ts` runs them all.
- **`/api/readback/snapshot` is different**: the readback callouts re-read live telemetry when they fire (#481), so it turns the composer snapshot into a telemetry patch (`snapshotToTelemetryPatch` in `src/pit-readback-telemetry.ts`, which mirrors the translator's `buildSnapshot()` field for field) and ticks once. Known limitation: `windshield.available` has no telemetry source, so the patch drops it.
- **Session start and race start** each have "fresh connect" buttons, publishing `session.changed { from: -1 }`, for the #871 on-track suppression; apply a telemetry preset (`hot-lap` or `in-garage`) first.

## Shortcuts that drive the translator (#1127)

A shortcut that publishes one bus event injects **past** the translator, so it auditions a callout's content and never a translator DECISION, such as the silence after a full-course caution. `ScenarioShortcut` is therefore a union:

- a **`BusEventShortcut`** carries `event` + `data`, plus optional snapshots, a `telemetryPatch`, a setup `telemetrySequence` played before the publish and a `teardownSequence` played after it;
- a **`TelemetrySequenceShortcut`** carries an ordered `{ patch, holdMs, tick? }` list the UI applies through `/api/telemetry`, with no publish at all, and an optional teardown;
- a **`QuietWindowShortcut`** (#1996) opens the engine's quiet window through `/api/quiet-window`, as a Damage Report key does, since no bus event carries a deck key press.

What each button does, which capture it replays and what it should sound like are in its `description` and the comment above it in `src/scenario-shortcuts.ts`; its events are pinned in the shortcut tests and what is heard in the `*-heard.test.ts` files. The rules a new or changed one has to keep:

1. **Set every field the behaviour depends on (#1349).** Mock state persists between presses, so a shortcut that relies on the boot values is changed by whatever the previous button left: "Limiter off on pit road" became a pit entry at speed after an overtake button. Pin the fields in the shortcut's own patch rather than restoring them after the publish, since a delayed `where:` reads them at fire time. `overtake-gate-shortcuts.test.ts` presses every shortcut alone and after an overtake button and fails on any difference.
2. **Put a gate's state in front of the translator with telemetry, and assert what is HEARD.** A published event changes nothing the translator holds, so a callout whose speak gate reads translator state refuses it, while the event log and every bus-level test look fine (*The rolling-start buttons* below). Note such a gate on the injector template (`CATCH_UP_GATE_NOTE`, `FORMATION_GATE_NOTE`).
3. **Arrange state inside a replay-mode bracket.** Every reset is an edge some diff announces: disarming autofuel, or `OnPitRoad` going false, which also starts a cooldown that swallows the next line. With `IsReplayPlaying: true` on screen the translator suppresses every semantic event and re-seeds each diff on both edges, so arrange there, close, hold `REPLAY_EXIT_SETTLE_MS`, and run live. It also makes the button independent of the preset. Three things a bracket does not swallow: `publishActiveStateTeardown` closes an active radar alert or a pit-speeding episode when the replay opens (a real `pitSpeeding.ended` from the pit-road preset over the limit); `sim.liveViewChanged` is published on both edges (#1759); and the fresh-connect race brief (below).
4. **A step that must be seen sets `tick: true`,** as does every step that turns replay mode ON; a hold ticks only while the timer runs. A bracket that a live edge follows directly ends on **`SEEDED_TICK`**, an empty patch that asks for a tick, so the translator re-seeds on what was arranged before that edge. Without it a slowed loop takes the edge for its baseline.
5. **Every shortcut whose setup opens a bracket carries a teardown that ends with replay mode closed, held `REPLAY_EXIT_SETTLE_MS`, then `SEEDED_TICK` (#1768),** or a run that fails part-way leaves the mock in replay, where every translator-driven button is silent. A closing bracket that hands back a car is that teardown, never the run's own last steps, which a failed POST never reaches; it puts back every key the run changed. A run that hands nothing back carries `CLOSE_REPLAY_TEARDOWN`. `replay-teardown.test.ts` holds this over the catalog.
6. **A teardown has to put the harness right from ANY prefix of its setup.** The UI runs it in `finally`, whenever the run wrote telemetry; after a failure it applies `failedRunTeardown`'s copy, without the holds except on a step that leaves replay mode. The UI script itself has no automated test.
7. **End with a sane `SessionFlags`.** A caution left flying keeps the button from being pressed again. Delete per-car lap progress and any race order too.
8. **Take hold times from the translator's or the engine's own constants** (`YELLOW_CLEARED_HOLD_MS`, `DAMAGE_DEBOUNCE_MS`, `PIT_READBACK_EXIT_DELAY_MS`), so a window that moves takes the button with it. The translator's clocks run on `Date.now()`, so a long decision needs a long button.
9. **The `description` names the presets its lines need and says the mock SDK must be CONNECTED**: a disconnected translator sees no ticks.

The UI disables a shortcut's button while it runs; a last hold that covers the translator's settle window keeps another button from rewriting state inside it.

**A shortcut can refuse to run (#1127).** `requires` names preconditions (`src/shortcut-preconditions.ts`). The UI calls `POST /api/shortcut/start` before anything else, and an unmet one answers 409 with the reason, shown in an alert. Declare one whenever the button would otherwise be silent, or half silent, for the wrong reason. The rules ask the translator's own functions (`classifySession`, `parseTrackLengthMeters`, `resolvePaceLineup`, `isPlayerFinalLapStarted`, …) instead of restating them, their comments say what each protects, and none applies a preset for the tester. A check is necessary, not sufficient (`practice.json`, above).

Traps in the fixtures that the code does not show at the place you would edit:

- **"Caution → extra lap" depends on the hot-lap preset carrying no `CarIdxLapDistPct`.** Without it the canonical order ranks nobody, and the translator counts crossings at the front of the pace lineup, the car the fixture advances. Any per-car lap progress left by a preset or an earlier button takes that extra lap away, so the caution buttons patch theirs only at the one-to-go step and delete it in the teardown.
- **"Caution → catch-up" (#1168)** needs a tick loop no slower than a second: the translator's dwell must be continuous. The cars behind drop back with the player, or the car behind would read as a lap ahead.
- **"Caution → leader catches the pace car" (#1170)** turns meters into lap fractions with the "race" preset's track length, which is not the oval's, so its two steps around `LEADER_CATCH_DISTANCE_M` keep 30 % away from it. A preset with a longer lap than `race-oval` needs a wider margin.
- **"Fuel → Countdown through the translator" (#1702)** drives whole laps, since the fuel average counts a lap only between two clean crossings at least 10 s of `SessionTime` apart. It deletes a lap limit or clock typed in by hand and does not put it back.
- **The "Live View" buttons (#1759)** leave the live view in their teardown, because the exit must follow the publish. A line marked `keepOnLiveViewExit` in the catalog survives it; the others are dropped.

## The rolling-start buttons (#1167)

**A bus-event shortcut is silent behind a gate that reads translator state, and no bus-level test notices.** The three formation callouts ask the translator whether a formation is running (`getRollingStartFormation() !== null`). When #1167 added that gate, the two buttons that published their events by hand went silent and every test stayed green: they asserted what reached the bus, and an event on the bus is not a line on the radio. So when a callout gains a gate on translator state, give every shortcut for its event the telemetry behind it and assert what is heard.

`src/heard-rig.test-util.ts` is the rig for that: the stack `main.ts` boots, with only the audio device replaced by a clock that plays each clip for the longest take of its pool, the buttons pressed in the UI's order, and the Voice channel asserted in order. Add a control that the same event published by hand while the gate is shut plays nothing. **One rig per test file**, since the pit crew binds its engines to the first bus it sees.

The buttons' groups and labels are what the reference voice's script `test` lines name, so a relabel changes those lines too (`rolling-start-shortcuts.test.ts` compares them). What they share:

- **The grid is `src/rolling-start-grid.ts`**, whose header explains its shape. It carries `CarIdxLapDistPct` for EVERY car, because once that array exists a slot left out is a car the lineup walk steps over, and it deletes `CarIdxLapCompleted`, so no position, gap or overtake event can come out of it.
- **The session state the bracket seeds decides what the translator makes of it.** Before `ParadeLaps` no formation runs and the button drives the entry edge itself; IN `ParadeLaps` the translator adopts the formation silently, with the grid's car ahead as its `firstFollowCarIdx`. A lineup change speaks only when the car ahead is not the one last named, or that first one.
- **The bracket's FIRST step is a tick of `SessionState: Racing`.** Once per connection, ahead of the replay guard, the translator publishes the race brief's trigger for a race still before its green. Most telemetry presets carry no `SessionState`, so without that step the first press would fire the brief and no later one would. The fuel countdown shows `CoolDown` first for the same reason.
- **A formation left running costs the next button**: lineup calls in the middle of a caution, and the extra lap above. So they end on `FORMATION_STAND_DOWN` or their own green.
- `rolling-start-grid` and `rolling-start-oval-grid` are the preconditions: a dry run of the buttons' own grid through the translator's `resolvePaceLineup`, the second also asking for a named lane.

## API surface

HTTP for writes, WebSocket (`/ws`) for the live stream of `event` / `state` / `audio` messages. Routes (`src/server.ts`): `/api/state` (full snapshot incl. event templates, shortcuts, preset names), `/api/connection`, `/api/tick` + `/api/tick/once`, `/api/sim/pause` (409 on a mock without a session clock), `/api/telemetry` (+`/preset`), `/api/session` (+`/preset`), `/api/settings`, `/api/audio/device|refresh|wipe-cache`, the snapshot endpoints above, `/api/quiet-window`, `/api/shortcut/start` (204 to proceed, 409 with the reason to refuse), and `/api/bus/publish` (raw event injection, name-checked against the catalog).

## UI

Static files in `ui/` (`index.html` / `app.js` / `styles.css`), no build step, served by `@fastify/static`.

## Maintenance hooks

- New bus event → add a template to `src/event-names.ts`; the compile-time completeness check at the bottom of that file fails `pnpm build` if the list drifts from `SimEventMap` in either direction, and `src/harness-lists.test.ts` (#1376) fails on a name listed twice.
- New callout → add a one-click shortcut to `src/scenario-shortcuts.ts` (per the checklist in the `callout` skill). `src/harness-lists.test.ts` registers the real catalog and holds the scripts, the contracts' `test` lines and the shortcuts to each other. The exceptions sit on its commented lists (`PANEL_AUDITIONS`, `MUTE_IN_HARNESS`, `SETUP_PRESS_FIRST`, `ENGINE_EVENTS`, `UNHEARD_SHORTCUTS`), each entry checked so it cannot go stale; add to one only with its reason.
- A callout gains a speak gate that reads translator state → rule 2 above, for every shortcut and injector template of its event.
