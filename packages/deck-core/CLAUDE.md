# @iracedeck/deck-core

Platform-agnostic core interfaces, base classes, and utilities for deck device plugins. "Platform" here means the **deck-host ecosystem** (Elgato / Mirabox / Ulanzi): this package contains no deck-host-specific code — it defines the abstraction layer that the platform adapters implement. It is not an OS-abstraction boundary: iRaceDeck is Windows-only (iRacing is), and anything that needs the native addon stays injected from the plugin (`initializeKeyboard`, `initWindowFocus`, …).

It is also sim-neutral (#1351): the deck layer sees a simulator only through the `SimConnection` interface in `sim-connection.ts` and `@iracedeck/sim-contract`'s state source and commander (#714, both below), and everything iRacing-specific lives in `@iracedeck/deck-iracing`, which depends on this package and never the other way round. An ESLint `no-restricted-imports` rule on every package named in `SIM_NEUTRAL_PACKAGES` in `eslint.config.js` refuses the sim packages, and since #1662 every other workspace package not in that list, which would carry a sim in at one remove. Four tests hold it together:

- `scripts/deck-core-sim-boundary.test.mjs` proves the rule fires.
- `scripts/sim-boundary-coverage.test.mjs` fails on a package that is neither in the list, held by a sim block of its own, nor named sim-side with its reason.
- `scripts/cross-package-reach.test.mjs` walks what every source of every sim-neutral package loads at runtime, for what ESLint never sees: relative paths out of a package, dynamic imports, `.astro` and `.mdx` pages.
- `iracing-sdk` is not a dependency, so even a type-only import fails to resolve.

Spec: `docs/superpowers/specs/2026-10-07-issue-1351-deck-core-split-and-sim-seam.md`.

**What is not here.** #1351's five PRs moved everything but the deck abstraction to packages of their own. deck-core re-exports none of their names, so each is imported, and mocked in a test, from its own package (a `vi.mock("@iracedeck/deck-core")` cannot reach them); each has its own `CLAUDE.md`:

| Concern | Package |
| --- | --- |
| Setting-key names, value sets, the key map, `LogLocation`, deprecations | `@iracedeck/app-constants` (#1364) |
| `abortAfter`, `readCappedJson` | `@iracedeck/fetch-utils` (#1364) |
| Global settings, the store, migrations, PI warnings, first run, startup gates | `@iracedeck/settings` (#1365) |
| Voice packs: scanner, catalog, download, installer | `@iracedeck/voice-packs` (#1366) |
| The pack manifest and callout script schemas | `@iracedeck/callout-script` |
| The per-session replay store | `@iracedeck/replay-store` (#1367) |
| Watchdog, resource monitor, CPU profile capture | `@iracedeck/diagnostics` (#1367) |
| Version check, changelog feed, update check | `@iracedeck/app-updates` (#1367) |
| The settings window's server, guard and launcher | `@iracedeck/settings-window` (#1367) |

What deck-core still knows of voice packs is `plugin-config.ts`'s `getDevVoicePacksRoot()`, the development voice root (`.claude/rules/platform-feature-flags.md`).

Window focus — the Focus iRacing Window modes and where focus is asked for — is a convention across packages, documented in `.claude/rules/keyboard-shortcuts.md`.

## Package Contents

### Platform Abstraction (`types.ts`)

- `IDeckActionContext` — Handle to a single action instance: `id`, optional `deviceId?`/`deviceType?` (Elgato; profile switching, #736), `setImage`, `setTitle`, `setSettings`, `isKey`, optional `showAlert?()` (Elgato keys only), and for dials `isDial()`, `setFeedback`, `setFeedbackLayout`, `setTriggerDescription` (no-ops where there is no plugin-drawable touch strip). The dial's own screen goes through `dialCanvas()` (a `DialCanvasProfile`, or `null` where there is none) and `setDialCanvas(dataUri)` (#1013). Only `BaseAction` and the adapters call `setImage`, `setDialCanvas` or `setFeedback`: an action draws through `BaseAction`'s funnels (#1670), and `scripts/deck-image-funnel.test.mjs` fails on any other source that reaches for one.
- `IDeckEvent<T>` and variants (`IDeckKeyDownEvent`, `IDeckWillAppearEvent`, etc.) — Platform-neutral events. Each carries the optional `IDeckArrivalFields`, `isSuperseded?` (#1761) and `hasAppearanceEnded?` (#1824), its arrival's tokens (below): optional only so a hand-built event in a test need not carry them; the contract suite holds every adapter to passing both. Dial/touch variants: `IDeckDialRotateEvent` (signed `ticks`, and `pressed`, whether the dial button was held, the basis of push+turn), `IDeckDialDownEvent`, `IDeckDialUpEvent`, `IDeckTouchTapEvent` (`tapPos`, `hold`).
- `IDeckActionHandler<T>` — Interface for action lifecycle handlers (includes `onDialRotate`/`onDialDown`/`onDialUp`/`onTouchTap`), plus the optional synchronous `keyPressShape?(ev)` / `dialPressShape?(ev)` / `touchPressShape?(ev)` (#269), one per surface and each typed to its own event, that declare a press's `PressShape` for the press sounds (`press-sounds.ts` below).
- **The Property Inspector channel (#1864).** `IDeckActionContext.sendToPropertyInspector(payload)` and the optional `IDeckActionHandler.onSendToPlugin?`, which an adapter routes for a plain-object payload as `ContextEventOrder`'s `sendToPlugin` kind; a host with no PI route delivers none and its harness says `piMessages: "none"`. The contract is on the members' JSDoc and `registerAction`'s; design record `docs/superpowers/specs/2026-11-30-issue-1864-plugin-to-pi-channel.md`.
- `IDeckPlatformAdapter` — Interface that platform adapters implement. It extends `@iracedeck/settings`' `SettingsHost` (#1365), whose `onHostReady?` (#1056) is optional on purpose: only the WebSocket adapters can report a socket opening, and Elgato declares nothing rather than stubbing it. Its own members are mostly required, so a new adapter decides what it reports: `hostApplication` (#1678) is required although its value may be `undefined`, and an adapter that knows its host but not the version answers `version: null`, never a guess. Its `registerAction` carries a behavioural contract as well as a shape, stated in its JSDoc: the per-context order below (#1597), the arrival tokens on every event it builds (#1761), and `onKeyDown` / `onDialDown` / `onDialRotate` at an event's arrival, for a live context only.

### Per-context event order (`context-event-order.ts`, #1597)

No deck host serialises one context's events, and an action's `onWillAppear` is async: a `willDisappear` arriving while the appear awaits used to run inside it and leave the appear to subscribe a context that was gone. `ContextEventOrder` is the one place the ordering rules live, and its header has them in full. Each adapter creates one instance and routes every per-context host event of `registerAction` through `enqueue(context, kind, task)` **inside the host callback, before any await of its own**. The task builds the deck-core event and calls the handler when it runs, not when it arrives. One host event that is several handler calls is one task (Mirabox's knob press, `onDialDown` then `onDialUp`). Design record: `docs/superpowers/specs/2026-11-02-issue-1597-lifecycle-event-ordering.md`.

- **What waits for what.** The exclusive kinds (`willAppear`, `willDisappear`, `didReceiveSettings`, an adapter step `step:<name>`) wait for every earlier event of the context and hold every later one. The input kinds wait for earlier exclusive events only, never for earlier input, so two presses still run concurrently. A task with nothing ahead runs synchronously inside `enqueue`. The order sits outside `withPressSounds`, so a press that waits, waits with its sound, and an input that waited keeps the spacing it arrived with, or a hold measured between two inputs released together would read as about 0 ms.
- **Liveness is decided at arrival.** A context is live from the arrival of its `willAppear` to the arrival of its `willDisappear` (`isLive(context)`). Input, a settings change, a step or a second `willDisappear` for a context that is not live is dropped at arrival; events that arrived while it was live still run, in order. The broadcasts an adapter fires for window focus are gated on `isLive` at arrival, never on the host's own store.
- **A context that never appeared is dropped, on every host**, with a once-per-context warn line. No adapter synthesises an appear for it: no host hands over the context's settings with the input, and an appear with `{}` settings would let the first-appearance write wipe the key's stored settings. A disappeared context is never revived either, which would bring back the #1329 leak.
- **A host `willAppear` for a context that is already live is a settings change, on every host.** The adapter checks `isLive` at arrival and enqueues `didReceiveSettings` with that frame's settings instead.
- **The arrival tokens.** The order hands each task a `ContextEventArrival`: `isSuperseded()` (#1761) turns true once a later lifecycle event of the same context has arrived, and `hasAppearanceEnded()` (#1824) once a later `willAppear` or `willDisappear` has. **An adapter puts both on every event it builds through `arrivalEventFields(arrival)`**, input, step and synthetic handler calls included, because `BaseAction.updateSettings` reads them to park or drop a write.
- **A throw settles a task.** The events behind it run, and the promise `enqueue` returns still rejects with the handler's error. Await or catch the result: a discarded one never becomes an unhandled rejection, but its error then goes nowhere.
- **The bound.** A waiting event stops waiting for a task ahead of it once that task has been **running** `CONTEXT_EVENT_WAIT_LIMIT_MS` (10 s), measured from the task's own start. An abandoned task is warned once and never waited for again; nothing is cancelled, and it may still finish late.

**The action contract.** A lifecycle handler (`onWillAppear`, `onWillDisappear`, `onDidReceiveSettings`) never awaits another event of its own context (a settings echo, an input), because that event is queued behind it, so the await would stall the context until the limit. Whether a host sends the plugin a `didReceiveSettings` for the plugin's own `setSettings` differs between hosts, and nothing may depend on it either way (#1761). `.claude/rules/stream-deck-actions.md` carries the line for action authors.

### The ordering contract suite (`@iracedeck/deck-core/testing`, #1597)

The order holds only for an adapter that calls it, so it is checked. The `./testing` subpath (`src/testing.ts`) ships `CONTEXT_EVENT_ORDER_SCENARIOS`, a list of named rules each written as a plain async function over a harness that throws when the rule is broken, the arrival tokens and the PI channel included. Nothing in it imports `vitest`, and the main barrel carries none of the suite; `scripts/testing-entries-test-only.test.mjs` refuses an import of the subpath from any non-test source (#1375). The entry also re-exports, by relative path so a `vi.mock` of the barrel never reaches them, the REAL implementations a test elsewhere needs past that mock (the dial-gesture helpers, the throttle, the migration helpers and others; its header says why each is there).

An adapter's test wires it with one fresh harness per scenario, since a scenario leaves contexts live and handlers registered behind it:

```typescript
it.each(CONTEXT_EVENT_ORDER_SCENARIOS)("$name", ({ run }) => run(createHarness()));
```

The harness (`ContextEventOrderHarness`, its members documented on the type) names the host events this host sends and whether it routes the PI, and its `emit(event, context, payload?)` delivers one host event **synchronously** through the adapter's real dispatch and returns without awaiting what it started. Every drop check is preceded by a delivery check, so a harness whose `emit` reaches nothing fails rather than passing.

The suite's positive controls are `context-event-order-scenarios.test.ts`: it runs every scenario against reference adapters that each break one rule (`context-event-order-reference-adapters.test-support.ts`) and pins which of them it fails on, so a scenario edited into a no-op turns deck-core red. A new scenario gets a broken reference there.

`scripts/deck-adapter-order-contract.test.mjs` fails any adapter package (`packages/deck-adapter-*`, or a class implementing `IDeckPlatformAdapter`) whose tests do not run the suite, so a new deck host's adapter is red until they do. `scenario-harness/src/mock-platform-adapter.ts` is exempt by path, since its `registerAction` registers nothing.

### Encoder Touch-Strip Feedback (`feedback-types.ts`)

- `DeckFeedbackPayload` — Platform-neutral Stream Deck+ touch-strip feedback payload passed to `IDeckActionContext.setFeedback`, keyed by layout item `key`; values are primitive shorthands or partial item overrides (`DeckFeedbackBarItem` / `DeckFeedbackTextItem` / `DeckFeedbackPixmapItem`). Details + platform caveats in `.claude/rules/encoders-and-touchscreen.md`.

### Base Classes

- `BaseAction<T>` — Abstract base with SVG image management, the flag overlay, the disconnected look (#1599), the deprecation badge (#1813), the settings record and the title-template live watcher (#899). Implements `IDeckActionHandler<T>`; accepts a logger via its constructor. The rules for each part are on its members' JSDoc; what an action or a new look has to know:
  - **Key images pass one private funnel, `decorateKeyImage`**, whoever sends them, which draws the looks that apply in one pass: the disconnected look (`showsDisconnected`, `false` here), then the deprecation badge (`showsDeprecation`) last. A look that throws counts as `false` for itself alone. The flag frames are the one other `setImage` on a key.
  - **Dial screens have their own funnel (#1670)**, `setDialImage(action, image)`, which sends nothing where there is no dial canvas. For a live context it records the undecorated frame, and `refreshDialDecorations` re-sends that frame only when its decorations changed or a send of it failed, because the surfaces dedupe on render signatures that do not hold the look. It rests on the owning action calling `super.onWillAppear` / `super.onDidReceiveSettings` before its surface (`iracing-actions`' `dial-surface-base-coverage.test.ts` enforces it). `setDialNameCard(action, image)` sends the dial's name card only where `DIAL_NAME_CARD` says the profile has one, and is never decorated. Dial surfaces reach both through their `DialSurfaceHost`.
  - **Deprecations** are handed to every instance at registration by `plugin-runtime`'s `registerActions`; deck-core holds the mechanism, never the registry. They match the context's own raw settings, so two keys of one action on different modes decide independently.
  - **`getContextSettings(contextId)`** is the context's newest settings, unparsed: what the host last delivered or the plugin last wrote. Override `onDidReceiveSettings` with `super` FIRST, so an image drawn afterwards is decorated for the new settings and any parked write has been re-run.
  - **A plugin-side settings write goes through `updateSettings(ev, update)` (#1761), never `ev.action.setSettings({ ...ev.payload.settings, … })`**: a host stores a context's settings whole, and a PI change made while a handler awaits is queued behind it, so a write built from the event's snapshot reverts it. `update` gets the newest record and returns the whole new object, or `undefined` when the change is already there; it must be pure, since it may run again on newer settings. A write from an ended appearance is dropped (#1824).
  - **A write that only adds keys goes through `seedSettings(ev, seed, { fills? })` (#1794)**, which is held for the appearance and re-offered after each settings change, and refuses a result that changes or drops a stored value. The `addedWithVersion` stamp is one, and `firstAppearanceUpdate(ev)` adds an action's own first-appearance fields to it.
  - **A migration goes through `migrationUpdate(delivered, migrate)`** for `updateSettings`; a plugin write must never change `migrate`'s answer.
  - A dial surface writes through a `SettingsWriter` its action binds as `(update) => this.updateSettings(ev, update)`. A timer's write goes through the writer of the event that started it; a write with no originating event, such as a telemetry callback's, stays forbidden. `scripts/settings-write-funnel.test.mjs` refuses any `setSettings` use outside `context-settings.ts` and the adapters.
  - **Live titles (#899):** contexts whose title contains `{{`, those with a view aside, share one sim-connection subscription that re-resolves the template and re-runs the context's regenerate callback at up to 10 Hz, so any action that registers `setRegenerateCallback` gets them for free. A tick whose `activeFlags()` throws keeps the previous flag state.

  Design records: `docs/superpowers/specs/2026-11-28-issue-1761-settings-writes-against-newest.md`, `2026-11-30-issue-1824-ended-appearance-writes.md`, `2026-11-29-issue-1794-settings-writes-onto-newest.md`.
- **Effective settings for the PI (#1864).** `BaseAction.onSendToPlugin` answers a PI's `effectiveSettingsRequest` (`@iracedeck/app-constants`) from `protected effectiveSettings(contextId)` (`{}` by default), and `protected publishEffectiveSettings(ev)` pushes a change; both run through `EffectiveSettingsChannel` (`effective-settings-channel.ts`, on `./testing` only; the barrel has the hook's types), whose doc holds the rules. `withPressSounds`, `withWindowFocus` and usage-data's `withUsageCounting` forward `onSendToPlugin` unchanged.
- `ConnectionStateAwareAction<T>` — Extends `BaseAction` with the per-key disconnected look (#1599): shown while the setting is on, the sim is absent (`isSimAbsent()`) and `needsSim(settings)` is true. `needsSim` returns `true`; an action whose mode works without the sim overrides it, parsing the raw settings with its own schema (Pit Crew, Switch Profile, Audio Controls, Telemetry Control). It holds one presence listener while it has at least one live context and evaluates nothing per tick. There is no readiness state: one value per action instance shared by every key was the #1596 class of bug. It has no `sdkController` (#1351): an action that reads telemetry or session info directly extends `@iracedeck/deck-iracing`'s `SimIRacingAction` instead. Also home of `getConnectionStatus()` and the binding-dispatch delegates: `tapBinding` (resolves to whether the press went out, #962), `tapBindingSequence` (atomic multi-chord sequence, #818), `holdBinding`, `releaseBinding`, `isBindingMissing` (#612) and `isBindingKeyboardBound` (keyboard binding, not a SimHub role, #962).

### Sim Connection (`sim-connection.ts`)

- `SimConnection` — the deck layer's whole view of a simulator (#1351): `isConnected()`, `subscribe` / `unsubscribe`, `activeFlags()`, and `templateNamespaces` with `templateContext()`: the template variables the sim answers (#1736). Commands, telemetry and session info are deliberately not on it: the neutral state and commands are two seams of their own (next section), and what #714 has not reached yet stays in the sim's own deck package. **`subscribe` carries an isolation contract** (#1558), written in its TSDoc: a throw from `onTick` never reaches the caller and never stops another subscriber. A second sim's `deck-<sim>` honours it by delivering through `@iracedeck/logger`'s `createErrorBoundary` rather than its own try/catch.
- The singleton trio `initializeSimConnection` (throws on a second call) / `getSimConnection` / `isSimConnectionInitialized`, plus `_resetSimConnection` for tests. Before initialisation `getSimConnection()` returns a pending connection (never connected, no flags, no template variables) that queues subscriptions and replays them when the real one is installed, so a key that appears first loses nothing and callers need no `isSimConnectionInitialized()` check.
- **The debounced sim-presence signal (#1599):** `isSimAbsent()` and `onSimPresenceChange(listener) → unsubscribe`. It turns absent only after the sim's absent delay without a connection, and present at once. It is `false` at start, so a short SDK drop or a plugin started with the sim running never reads it absent, and a plugin started with the sim closed does after the delay. The delay is the sim's, passed to `initializeSimConnection(connection, { absentDelayMs, logger })`; `DEFAULT_SIM_ABSENT_DELAY_MS` (5 s) applies when none is.
- **The template refresh signal (#1736):** `subscribeTemplateRefresh(id, listener)` / `unsubscribeTemplateRefresh(id)`, for whatever shows template values. It fires on each sim tick and when a registered namespace changes, comes or goes, so a template over a namespace that lives without the sim updates while the sim is closed. One sim subscription serves every listener and goes with the last, and a listener that throws stops no other. A `fedBySim` namespace's change waits for the sim's tick of the same update, or a microtask when none comes, so one update is one refresh and a paused replay still gets one (#2147). It never fires at registration.
- The implementation is installed by the sim's deck package: `@iracedeck/deck-iracing`'s `initializeSDK` constructs `SimIRacingConnection` and initialises it. A second sim is a sibling `deck-<sim>`, chosen in `plugin-runtime`.
- `fake-sim-connection.test-support.ts` — `createFakeSimConnection()`, the one scriptable connection for tests (`state`, `subscribers`, `tick()`, `setVariables()`). Other packages take it from `./testing`; this package's own tests import it by relative path. Don't write a `SimConnection` literal in a test.

### Template variables (#1736)

The sim's variables and the deck layer's own meet here and nowhere else, so a title, a Telemetry Display and a Chat key can't disagree. The engine is `@iracedeck/template-engine`.

- `template-context.ts` — `getTemplateContext(simContext?)`, the combined context: build one per resolution and hold none across ticks. The argument replaces the sim's per-tick part, for text sent at a press. Each namespace is isolated: one that throws reads as absent and is reported once under `templateNamespace:<name>`. `resolveViewText(text, ird)` is a key view's own: it reads the `ird` names from the view's noted state, and says whether there was a source (the sim's context, or a namespace the text reads that is not fed by the sim) and whether the text has to be looked at again at every template refresh, which only an older name needs.
- `template-namespace-registry.ts` — `registerTemplateNamespace(name, { context, onChange?, fedBySim?, anyCase? })`, how the deck layer adds variables that are not the sim's. A name taken twice, by the sim or another registration, throws in either order. `fedBySim` marks one whose values come from the sim, so it does not count as a source of its own; `anyCase` makes its names match in any case. `ird` is the only one so far.
- `ird-namespace.ts` — the neutral state as variables (#2147), `{{ird.car.speed}}`, registered by `initializeSimState`. It names no field: `sim-contract`'s catalog and `stateValueText` do. `null` is a variable that is not there.

### Neutral state and commands (#714)

The deck's end of `@iracedeck/sim-contract`, whose `CLAUDE.md` has how an action moves onto it. The setup actions, Session Info, Telemetry Display, and Replay Control's and Chat's keys have moved; an action without a view draws and sends as before.

- `sim-state.ts` — the installed `SimStateSource`: `initializeSimState` (throws on a second call), `getSimState()` (`null` with no sim) and `onSimStateChange`, which waits for the source when a key appears before it.
- `sim-state-wrapper.ts` — `withSimState(handler)`, which puts the state on every event as `ird`. `plugin-runtime`'s `registerActions` makes it the innermost wrapper, so a press that waited for the sim's window gets the state of the moment its handler runs. Typed against every `IDeckActionHandler` member like the other wrappers.
- `intent-holds.ts` — `withHoldsEnded(handler)`, around `withSimState` in `registerActions`: what an action holds with `sendIntent(…, { press: "hold" })` ends when the key or dial is let go, when it leaves the screen and when the sim is gone for good (`onSimPresenceChange`, not a moment's drop), so no action releases an intent. `toggleTimedHold` is a hold of a set length: it runs from when the press went out, letting go doesn't end it, and the next press does. What `holdBinding` holds is still its action's to release.
- `sim-view.ts` — `SimKeyView` and `SimDialView`, what an action declares, and `SimViews`, the one check that decides for every key and dial whether to draw: nothing runs while the values the view read are the same; otherwise the view runs, at most ten times a second, the last change included; nothing is drawn when the view and the look come out the same, and an image that comes out the same is not sent. A key view's `texts` are texts of the user's own: `draw` gets them, and the title, with their templates filled in, and an `ird` value one of them reads counts as a value the view read (decision 27). New settings, a plugin-wide setting and a key that has just appeared always draw, and new settings clear what the action remembered, unless the view's `startingLocal` says what a key starts with.
- `noted-state.ts` — the reading copy of the state that a view gets. It notes every value read and refuses a read once the view has returned.
- `sim-commander.ts` — the installed `SimCommander` (`initializeSimCommander`, `getSimCommander`), `createRoutedCommander`, which every sim builds its own from (bindings go through the binding dispatcher, behind the sim's guard where it has one, asked for an unset binding too, and the rest through the sim's senders; the progress of a command is the sim's to tell), and `isAnyBindingMissing`, behind the warning on a key with a view.
- On the base classes: `keyView`, `dialView`, `simState()`, `getViewLocal`, `setViewLocal` and `getViewShown` (what the newest image was drawn from, for a press that must do what the key shows) on `BaseAction`, `sendIntent` on `ConnectionStateAwareAction`. A view's images pass the same funnels as any other, so the flag overlay, the disconnected look and the deprecation badge need nothing.

### Icon Assembly (re-exported from `@iracedeck/icon-composer`)

Pure icon assembly functions (assembleIcon, extractGraphicContent, generateTitleText, resolveBorderSettings, resolveGraphicSettings, resolveIconColors, etc.) have been moved to the standalone `@iracedeck/icon-composer` package (zero dependencies). They are re-exported from `deck-core` for backward compatibility — existing imports from `@iracedeck/deck-core` continue to work.

**Exception:** `resolveTitleSettings` is no longer a pure re-export (#899) — deck-core's `title-settings.ts` wraps icon-composer's pure function and template-resolves the user-entered `titleOverrides.titleText` through `resolveTitleTemplate` (`title-template.ts`). Always import it from `@iracedeck/deck-core`, never from `@iracedeck/icon-composer` directly, or titles lose template support.

deck-core adds global settings readers on top of the pure functions:

- `getGlobalTitleSettings()` — reads title defaults from global settings store
- `getGlobalBorderSettings()` — reads border defaults from global settings store
- `getGlobalGraphicSettings()` — reads graphic scale default from global settings store

### Shared Utilities

- `common-settings.ts` — `CommonSettings` Zod schema (windowFocus, flagsOverlay, colorOverrides, titleOverrides, borderOverrides, graphicOverrides). `windowFocus` is the per-key Focus iRacing window override (#1654): `WINDOW_FOCUS_OVERRIDES` (`global`, `focus`, `no-focus`) and `WindowFocusOverrideSchema` (`.default("global").catch("global")`, so a value from a newer build cannot fail the whole parse and reset the key)
- `migrate-legacy-action.ts` — `migrateLegacyActionToMode` settings-migration helper
- `keyboard-service.ts` — Keyboard singleton (`initializeKeyboard`, `getKeyboard`); sends by scan code only, through the three senders it is given (#1495), one unit at a time through one queue, a tap held on a timer so the main thread never waits (#1911), a Print Screen chord's modifiers down before and after its key (#2279). A tap, press, release or sequence it cannot build whole returns `false` and sends nothing: atomic or skipped, with no string-based fallback. Every path that presses a key calls `focusIRacingBeforeInput()` immediately before the first key goes down (#977), so a direct `getKeyboard()` caller needs no focus call of its own; `releaseKeyCombination` does not, since a keyup must never pull the window forward. It follows every Ctrl+Alt chord it completes with an Alt+F24 tap, which releases the lock iRacing's text input can fall into after one (#1508, `.claude/rules/keyboard-shortcuts.md`)
- `clipboard-service.ts` — Clipboard singleton with injected writer (`initializeClipboard`, `getClipboard`); mirrors the keyboard-service DI pattern
- `simhub-service.ts` — SimHub Control Mapper singleton (`initializeSimHub`, `getSimHub`) plus the reachability API (`isSimHubReachable`, `onSimHubReachabilityChange`)
- `icon-template.ts` — SVG template rendering and color resolution (delegates to `@iracedeck/icon-composer`)
- `title-template.ts` — User-entered title template resolution (#899): `titleHasTemplate` (the cheap `{{` gate) and `resolveTitleTemplate`, which resolves over `getTemplateContext()`
- `icon-update-throttle.ts` — `IconUpdateThrottle`, the per-context 10 Hz throttle + trailing-edge coalescer for telemetry-driven `setKeyImage` bursts (#493)
- `overlay-utils.ts` — re-exports `@iracedeck/icon-composer`'s data-URI helpers under their deck-core import path
- `key-binding-utils.ts` — Key binding parsing and formatting
- `comm-descriptor.ts` — The #612 per-mode `CommDescriptor` types + `keybind*` helpers, used by iracing-actions' `*-commands.ts` and `describe-commands.ts` (`keybindAnyKeys`: one bound key is enough, #1463)
- `dial-canvas.ts` — The dial-screen profiles (#1013), a description of hardware that knows no sim and no host: `DialCanvasProfile`, `SD_PLUS_STRIP_CANVAS` (200×100), `STREAM_DOCK_KNOB_CANVAS` (176×112), `DIAL_CANVAS_KEY` (the pixmap key every Elgato dial layout uses), and two exhaustive records, `DIAL_NAME_CARD` (whether a profile has a name card apart from its live screen) and `CORNER_BADGE_SCALE` (the corner badge's TOTAL scale, never multiplied by the canvas fit, #1813), so a new profile fails to compile until it says. Adapters decide which profile a context has; renderers branch on `id`, never on the platform. `toDeviceImage` (`rasterizer-service.ts`) takes a square size or a `{ width, height }` target
- `press-sounds.ts` — Press sounds (#269): `withPressSounds(handler)`, the one wrapper `plugin-runtime`'s `registerActions` puts around every registered handler, plus `initPressSounds({ play, logger? })` and `getPressSoundMode()`. An action never plays a press sound; it declares the shape (`PressShape` in `types.ts`), and the wrapper owns the timing per context id. A missing shape member takes its path's default: `tap` on a key and touch, `release` on a dial, which plays the tap sound when the dial is let go within the 500 ms long-press threshold and nothing after a longer hold. A `release` is classified by `classifyDialRelease`, so the wrapper and the dial surfaces cannot drift. Nothing the wrapper does may break a press. It is typed against every `IDeckActionHandler` member, so a member added there fails to compile until it is forwarded. Spec: `docs/superpowers/specs/2026-10-28-issue-269-press-sounds.md`.
- `dial-gesture.ts` — Shared dial-gesture convention: `classifyDialRelease` (release-time press classifier, `DIAL_LONG_PRESS_THRESHOLD_MS`) plus `resolvePairedAction` / `DirectionalPair` (Push+Turn pair dispatch); see `.claude/rules/encoders-and-touchscreen.md`
- `keyboard-types.ts` — Keyboard type definitions
- `scan-code-map.ts` — PS/2 scan code mapping. `canSendByScanCode` is the one test of whether a binding can be sent: the binding dispatcher reads every other keyboard binding as unbound (#1495), and the keyboard service refuses exactly the same ones
- `device-profiles.ts` — Canonical Stream Deck device + profile reference (#736, #753, #790) and the device-suffixed profile-name helpers; details in `.claude/rules/profiles-and-devices.md` (Elgato-only)
- `profile-switcher.ts` — Profile-switch singleton (#736): `requestProfileSwitch`, `requestProfileSwitchBack`, `notifyProfileVisible`, `getCurrentProfile`; the layer above the adapters' `switchToProfile`, a safe no-op where unregistered (non-Elgato). `requestProfileSwitch` resolves `false` when it sends nothing and `true` once the switch was handed to the host, never that the host switched (#1840)

- `window-focus-service.ts` — Window focus singleton (#930). `plugin-runtime`'s `registerActions` injects the focuser and `deck-iracing`'s two iRacing checks, so deck-core never imports `@iracedeck/iracing-native`, which loads the native addon as a module side effect. `FocusResult` is therefore a hand-kept **mirror** of the native enum, held by `packages/plugin-runtime/src/phases/focus-result.test.ts`. The modes and where focus is asked for are in `.claude/rules/keyboard-shortcuts.md`; the entry points:
  - `focusIRacingForPress(override)` at a key down, dial down or dial rotation, reached through `withWindowFocus`; `focusIRacingBeforeInput()` immediately before every native key press and chat send, never before a release. Both skip the ask on an elevation mismatch (#976) and for a cooldown after a timeout.
  - A press runs inside `runInWindowFocusScope`, which carries the key's own `windowFocus` override (#1654) to the keystrokes it sends.
  - `focusIRacingNow()` (#926) is unconditional, even under `never`, for action code where focusing IS the pressed action.
- `window-focus-wrapper.ts` — `withWindowFocus(handler)` (#1654), which `plugin-runtime`'s `registerActions` puts around every registered handler, **outside** `withPressSounds`: the focus can block for up to a second, and inside it that would count against the dial long-press threshold. Typed against every `IDeckActionHandler` member like `withPressSounds`. A focus failure is swallowed. Spec: `docs/superpowers/specs/2026-11-08-issue-1654-per-key-window-focus.md`.
- `mouse-pointer-service.ts` — Mouse pointer singleton (#926), deliberately a sibling of the focus service rather than part of it. Same injected-delegate shape and the same hand-kept native mirror, guarded by `plugin-runtime`'s `src/phases/pointer-move-result.test.ts`. Composing the two (focus, then move) is feature policy and lives in `@iracedeck/iracing-actions`' `shared/mouse-to-sim.ts`. The two `DEFAULT_POINTER_*_FRACTION` constants are the no-argument fallback; the target callers pass comes from `resolveSimPointerTarget` in `@iracedeck/app-constants` (#1029).

## Build

```bash
pnpm build  # tsc → dist/
```

Pure TypeScript library, no Rollup needed. Outputs ESM with declarations.

## Dependencies

- `@iracedeck/app-constants` — Shared setting keys and value sets (zero-dependency, #1364), and `LogLocation`, which `IDeckPlatformAdapter` names (#1367)
- `@iracedeck/settings` — Global settings, the settings store, PI warnings and the startup gates, and the `SettingsHost` that `IDeckPlatformAdapter` extends (#1365)
- `@iracedeck/sim-contract` — The neutral state, the intents and their types (#714)
- `@iracedeck/icon-composer` — Pure icon assembly functions (zero-dependency)
- `@iracedeck/logger` — For `ILogger` interface
- `zod` — For settings schemas

No native module: the keyboard's scan-code senders, window focus and the mouse pointer are injected by `plugin-runtime` over `@iracedeck/iracing-native`, which deck-core never imports.
