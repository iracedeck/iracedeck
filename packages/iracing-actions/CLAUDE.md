# @iracedeck/iracing-actions

The platform-agnostic iRaceDeck action classes, one folder per action under `src/actions/`, registered for all three plugins through `@iracedeck/plugin-runtime`'s shared action list (`src/actions.ts`, #1349). Actions contain no platform-specific code. What comes from where:

- `@iracedeck/deck-core` — the deck abstraction.
- `@iracedeck/deck-iracing` — the iRacing side (#1351): `SimIRacingAction`, `getCommands()`, the fuel helpers and the `DisplayUnits`-taking unit helpers.
- `@iracedeck/sim-contract` — the neutral state and intents of an action that has moved (#714), Setup Traction so far. How one moves: that package's `CLAUDE.md`.
- `@iracedeck/app-constants` — shared constants and their pure helpers (#1364), the sim-neutral display units among them (#1662).
- `@iracedeck/replay-store` — the per-session replay store, for Replay Markers and Replay Control.
- `@iracedeck/replay-engine` — every replay command a replay action sends (#1467).
- `@iracedeck/diagnostics` — Telemetry Control's Capture Profile (#1367) and Take Snapshot (#1387). The telemetry a snapshot writes is the tick its plugin state was computed from; `selectSnapshotTelemetry` has the rule and why.

## Package Structure

```text
src/
  index.ts                               # Barrel export of all actions + UUIDs
  actions/
    <action-name>/                       # One folder per action, self-contained
      <action-name>.ts                   # Action class + UUID constant
      <action-name>.test.ts              # Unit tests
      <action-name>.ejs                  # Property Inspector template
      icon.svg                           # Category icon (20x20)
      key.svg                            # Key icon (72x72)
    race-admin/                          # Same layout plus non-action helper modules
                                         # (commands, modes, #732 selector slot math + icon,
                                         # #491 useViewedCar settings migration)
    replay-markers/                      # Same layout plus the dial split (#1230): the schema
                                         # both surfaces parse (replay-markers-settings.ts), the
                                         # store operations both share (replay-markers-ops.ts),
                                         # the manual / incident caption and band
                                         # (marker-origin.ts, #1854), and the dial
                                         # surface (replay-markers-dial-surface.ts)
    replay-control/                      # Same layout plus the dial split (#1316): the dial's
                                         # schema (replay-control-dial-settings.ts), the seam
                                         # between the surface and its rotation modes
                                         # (replay-control-dial-mode.ts), the modes — Speed
                                         # Control (replay-control-speed-mode.ts) over its ladder
                                         # (replay-speed-ladder.ts), Frame Jog
                                         # (replay-control-frame-jog.ts, #1317), and #801's Lap
                                         # and Session (replay-control-step-mode.ts, -lap-mode.ts,
                                         # -session-mode.ts), Incident (-incident-mode.ts) and Track
                                         # Order (-track-order-mode.ts), with the lap readout
                                         # (replay-dial-lap-readout.ts), and #1448's Cars by
                                         # Number and Cars by Position over Camera Controls'
                                         # car-number and race-order walks, shared from
                                         # shared/ — the dial surface
                                         # (replay-control-dial-surface.ts), its camera gestures
                                         # (replay-control-camera-gestures.ts), the Switch by
                                         # keys' frames (replay-switch-target-value.ts, #1806)
                                         # and the per-car arrays (replay-car-arrays.ts); the
                                         # replay engine they drive is @iracedeck/replay-engine
                                         # (#1467)
    comms-catalog.ts                     # Authoritative per-(action, mode) comms source (#612)
    usage-catalog.ts                     # Each action's usage descriptor: schema + mode paths (#1814)
    data/                                # Shared template data
      action-comms.json                  # GENERATED from comms-catalog.ts
      docs-urls.json
      icon-defaults.json
      key-bindings.json
      profiles.json                      # GENERATED bundled-profile registry (pnpm generate:action-profiles)
    settings/                            # Plugin-global PI template
      settings.ejs
  pi-templates/                          # Tests only (#1375): the templates, the settings window's
                                         # page and data/ JSON held to the @iracedeck/pi-components
                                         # partials they include — footer placement, the knob-shaped
                                         # dial PIs, the window page's cards, the real data rendered.
                                         # action-templates.test-support.ts walks actions/. Partials
                                         # are reached through @iracedeck/pi-components/build and
                                         # /testing (a devDependency), never by relative path
  audio/                                 # Shared audio helpers: Race Engineer/Radar master gates and
                                         # the side effects of a gate change (feature-gates, #1007),
                                         # voice-sequence player + key-press acknowledgments
                                         # (audio-toggles, playKeyAck, #1698), bus volume steppers (audio-volume) over the
                                         # level readers (audio-levels), the volume step tick
                                         # (volume-tick, #1455), the press sound player (press-sounds,
                                         # #269), the audio session hold that keeps the device open
                                         # while iRacing runs and a gate is on (audio-session-hold, #1347)
  icons/                                 # status-bar: tri-state (on/off/na) toggle indication shared
                                         # by status bars, state borders, and dial bar styling
  shared/                                # Cross-action utilities (see below)
icons/                                   # Dynamic SVG templates (telemetry-driven)
```

`src/shared/` holds cross-action utilities:

- `adjust-styles.ts` — paired +/− key styles: style catalog, shared settings fields, the fresh-key seed (`freshKeyStyleFields`, #1928), repeat constants, value-source gating over VIEW_DEFS and the SVG renderer (spec: docs/superpowers/specs/2026-07-07-paired-adjust-key-styles-design.md). Used by the seven setup actions and, through `volume-key-styles.ts`, by the volume keys
- `legacy-dial-seed.ts` — `legacyDialSettingSeed`: a dial surface's `seedDialFromLegacySetting` answer as the add-only `dial.setting` seed for `seedSettings` (#799, #1794)
- `volume-key-styles.ts` — the same styles on the volume keys of Audio Controls and AI Spotter Controls (#1453). Each action keeps its own `RepeatController`, and every volume step, the first press and each repeat, goes through its `performVolumeStep`. An iRacing volume step ticks there (`tickIRacingVolumeStep`, #1455); a Race Engineer or Radar step ticks inside `audio-volume.ts`' step helper instead, so no surface ticks it a second time
- `black-box.ts` — canonical black-box id↔global-key maps (boxes, the group's non-box controls, and Selected Control's press→key map, #1585), also consumed by `comms-catalog.ts`, plus `showBlackBox()`: it presses a different box first, then the target, because a black-box hotkey toggles and telemetry never reports the shown box (#818). Never tap a black-box key alone. How the two presses leave, keyboard or SimHub, is in its header (#962)
- `car-cycle-bindings.ts` — the one home of iRacing's Next Car / Previous Car binding keys, dependency-free because Replay Control and Camera Controls both tap them (#801, #1277). One sim control, one setting: `key-bindings.json` lists the pair under both groups, and every plugin seeds `CAR_CYCLE_BINDING_DEFAULTS` at startup (`seedBindingDefaultsIfAbsent`). A Track Order dial turn taps once per rotate event, whatever its ticks (#1840): each tap holds the key ~100 ms with a synchronous sleep on the plugin's main thread, so taps per detent would block the plugin
- `car-cycle-focus.ts` — `noteCameraKeyTap(key)`, called right before every camera key tap, inside the waiter callback: a tapped Next / Previous Car key ends iRacing's director focus, which the SDK cannot see (#1656). Checked by `replay-engine`'s single-policy test
- `car-picks.ts` — every car pick once (#1806): which car the camera watches, for Camera Controls' and Replay Control's keys and dials alike, as named sends (`sendFocusOn`, `sendMyCar`, `sendCarNumberStep`, `sendSwitchByPosition`, `sendCarNumber`, `sendSwitchByCarNumber`). Each is called lexically inside the callback the action hands its own `requestCameraSwitch` wrapper, never taking a requester, and reads through the caller's `CarPickReads` when the send goes out. The argument forms are in its header. A position above `MAX_SWITCH_POSITION` is refused with a warning, since iRacing's broadcast carries it in 16 bits (#1840)
- `car-pick-settings.ts` — the car picks' settings fields (#1806): `carPickFields`, spread into both actions' schemas so the stored names and their coercion are one definition. A car number keeps its leading zeros (#1353); a junk position reads as 1, and one too large is kept and refused at the press, never rewritten. Sim-free
- `car-select-intent.ts` — per-device intent deciding what a selector car-key press means (admin target vs camera focus, #790). Armed pending and confirmed when a `select-car` key appears; an unconfirmed one is dropped after `SELECT_INTENT_CONFIRM_MS` (#1840; `profiles-and-devices.md`)
- `race-position-cycling.ts` — the race-order walk every dial that steps the camera by race position shares (#1448). The order is the canonical one (`race-positions.md`), and a target is resolved to a car number for `camera.switchNum`, never `switchPos`. The car-number walk beside it is `car-cycling.ts` (#1281)
- `dial-box.ts` — the dial "dash box" dispatcher + `dialAppearanceFields` settings fragment: `renderDialBox(canvas, args)` dispatches by the context's `DialCanvasProfile` to `renderStripBox` or `renderKnobBox` (#1013); an exhaustive switch, so a new profile stops compiling until it gets a drawing. Fourteen surfaces render through it, with colours from `resolveDialBoxColors` (#811). `DialBoxArgs`' optional slots (side markers, caption, caption mark, neighbours, `dimmed`) are additive: a surface that passes none draws exactly as before, which `dial-box-baseline.test.ts` pins on both canvases. Fuel Service, Audio Controls, Camera Controls and Black Box Selector draw their own strip/knob pairs over the same colours.
- `dial-strip-box.ts` — `renderStripBox`, the Stream Deck+ 200×100 drawing, byte-pinned by `__fixtures__/dial-strip-box.json`
- `dial-knob-box.ts` — `renderKnobBox`, the Stream Dock knob drawing at 176×112 (#1013), designed for that screen rather than scaled from the strip. Its `KNOB_BOX_WIDTH` / `KNOB_BOX_HEIGHT` are the one knob size: self-drawn knob renderers import them
- `dial-fit.ts` — `fitValueFontSize`, the value fitting both dash-box renderers share; a pure primitive a keypad icon that draws a value in a fixed frame uses too (#1352)
- `dial-side-markers.ts` — the dash box's two side triangles, one drawing both renderers call, each side lit or dimmed on its own (#953, #1230)
- `dial-label-fit.ts` — `labelClearsSideMarks(label, "strip" | "knob")`: whether a dash-box label leaves enough room beside the side marks (#801). A mode label that fails it gets a shorter box label, as Track Order's `TRK ORD`
- `dial-text-width.ts` — `boldTextWidth`, bold Arial's advance widths (Arimo's too), for the checks where an overestimate is safe and an underestimate overlaps: the label fit and the neighbours (#801)
- `dial-value-neighbours.ts` — `renderValueNeighbours`, the `neighbours` slot both renderers draw; a pair that does not fit is dropped rather than overlapped (#801)
- `dial-preview.ts` — `renderPendingBar`, the one #1120 hold-preview mark every renderer draws
- `dial-release.ts` — `classifyDialReleaseForHost`, the one release rule every dial surface calls: deck-core's `classifyDialRelease` where `__FEATURE_DIAL_EXTENDED_GESTURES__` is on; never `long` where it is off (`"push-turn"` after a pressed rotation, `"short"` otherwise) (#1013)
- `dial-context.ts` — `hasDialInputContext`, the one gate in front of every dial surface's input events (#1329): one arriving after `willDisappear` is dropped with a debug line before any side effect. The base's `inputContext` calls it (rule 11 in `.claude/rules/encoders-and-touchscreen.md`)
- `dial-persist.ts` — `dialPatchUpdate(patch)`, the updater a dial gesture that writes settings (Fuel Service Switch Mode, Setup Chassis spring side, Black Box Selector Switch Select / Adjust) hands the owning action's `SettingsWriter`; the model is rule 10 of `.claude/rules/encoders-and-touchscreen.md`
- `dial-surface-base.ts` — the base every dial surface extends (#1589; *Dial surfaces*, below). `actions/dial-surface-base-coverage.test.ts` keeps every surface on it
- `dial-late-input.test-support.ts` — test-only: `describeLateInput(drivers)`, the #1329 late-input cases every surface's test file runs against its real surface
- `dial-name-icon.ts` — plain two-line action-name image for dial contexts (#775). The surface sends it with `this.host.setDialNameCard(action, …)`, which sends it only where the profile has a name card (the strip): on a Stream Dock knob `setImage` IS the live screen (#1013, #1670). The `shared/dial-*` modules import deck-core, zod and each other only; `dial-sim-agnostic.test.ts` holds them to it (#1437)
- `ffb-readout.ts` — the FFB force readout the Force Feedback dial shows (#1451): Nm, or iRacing's Strength derived from `SteeringWheelMaxForceNm`
- `profile-entries.ts` — the one reader of the generated `actions/data/profiles.json` (#1375): the bundled profiles for a device type and the `_deviceProfiles` PI-dropdown updaters (#790, #1761), shared by Switch Profile, Race Admin's select-car and the focus-select-car mode of Replay Control and Camera Controls, which lists the device's selector grids only (#1840)
- `repeat-controller.ts` — long-press hold-to-repeat timing. A repeating key arms it with `onKeyDown` and hands its first press to `runFirstPress` right after, with nothing awaited in between, so a repeat that comes due while that press is still in flight waits for it (#1693)
- `replay-busy-indicator.ts` — what the pressed replay key or dial shows while its press is worked on (#1437): working, waiting or not done, read only from the replay engine's gate state seam and sending nothing. A key or dial registers its context id as the token (`registerReplayBusySurface`), draws from `getReplayBusyLook` (mapped to a mark in `replay-busy-mark.ts`) and reports a press it ignored itself (`reportReplayPressIgnored`). This package has no registration entry point, so `plugin-runtime`'s `registerActions` sets its logger (#1467)
- `replay-engine-deck.test-support.ts` — test-only: `engineOverDeck(base)` and `replayControlScopeOn(logger)` (*Tests*, below)
- `setup-view.ts` — registry, formatters, and render helper for the setup actions' "View …" sub-modes (#541), drawn from a neutral `ViewReading`; `setup-view-telemetry.ts` reads one from iRacing for the setup actions that have not moved (#714)
- `spotter-bindings.ts` — canonical AI Spotter control↔global-key map (`SPOTTER_GLOBAL_KEYS`, also consumed by `comms-catalog.ts`): the spotter has no SDK surface, and both AI Spotter Controls and the Audio Controls dial's Spotter mode dispatch its bindings (#809, #1015)
- `switch-target-value.ts` — what a Switch by Car Number / Switch by Position key draws in its artwork (#1352, #1806): the value text and its fit to a frame, while each action's icons give the frame. Sim-free, so the website's icon gallery fills its samples through the same functions
- `unavailable-look.ts` — `unavailableLook(colors, border)`, the grey look of a key whose press would do nothing right now, spread into the `assembleIcon` call in place of the resolved colours and border. A new "this key cannot act now" state uses it too, so the look stays one; the one exception is a tri-state toggle key, whose grey N/A status bar is its answer (`.claude/rules/icons.md`). It is not the disconnected look (#1599), which `deck-core`'s `BaseAction` draws over every key whose mode needs the sim: the two stack, and no action draws the disconnected look itself. An action whose mode works without the sim overrides `needsSim(settings)` (`.claude/rules/stream-deck-actions.md`).

### Replay and camera switches

The replay engine is `@iracedeck/replay-engine` (#1467; `packages/replay-engine/CLAUDE.md` has its module map and rules). What stays here is the deck side: the busy indicator, the dial modes and surfaces, the speed ladder (`replay-speed-ladder.ts`), the per-car arrays (`replay-car-arrays.ts`), the lap readout, Replay Markers and its ops, and the legacy Replay Navigation, Replay Speed and Replay Transport actions. Replay Control redraws on `onReplaySpeedChanged` and feeds the speed state nothing (#1427).

Every action's camera switch goes through `requestCameraSwitch` (the engine's *One camera policy*): Replay Control's key and dial, Camera Controls' keypad and dial (at their shared dispatch, `requestSwitch`) and Race Admin's Car Selector focus press. What a caller here does:

- **Pass a `stillValid`** that drops a switch whose context has left the screen or whose sim has gone (no telemetry). A replay left while it waited does not drop it, since iRacing takes a camera switch live too (#1840).
- **Build the target inside `send`**, from the camera when the switch goes out; for a car pick, by calling the named send in `deck-iracing/src/car-picks/car-picks.ts` there.
- **Pass `interruptsWalks: false`** for a switch that changes only the camera's angle (Cycle Camera, Cycle Driving Cam, Change Camera, Cycle Sub-Camera).
- **Call `noteCameraKeyTap(key)`** right before a camera key tap, on every path to it.
- **Send Set Camera State at once**, outside the waiter: it sets flags on the camera, not a target.

Auto Group on Car Change (`camera-controls/auto-group.ts`, #1656, #1989) is the one exception to the on-screen `stillValid`: a plugin-wide run sends its switch, not a press, and its owner may be off screen. It yields to every user's switch, and its send never takes the car from iRacing's director (`focusModeInEffect()`). Its header has the run; its pick and the dial's on marker are `auto-group-pick.ts` and `auto-group-marker.ts` beside it.

`replay-engine`'s `camera-switch-waiter.single-policy.test.ts` checks the placement and the tap note mechanically. It cannot check timing at run time, such as when a `stillValid` turns false; that is left to review and the tests.

The top-level `icons/` directory holds one 144x144 runtime template per dynamic-icon action (content rendered from live telemetry) — see the directory for the current set and `.claude/rules/icons.md` for the template format.

### Audio

A Race Engineer line the plugin plays by path on the Voice channel (a key-press acknowledgment, the Settings window's voice Test, the radio check) goes through `playVoiceLine` in `audio/audio-toggles.ts`, never straight onto the channel: a direct play over a callout takes the scheduler's one completion callback and leaves the engineer silent until `stopAll` (#1698). Key-press acks call `playKeyAck` (`whenBusy: "interrupt"`), the Race Engineer on/off acks and the voice Test pass `"interrupt"` too, and the radio check passes `"skip"` (#1696). The Test and the on/off acks keep Voice audible past the master gate with `claimRaceEngineerBypass` in `audio-volume.ts`, whose release clears only its own claim; a caller runs the release itself on `"bus-busy"`. The engine side is in `packages/audio-scenarios/CLAUDE.md` (`scheduler.ts`).

Press sounds (#269) are decided by `@iracedeck/deck-core`'s `withPressSounds`, which `plugin-runtime`'s `registerActions` wraps around every action; an action only declares its press shape (`keyPressShape`, `dialPressShape`, `touchPressShape`, the ones its surfaces need) and never plays a press sound itself. What plays is `audio/press-sounds.ts`, which reads neither the mode nor the connection, since the wrapper owns those gates. A Press sound other than `none` is the third gate of the audio session hold. Spec: docs/superpowers/specs/2026-10-28-issue-269-press-sounds.md.

## Action Pattern

See `.claude/rules/stream-deck-actions.md` for the full requirements. An action that reads iRacing directly through `this.sdkController` (telemetry, session info, the template context, its own telemetry subscription) extends `@iracedeck/deck-iracing`'s `SimIRacingAction` instead, which adds the typed controller; one that only calls `getCommands()` does not need it. An action on the neutral contract (#714) reads no telemetry itself: it extends `ConnectionStateAwareAction`, draws from `keyView` / `dialView` and sends with `sendIntent`.

## Dial surfaces

A dial-capable action routes its dial events to a `*-dial-surface.ts` module beside it; `fuel-service/fuel-dial-surface.ts` is the reference and `.claude/rules/encoders-and-touchscreen.md` holds the rules. Every surface extends `shared/dial-surface-base.ts` (#1589): `ReleaseDialSurfaceBase`, or `DialSurfaceBase` for Audio Controls, whose presses fire at `dialDown`. The base owns the per-context map, created only by the lifecycle events (`willAppear`, `didReceiveSettings`, through `ensureContext`) while the input events go through `inputContext` and never create one (#1329), and the release press shapes (#269). A surface writes `createContext`, `refreshContext` and `dialGestures`, and keeps its own `willDisappear` (which calls `forgetContext` where its teardown order requires), input members, rendering and throttling; one whose action has a `dialView` (#714) draws only its name card. Where `__FEATURE_DIAL_EXTENDED_GESTURES__` is off the hold preview is deck-core's one `NOOP_HOLD_PREVIEW`, never a local copy (#1329). A test that drives dial input makes the dial appear first, and every surface's test file runs `describeLateInput`.

Replay Control's `ReplayControlDialSurface` keeps its rotation in a registry: `dial.mode` picks a `ReplayDialMode` from `DIAL_MODES` (`replay-control/replay-control-dial-mode.ts`, #1316), which takes the turn, the box's label and what the box reads, while the surface keeps the per-context state, the in-replay guard, the gestures (one `GESTURES` table) and the hold preview. A new rotation mode there is one module plus one registry row, plus its `dial.mode` value, PI option and comms entry.

**A self-drawn surface keeps its drawing in a sim-free render module beside it (#1662).** Where a surface draws its own pixmap rather than through `renderDialBox` (Audio Controls, Black Box Selector, Camera Controls, Fuel Service), the pure renderers live in `<name>-dial-render.ts` and the surface keeps the behaviour. The render module imports only sim-neutral packages (`SIM_NEUTRAL_PACKAGES` in `eslint.config.js`) and nothing from its own surface, so a sim reading arrives already resolved: Fuel Service's amounts come in a `UnitSystem`, which the surface maps from iRacing's `DisplayUnits` with `deck-iracing`'s `unitSystemOf`. Vocabulary both need goes in a module below both, such as `black-box-selector-dial-settings.ts` or `audio-controls-settings.ts`. The reason is the website's icon-gallery generator (`packages/website/scripts/generate-icon-gallery.mts`), which imports these modules by relative path and must not load the iRacing SDK and its native addon; `scripts/cross-package-reach.test.mjs` walks every file the gallery loads and fails, naming the import chain. A type a renderer needs from a sim package is an `import type`: a plain import with every binding marked `type` still counts as loading.

Dial PIs switch between keypad and dial views through `@iracedeck/pi-components`' `dial-controller` partial; never a local `resolveController` / `applyDialView` (#1329).

## Comms Catalog (#612)

`src/actions/comms-catalog.ts` (in this package) is the authoritative record of how every (action, mode) talks to iRacing — API, key binding, or chat. An action that has moved (#714) declares its commands itself, and its entry is `describeModes(<commands>, IRACING_ROUTES)`. Editing it in a Claude Code session regenerates `data/action-comms.json` through the post-edit hook; run `pnpm generate:action-comms` from the repo root otherwise. A freshness test (`comms-catalog.test.ts`) fails when the committed JSON drifts from the catalog, and a cross-check verifies every keybind key exists in `key-bindings.json`. The full wiring (PI status line, icon overlay) is in `.claude/rules/stream-deck-actions.md` §"Per-Mode Communication Method & Binding Status".

## Usage Catalog (#1814)

`src/actions/usage-catalog.ts` gives every registered action its usage-data descriptor: its real zod settings schema and the dotted paths to its key and dial mode fields, keyed by `usageKeyOf(uuid)`; its header has where a mode path comes from. A new action needs a row here, its registration writes `usageDescriptor("<key>")`, and a settings schema the catalog imports must be exported (`@internal`). An action that migrates stored settings before parsing gives its descriptor that migration as `migrate` (Camera Controls, Race Admin). What an action's settings report is decided by `usage-report`'s type rule over that schema, never by a list: free text is a `string` and never leaves the machine; a field the rule would wrongly admit gets `.meta(usageMeta.never())`, applied last in its chain (`.claude/rules/usage-data.md`). The barrel carries `usageDescriptor`, `UsageCatalogKey` and `BINDING_SETTING_KEYS` only; the whole catalog and its lookups are on `@iracedeck/iracing-actions/testing`, which keeps this package's production import of `@iracedeck/usage-data` type-only.

## Build

This package has **no build step**. It exports raw TypeScript source. Consumer packages (e.g., `iracing-plugin-stream-deck`) bundle it via their shared Rollup config (`@iracedeck/plugin-build`) with `@rollup/plugin-typescript`.

The shared factory's steps and options, among them how `.js` imports resolve to the raw `.ts` here and how an SVG is imported as a string, are in `packages/plugin-build/CLAUDE.md`.


## Tests

```bash
# The whole package (same as `pnpm test` inside packages/iracing-actions)
pnpm --filter @iracedeck/iracing-actions test

# Or a specific test file, from the monorepo root
pnpm test packages/iracing-actions/src/actions/splits-delta-cycle/splits-delta-cycle.test.ts
```

The mocks are in `.claude/rules/action-tests.md`: one import path per name, so the deck names are mocked on `@iracedeck/deck-core` (never `@elgato/streamdeck`), the global-settings names on `@iracedeck/settings` (#1365) and the iRacing names on `@iracedeck/deck-iracing` with `importOriginal`. What is particular to this package:

- `@iracedeck/replay-store` and `@iracedeck/diagnostics` are mocked on their own packages where a test stubs one of their names.
- A test that mocks a package but needs one of its real functions takes it from that package's `/testing` entry (deck-core's hold preview, release classifier and throttle, `fuelToDisplayUnits`, replay-store's marker functions), never by relative path into another package's `src/` (#1375).
- `@iracedeck/replay-engine` runs for real: a replay test configures the engine over its `@iracedeck/deck-iracing` mocks with `shared/replay-engine-deck.test-support.ts`'s `engineOverDeck` and resets it through the pair that returns. A `vi.mock` of one engine name spreads `importOriginal` and replaces only that name; it reaches only the importers of that entry, never the engine's own modules. The shared helpers, the test hooks and the engine names only tests use come from `@iracedeck/replay-engine/testing` (#1467, #1502).
- An action that has moved (#714) mocks no module: its tests run on `shared/neutral-deck.test-support.ts`, and `shared/live-deck.test-support.ts` compares its images over a recorded race.
- `@iracedeck/app-constants` is a pure leaf, so tests use the real module.
- Binding-aware actions additionally stub `isBindingMissing` on the mock `ConnectionStateAwareAction` (see `splits-delta-cycle/splits-delta-cycle.test.ts`).

## Adding a New Action

See `packages/iracing-plugin-stream-deck/CLAUDE.md` for the full step-by-step guide. The action source file and PI template (`<name>.ejs`) stay in this package alongside the action code; action registration goes in `@iracedeck/plugin-runtime`'s shared action list (`src/actions.ts`), once for all three plugins, and the `manifest.json` entries in every plugin package.
