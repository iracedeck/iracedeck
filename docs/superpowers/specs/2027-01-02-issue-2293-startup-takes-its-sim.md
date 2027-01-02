# The plugin chooses its sim at startup

> **Issue:** [#2293](https://github.com/iracedeck/iracedeck/issues/2293) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Problem

`deck-iracing`'s design (#1351) said a sim is chosen in `plugin-runtime` and nowhere else. It is chosen there, but all over the startup code. `initCore` starts iRacing's SDK, `initInput` builds the keyboard over `iracing-native`, `initReplay` hands over iRacing's replay commands, and the settings, actions, usage data and services phases import iRacing's signals, warnings and migrations. The Race Engineer and the replay always start.

## Decision

### What a plugin passes in

1. **`startPlugin(host, product)`.** `host` stays what the deck software is. `product` is what the plugin is for:

   | Member | Holds |
   | --- | --- |
   | `sim: SimModule` | The sim, required |
   | `actions: ActionCatalog` | The registrations, the binding setting keys and the binding migrations |
   | `raceEngineer?: RaceEngineerModule` | The Race Engineer and the radar |
   | `replay?: ReplayModule` | The replay engine and what it records |

   The types live in `plugin-runtime`. A missing optional part is absent, never a stub that does nothing, so a phase tests for it in one place.

2. **A new package, `@iracedeck/iracing-runtime`, holds iRacing's `product`**, and the three plugins pass the same one. It may import every iRacing package, `iracing-actions` and `race-engineer-wiring`. `SHARED_ACTIONS` and `STREAM_DECK_ACTIONS` move there from `plugin-runtime`.

   It can't be `deck-iracing`: `race-engineer-wiring` and `iracing-actions` sit above that package, so putting it there would be a cycle.

### `SimModule`

3. **A sim is started in steps, because the startup order needs them apart.** Each step is called where its calls are today:

   | Member | Called in | iRacing's |
   | --- | --- | --- |
   | `native` | `initCore` | The add-on's load status, its key, its warning ID, and the words for its log line and banner |
   | `process` | Any phase | `onStarted`, `onExited`, `isRunning`, `hasElevationMismatch` |
   | `connect(logger)` | `initCore` | `initializeSDK`, which must install the `SimConnection` |
   | `createState(deps)` | `initSim` | The translator, then the state source |
   | `createCommander(deps)` | `initSim` | The commander |
   | `finishStart(deps)` | `initSim` | The live places for templates and the camera catalog; returns the running sim |
   | `createInput()` | `initInput` | Keys, clipboard, window focus, pointer, elevation status |
   | `watchProcess(adapter, logger)` | `startServices` | `initAppMonitor` |
   | `subscribers(deps)` | `startServices` | A list of named subscribers, in order |
   | `warningIds`, `readState` | Usage data, the snapshot | The banner IDs and the snapshot's `sim` section |

   `initSim` installs the state and the commander in `deck-core` between these steps, as now. The sim only makes them.

4. **The running sim** keeps its separate readers: `host` for a host extension, `usage` for usage data, and `createEngineerRuntime`, which `initSim` calls last, where the runtime is built today, and only when there is a Race Engineer. Its type is the engineer module's own, so `plugin-runtime` passes it on unread. The camera catalog becomes an optional `cameraGroups` with the two functions the settings window calls.

5. **`Core.controller` goes.** It is iRacing's SDK controller, and every use of it moves into iRacing's package. Whether the sim is connected is read from `deck-core`'s `SimConnection`, which already says it.

6. **The replay's session subscriber is one of `subscribers`,** given the replay store when there is one. It sits between two of iRacing's today, so a separate call for it would move it.

### `ActionCatalog`

7. **It holds the registrations, the binding setting keys, and the migrations of two moments.** The ones `startServices` runs stay data (renames, swapped defaults, seeds), because neutral migrations run between them. The one the store-ready step runs is a function (`migrateLfeIntensityBindingKeys`). `beforeRegister(createLogger)` sets the replay busy mark's logger, in its present place between the mouse pointer and the press sounds.

### The optional parts

8. **`RaceEngineerModule`** holds what the phases take from the engineer and the radar today: the three apply calls and two listeners of `initAudio` with the gate sync it arms, the wiring, the two "is it on" readers, stopping playback, its previews and its snapshot section.

9. **Without it**, the voice pack and engineer phases don't run, and everything that reads `voicePacks` takes it as absent: the settings listener, the Property Inspector handler, the store-ready step, opening the settings window and the launch step. The settings window's voice pack commands are left out, as `switchProfile` is on a host without profiles. Usage data reports voice `none` and no callouts. The mixer still starts, because press sounds use it.

10. **Without a replay**, the replay store is not created and nothing subscribes to `replay.*`. The store and its bus subscriptions stay in `plugin-runtime`, since any sim with a replay would record the same things. `ReplayModule` only configures the engine.

11. **Press sounds and the audio session hold move to a new sim-neutral package, `@iracedeck/audio-feedback`**, with the volume levels, the volume tick and the two press-sound previews. They are in `iracing-actions` today, and a plugin without iRacing would otherwise lose them or load iRacing for them. Their names lose iRacing on the way: `onIRacingStarted` becomes `onSimStarted`, and so on. The settings window asks this package for a preview first, then the engineer.

### One visible change

12. **Two fields of the Telemetry Snapshot are renamed:** `sdkConnected` to `simConnected` and `iRacingActive` to `simRunning`. The file is for support and nothing reads it back. Everything else stays as it is.

### Holding the line

13. **Lint refuses these imports in `plugin-runtime`**, types and tests included: the four iRacing packages, `replay-engine`, `race-engineer-wiring`, `iracing-actions`, `iracing-runtime` and `audio-scenarios/pit-crew`. `audio-scenarios` itself stays allowed: its root loads no iRacing package, and it holds the scenario engine.

    `plugin-runtime` doesn't join `SIM_NEUTRAL_PACKAGES` yet, because that list forbids `audio-scenarios` as a whole. It gets a block of its own. `audio-feedback` joins the list.

14. **The runtime walk in `cross-package-reach.test.mjs` starts from `plugin-runtime` too**, so a package in between can't bring iRacing in unseen. It allows the root of `audio-scenarios` by its exact name and walks on through it; `/pit-crew` stays refused.

## Alternatives rejected

- **A sim chosen by a build flag or a setting.** One plugin that holds every sim would ship each sim's native add-on to everyone, and every action would have to work on every sim at once.
- **One `start()` on the sim.** It is simpler to read, but it would move startup calls across phases. The order is load-bearing and tested.
- **Empty stand-ins for the Race Engineer and the replay.** A stub has to be kept in step with the real one, and a settings page would offer what does nothing.
- **Leaving the action list in `plugin-runtime`.** Its one import loads `iracing-actions`, and with it every iRacing package.

## Order of the work

One pull request per step, each green on its own:

1. `audio-feedback`, a move without a change.
2. `SimModule`, the optional parts and `iracing-runtime`, which joins the packages `plugin-build` compiles from source; the phases take their parts from `product`. iRacing's order test moves with it.
3. The lint block, the walk, and the test with a fake sim.

## Out of scope

- Choosing single actions without loading the iRacing packages some of them still use. `iracing-actions` has one entry for all of them.
- Action IDs, the settings folder and default keys for each plugin.
- The window title in `iracing-native`, and a keyboard of its own.
- The Race Engineer's iRacing-shaped values (#714 leaves them).

## Testing

- The startup order test moves to `iracing-runtime`, because it names iRacing's calls, and `expectedOrder()` keeps every line in its place. A moved line there is a finding, not an update. The test also pins the order of the named subscribers, which all look the same in the list today.
- The recorder it uses is shared through a `plugin-runtime/testing` entry.
- A new test in `plugin-runtime` starts the runtime with a fake sim and neither optional part. It expects the actions registered, `connect()` last, and no call to the voice pack, engineer or replay factories.
- The same test with each optional part alone.
- The lint block and the walk each get a test that proves they refuse.
- By hand, once, on a deck with iRacing: keys draw and send, a callout speaks, a replay jump works, the settings window opens, and a Telemetry Snapshot has all its sections. Nothing should look different, apart from the two renamed fields.

## Sim boundary

`plugin-runtime` and `audio-feedback` are sim-neutral. `iracing-runtime` only puts iRacing's packages together: it makes no decision another sim would make the same way, and a phase's logic never moves into it.
