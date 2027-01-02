# @iracedeck/iracing-runtime

What makes a deck plugin an iRacing one (#2293): `iracingProduct`, the `PluginProduct` the three plugins hand `@iracedeck/plugin-runtime`'s `startPlugin`, and `STREAM_DECK_ACTIONS`, which the Elgato extension registers on top. The contract it fills is `packages/plugin-runtime/src/product.ts`; the phases that call it are in `packages/plugin-runtime/CLAUDE.md`. Decision record: `docs/superpowers/specs/2027-01-02-issue-2293-startup-takes-its-sim.md`.

**It only puts iRacing's packages together.** A phase's logic never moves in here: the order, the stores, the migrations and every decision another sim would make the same way stay in `plugin-runtime`, and what iRacing's values mean stays in `deck-iracing` and `sim-events-iracing`. It is a package of its own because `race-engineer-wiring` and `iracing-actions` sit above `deck-iracing`, so the product can't live there.

Raw TypeScript, no build: each plugin's Rollup compiles `src/` with `plugin-runtime`'s and `iracing-actions`', and `platform-features.d.ts` and `svg.d.ts` declare the build constants and the SVG imports for this package's own program.

## Files

- `product.ts` — `iracingProduct`: the four parts below.
- `sim.ts` — `iracingSim`, the `SimModule` (next section), and `SessionKindsAgree`.
- `usage-sim.ts` — `createUsageSim`, the `UsageSim` of the usage data client (#1814).
- `subscribers.ts` — what follows iRacing's ticks, in order: the elevation check, the session string check, the replay session (only with a replay store) and the camera catalog's publisher.
- `session-string-check.ts` — the adapter of the legacy-session-string banner over `deck-iracing`'s `evaluateSessionStringWarning` (#1916). A disconnect leaves the banner up, since closing iRacing is the first step of its remedy.
- `actions.ts` — the action lists and the plugin-level hooks; the only file that imports `@iracedeck/iracing-actions`, so tests mock one file.
- `action-catalog.ts` — `iracingActions`: the registrations, the binding keys and the binding migrations. `beforeRegister` sets the replay busy indicator's logger, which has no entry point of its own (#1467).
- `race-engineer.ts` — `iracingRaceEngineer`: `race-engineer-wiring`'s `wireRaceEngineer` and the hooks of `iracing-actions` that apply the gates and volumes.
- `replay.ts` — `iracingReplay`: `configureReplayEngine` with the SDK controller, `getCommands().replay` and `.camera` reached at each use, the clock, a `ReplayEngine` logger, and the **Replay jump playback** and **Fastest Lap Search Delay** settings as closures read at the time of use, so a change needs no re-wiring. It also hands over `markerCamera` (#2023): the **Marker jump camera** setting, the session's camera groups and the car pick a marker's jump sends.
- `state-section.ts` — pairs a snapshot reader with its headline.

## What each step of the sim calls

| Member | iRacing's |
| --- | --- |
| `native`, `process` | `iracing-native`'s `getNativeLoadStatus()` with the add-on's words; `deck-iracing`'s `onIRacingStarted`, `onIRacingTerminated`, `isIRacingActive`, `hasElevationMismatch` |
| `connect` | `initializeSDK`, which installs deck-core's `SimConnection` before any action can appear |
| `createState` | the translator (`initializeSimEventsIracing`), then `createIracingStateSource` with its `replay` and `camera` groups (#714) |
| `createCommander` | `createIracingCommander` |
| `finishStart` | the live race order for the template context (#700), the camera catalog, and the `RunningSim` |
| `createInput` | one `IRacingNative`: keys, clipboard, focus, pointer, elevation status |
| `watchProcess` | `initAppMonitor` |

- **The translator's options.** The six settings-backed ones come from `race-engineer-wiring`'s `createIracingTranslatorOptions()`, so the scenario harness passes the same (#1378). Added here: the track store's readers, `loadPitLaneLandmarks` (#1112), `loadFuelLaps` (#1081) and `loadPitZone` (#2067), since the translator does no file IO, and `trafficRejoin` from the build's flags (#1113).
- **One state for keys and callouts.** `createEngineerRuntime` is `createIracingSimRuntime(state)` over the source `createState` returned.
- **Every member of `host` and `usage` calls through when it is used**, so building them subscribes nothing and adds no startup call. `HostSim.onTick` is the translator's after-tick hook (`onTranslatorTick`), never a second controller subscriber: a read inside it sees that tick by contract.
- **`UsageSim`** reads the session descriptor, the on-track state and the tick from the translator, a session change, incidents and pit stops from the bus, the exit from the app monitor, and the connection and the units (`unitSystemOf` over `DisplayUnits`, null before there is telemetry) from the controller.
- **The camera catalog (#1653)** is iRacing's because its shape is (`TrackID`, `CameraInfo`). `finishStart` builds `createCameraCatalogService` over `cameras.json` beside the settings file, so `IRACEDECK_SETTINGS_PATH` moves it too, with the rejection banner as `onRejected`, registers its exit flush and starts the load without awaiting it (observations made meanwhile are kept). `cameraGroups.removeUnseen` keeps the groups of the session running at the press (`readCurrentCameraGroups`, #1987). Its publisher starts with the subscribers, because it writes the run-scoped `_cameraCatalog` (`global-settings.md`) into a settings cache that has to exist by then.
- **A new iRacing banner** adds its exported `*_WARNING_ID` to `iracingSim.warningIds`, or usage data counts it as `warning:other`; `sim.test.ts` holds the list to what `deck-iracing` exports.
- **`SessionKindsAgree`** checks at compile time, in both directions, that the translator's `SessionKind` and `app-constants`' `ProfileSwitchSessionKind` name the same kinds: this is the one module that sees both, and the translator imports no deck-layer constant. `sim.test.ts` checks that `classifySessionKind` produces every one.

## Actions

A new action goes in `SHARED_ACTIONS`, or in `STREAM_DECK_ACTIONS` when only Stream Deck has it, and in every manifest it belongs to. `actions.test.ts` fails until they match, and holds each one's logger scope (`SHARED_SCOPES`), its usage key and descriptor (`usageDescriptor("<key>")` from `iracing-actions`' catalog, #1814) and the deprecation registry's UUIDs and names (#1813).

## Tests

- **`start-plugin.test.ts` is the startup order of the real product** with every collaborator mocked. Change `expectedOrder()` only for an intended change; what it records is in `packages/plugin-runtime/CLAUDE.md`.
- The recorder, the fake host and the mock factories come from `@iracedeck/plugin-runtime/testing`; `src/test-support/module-mocks.ts` adds the ones for `actions.ts` and `race-engineer-wiring`. Never initialise a real singleton in a test here. The one exception is `withheld-callouts.test.ts` (#1883): it mocks nothing, since it holds `usage-data`'s `WITHHELD_CALLOUTS` to the catalog the real registration makes, and it resets both singletons in `afterAll`.
- `focus-result.test.ts` and `pointer-move-result.test.ts` hold deck-core's hand-kept `FocusResult` and `PointerMoveResult` to `iracing-native`'s enums, member for member. They live here because this package sees both, and they need no mocks.
