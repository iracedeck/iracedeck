---
paths:
  - "packages/iracing-native/**"
  - "packages/deck-core/src/keyboard-service*"
  - "packages/deck-core/src/binding-dispatcher*"
  - "packages/deck-core/src/window-focus-service*"
  - "packages/deck-core/src/mouse-pointer*"
  - "packages/iracing-actions/src/actions/**"
  - "packages/iracing-plugin-*/src/**"
  - "packages/plugin-runtime/src/phases/**"
  - "packages/iracing-runtime/src/sim.ts"
  - "docs/keyboard-shortcuts.md"
---

# Keyboard Shortcuts & Hotkey Actions

## SDK-First Principle

**ALWAYS prefer iRacing SDK commands over keyboard shortcuts** when both options exist:
- SDK commands are more reliable (no key binding mismatches)
- SDK commands work regardless of user's iRacing key configuration
- Check `docs/keyboard-shortcuts.md` "Available via SDK" column before implementing

Only use keyboard shortcuts when:
- The feature has no SDK support (e.g., black box selection, camera controls)
- The SDK command doesn't provide the needed functionality

## Elevation / Administrator mismatch

Keyboard injection and SDK broadcasts both require the plugin to run at the **same Windows integrity level as iRacing**. If iRacing runs as Administrator and the plugin does not, UIPI silently drops every outbound command (input *and* broadcast) while telemetry keeps working — there is no error to catch. The native `getElevationStatus()` probe (see `iracing-native/CLAUDE.md`) detects this; every plugin runs it once per connection via `@iracedeck/deck-iracing`'s `createElevationCheckSubscriber` and posts a PI warning banner via `setWarning` (issue #610). Both outcomes are logged at the default log level — warn on a mismatch, info on a pass — so a support log always shows whether the check ran and what it found (issue #902); the raw status detail stays at debug. Never gate or disable an action on it. Its one other reader is the implicit window focus: the subscriber keeps the current connection's verdict (cleared on disconnect and when the probe throws), and while it says mismatch the two gated focus sites skip the native call, because `SetForegroundWindow` across the mismatch always times out — a full second of the JS thread — and a focus that did transfer would not help, since UIPI drops input sent to the higher-integrity window (#976). The skip logs at info once per episode, so a support log shows focus being withheld. Mouse to Sim (`focusIRacingNow()`) is not gated and still pays that cost: there the press is the focus. Advise users to run Stream Deck and iRacing at matching elevation.

`getElevationStatus` is a native export, so the native↔TS↔mock mirror still applies (`addon.cc` → `iracing-native/src/index.ts` → `src/mock-impl.ts`), but it is **not** a keyboard function — steps 3–4 of the keyboard Cross-Package Sync (keyboard-service, `initializeKeyboard`) do not apply to it.

## Reference
`docs/keyboard-shortcuts.md` is the authoritative source for iRacing keyboard defaults and SDK availability.

## Key Binding Architecture

**Key bindings are ALWAYS configured via Property Inspector**, not hardcoded in action code:
- Users must be able to customize key bindings to match their iRacing configuration
- Defaults are set in the PI HTML via the `default` attribute
- The action code reads whatever binding the user has configured

## Property Inspector Setup

Always include both script files for key binding support:
```html
<script src="sdpi-components.js"></script>
<script src="pi-components.js"></script>
```

Use the `ird-key-binding` component:
```html
<sdpi-item label="Key Binding">
  <ird-key-binding setting="keyBinding" default="F1"></ird-key-binding>
</sdpi-item>
```

## Key Binding Values

The `ird-key-binding` component stores a binding in global settings as a JSON string. Its shape is `KeyBindingValueSchema` in `@iracedeck/settings` — `type` (`"keyboard"`, defaulted), `key`, `modifiers`, `code` (the `KeyboardEvent.code` of the physical key, e.g. `"Quote"`) and `displayKey` — beside `SimHubBindingValueSchema` for a SimHub role. Read one with deck-core's `parseBinding` (both kinds) or `parseKeyBinding` (keyboard only), never with a schema of your own: a local `z.object` without `code` strips it, and the binding then reads as unbound.

**A cleared binding is `""`, and it stays cleared (#967).** The field's Clear button saves `""`, which every reader takes as not set, and the field saves its default only over a binding that was never stored (`undefined`). So never treat the two alike, and never seed or migrate over `""`, with one exception: the one-time restore of a default the old field stored as `""` (#2279, `_unreadableBindingDefaultsRestored` in `global-settings.md`). Default saves the same string as that first save. Both buttons are always shown and disabled when they would do nothing.

**A keyboard binding the keyboard service cannot send is unbound (#1495).** Keys go out by scan code only, built from `code` and the modifiers, so a binding with no `code` (or an empty one), a `code` the scan-code map does not hold (`"F13"`, `"CapsLock"`, a typo) or a modifier other than `ctrl`, `shift` or `alt` (`"Ctrl"`, `"meta"`) can never be sent: the binding dispatcher reports it not configured (`isConfigured`, `isKeyboardBound` and `isReady` all false), sends nothing and warns that it must be re-recorded, so the action shows the #612 missing-binding warning; the PI's status line (`binding-status.ts`) and the black-box caveat (`black-box-caveat.ts`) read it as unset too. The test is one predicate per side, so neither can drift from what is sent: deck-core's `canSendByScanCode` (`scan-code-map.ts`), over the same lookups the keyboard service builds the scan codes with, and the PI's `canSendByScanCode` (`pi-components`' `key-binding-utils.ts`), which checks `code` against app-constants' `KEY_CODE_MAP` and the modifiers against `MODIFIERS`, since the PI cannot import deck-core — `scan-code-map.test.ts` pins that the scan-code map holds exactly those codes and modifiers. Only a settings file from before scan-code input (`e1c35ef01`), or one edited by hand, holds such a binding; the recorder writes only mapped codes and the three modifiers. The fix is for the user to re-record it — `code` is never filled in from the key name, and the schema keeps `code` optional and `modifiers` any strings because it is a published settings contract.

## Executing Bindings (Preferred Pattern)

Actions that extend `ConnectionStateAwareAction` use the binding dispatch delegates.
These route to keyboard or SimHub automatically based on the binding type configured in global settings.

```typescript
// Tap (one-shot press + release)
await this.tapBinding("blackBoxLapTiming");

// Hold: pressed until the key is let go, which the plugin sees to
await this.holdBinding(ev.action.id, "lookDirectionLeft");
```

A SimHub tap is two HTTP requests (start, then stop), so the dispatcher runs every start and stop of one role in order (#1693): a tap's pair is one unit, a hold's start and a release's stop join the same queue, and a second press of the role waits for the first to finish rather than landing between its requests, which Control Mapper would merge into one long press. Other roles and keyboard bindings are never held by it.

### When to use hold vs tap
- **Tap** (`tapBinding`): one-shot actions (toggle, cycle, select)
- **Hold** (`holdBinding`, or an intent with `press: "hold"`): what lasts as long as the key is down (look direction, push-to-talk, camera moves)

### No binding declaration

An action declares nothing about the bindings it uses; one on the neutral contract (#714) names its commands in its view's `needs`. The binding type never decides whether a key looks disconnected — a SimHub-bound mode needs the sim like any other — and the #612 missing-binding warning is computed per key with `isBindingMissing(<that key's binding key(s)>)` (`stream-deck-actions.md`).

### Holding a key

A hold ends by itself (`intent-holds.ts`): when the key or dial is let go, when it leaves the screen and when the sim is gone. An action only starts it, with `sendIntent(…, { press: "hold" })`, or `holdBinding` for a binding only one sim has; an action on `CommandAction` names its held modes in `key.isHeld`.

- **What the sim keeps doing while its key is down is held, not tapped** (#2097): a camera move, a look direction. One key down is enough; no repeats.
- **A hold lasts at least `minHoldMs`** where its route or its `holdBinding` call says so, counted from when the press went out, so a quick press does what a tap does. The rest of that time passes in the keyboard's queue, as a tap's does, so the next key never goes out with its modifier. Ask for at most 100: a hold let go before its press went out is a tap, which lasts that long.
- **Two held keys can share a modifier**: a key goes up with the last press that holds it. Any other key pressed meanwhile still arrives with that modifier, as on a keyboard, but for one that would then close or leave the sim (`SYSTEM_KEYS`, such as Alt+F4): it is not sent.

### Reference implementations
- Tap action with global key bindings: `packages/iracing-actions/src/actions/black-box-selector/black-box-selector.ts`
- Cycle action with global key bindings: `packages/iracing-actions/src/actions/splits-delta-cycle/splits-delta-cycle.ts`
- Long-press (key hold): `packages/iracing-actions/src/actions/look-direction/look-direction.ts`

## One queue, and no hold on the main thread (#1911)

A tap is the native press, a `TAP_HOLD_MS` (100 ms) timer and the native release. Modifiers are one shared state, so **one FIFO queue** runs every tap, press, release and sequence as a unit, its focus step and Alt+F24 inside. A Print Screen chord keeps its modifiers down 100 ms before and after the key (`PRINT_SCREEN_MODIFIER_MS`, #2279): Windows reports only that key's release, and iRacing missed modifiers that went up with it.

- **A promise settles when its unit has finished**: awaiting a tap waits for its release. `true` means the press went out; what fails afterwards is only logged.
- **A press may wait its turn.** Time a hold from when `holdBinding` resolves, not from the key-down, and mark it as under way before (`runAutoHold`). One released before its turn is tapped.
- **What opens the chat or types past the service awaits `waitForQueuedKeys()` first**, or the taps still waiting land in the chat box.
- **Ask for all of a turn's taps at once** (`tapTimes`): a loop awaiting each lets a later press in between. A source that must ask one by one bounds itself and drops the rest at a newer press (`track-order-steps.ts`).
- **Never add a native function that sleeps**: it stalls every key, dial and callout.
- `releaseAll()` runs on `process.on("exit")`; a process ended from outside leaves a held key down.

## Alt+F24 after a Ctrl+Alt chord (#1508)

iRacing's text input can lock after a Ctrl+Alt chord: the chat box still opens, but nothing typed into it is pasted or submitted, iRaceDeck's Ctrl+V and Enter and the driver's own keys alike, so every chat macro fails silently while the SDK half of the same press works (Tire Service clears the tires and never selects them). Only an Alt+key chord releases it. Why is not known; it also happened without the Alt tap the focuser sent before #1738. So the keyboard service follows **every Ctrl+Alt chord it completes** with an **Alt+F24** tap: a tap, the release of a held combination (not its press), and a sequence containing one (one tap after the batch). F24 (scan code 0x76) is a key no ordinary keyboard has, so the chord does nothing else; a user whose macro software reacts to F24 is the accepted cost. The follow-up is the same 100 ms scan-code tap as any other (skipped without a presser and a releaser), runs inside the queue unit of its chord so no other send lands between them (#1911), or of the release that lets go of a Ctrl another key still held (#2097), never focuses, and never changes the result of the chord it follows. Keep it in the keyboard service: an action or the binding dispatcher would miss the direct `getKeyboard()` callers. Releasing modifiers first or waiting after a focus switch did not help. Spec: `docs/superpowers/specs/2026-10-27-issue-1508-ctrl-alt-lock-release.md`.

## Atomic key sequences — `sendKeySequence` / `tapSequence` (#818)

Some iRacing interactions need two *different* keys pressed back to back with no observable intermediate state. Showing a specific black box is the canonical case: telemetry never reports which box is open and a black-box hotkey is a **toggle**, so the only way to guarantee the target box ends up visible is to press a different box first and then the target. Two ordinary `tapBinding` calls take ~200 ms (each holds its key for 100 ms) and visibly flash the priming box.

`getKeyboard().sendKeySequence(combinations, holdMs?)` and its binding-aware wrapper `getBindingDispatcher().tapSequence(settingKeys, holdMs?)` send the whole sequence in a single native `SendInput` batch (with a `holdMs` above 0, chord by chord on a timer, clamped to 50 ms; nothing uses one today). Both **return `false` and send nothing** rather than degrading, when any key is unbound, is a SimHub role, lacks a scan-code mapping, or (without a hold) is a Print Screen chord with modifiers, whose timing one batch has no room for (#2279) — a non-atomic sequence would reintroduce the very flicker the API exists to remove. Callers treat `false` as "skip", and surface it in the PI rather than failing silently.

Actions reach it through `this.tapBindingSequence(settingKeys, holdMs?)`. The iRacing policy (which box to prime with, and the `holdMs` tuning constant) lives in `packages/iracing-actions/src/shared/black-box.ts`, not in `deck-core`.

That policy also owns the one non-atomic path (#962), and it chooses the path up front from the bindings rather than by reading `tapSequence`'s `false`. The prime matches the target's binding kind first: a keyboard target prefers a keyboard-bound prime (so both can batch), a SimHub target a SimHub-bound one (faster), and either falls back to the other kind. When the target and the prime are both keyboard-bound it calls `tapSequence`, and a `false` there stays a skip — a keyboard-only setup never falls back to separate taps, so #818's no-flash guarantee holds. When a SimHub role is involved it sends a serialized `tap(prime)` then `tap(target)`, pressing the target only if the prime went out, since a lone target press would toggle an already-shown box off. Before pressing anything it checks `isSimHubReachable()` and skips while SimHub is offline, so no press waits out an HTTP timeout and a keyboard prime never toggles a box the SimHub target cannot follow. Every `showBlackBox` call is queued behind the previous one. `tapSequence` itself still refuses, never degrades.

## Direct Keyboard Access (Plugin-Level Only)

Direct `getKeyboard()` calls are reserved for plugin initialization code and infrastructure,
**not** for action implementations. Actions must use `tapBinding`/`holdBinding`.

```typescript
import { getKeyboard, type KeyboardKey, type KeyboardModifier, type KeyCombination } from "@iracedeck/deck-core";

await getKeyboard().sendKeyCombination(combination);       // tap
await getKeyboard().pressKeyCombination(combination);      // hold
await getKeyboard().releaseKeyCombination(combination);    // release
await getKeyboard().sendKeySequence([comboA, comboB]);     // atomic multi-chord sequence (#818)
```

A direct send focuses iRacing exactly like any other keystroke: since #977 the four sends above go through `focusIRacingBeforeInput()` on their way out (`releaseKeyCombination` does not). So a caller must never add its own `focusIRacingBeforeInput()` — the service owns it, and a second call only asks the native focuser again for a window it has just focused.

## Plugin Setup for Keyboard Support

Keyboard support is wired once for all three plugins by `@iracedeck/plugin-runtime` (#1349): `initInput` (`src/phases/input.ts`) creates the keyboard over the product's `SimInput` (#2293), which `iracing-runtime`'s `createInput` (`src/sim.ts`) builds over `IRacingNative`, and `registerActions` (`src/phases/register-actions.ts`) sets up window focus before the first action registers and wraps every action for it. What it must keep doing:
1. Import `initializeKeyboard`, `initWindowFocus`, `withWindowFocus`, and `initMousePointer` from `@iracedeck/deck-core` (the window focus service moved there in #930 and the mouse pointer service arrived in #926; both delegates are injected, so deck-core never imports `@iracedeck/iracing-native`)
2. Call `initializeKeyboard()` before registering actions
3. Call `initWindowFocus()` to set up window focusing — passing the sim's `process.isRunning` as its third argument (#1176; the app monitor's `isIRacingActive`) and `process.hasElevationMismatch` as its fourth (#1351), see below — and `initMousePointer()` for mouse-pointer placement
4. Register every action wrapped as `withWindowFocus(withPressSounds(handler))` — the host's extras too, and in that order: the focus is synchronous and can block for up to a second on a timeout, and `withPressSounds` stamps the press's start and arms its long-press timer before it calls the handler, so a focus inside it would count against the 500 ms dial long-press threshold and turn a tap into a long press. No focus listener goes on the adapter (#1654): it receives no event, so it cannot see the key's own setting

```typescript
// plugin-runtime/src/phases/input.ts — initInput(core); `adapter` is core.adapter
import {
  initializeKeyboard,
  initMousePointer,
  initWindowFocus,
  withPressSounds,
  withWindowFocus,
} from "@iracedeck/deck-core";

const input = core.sim.createInput(); // iRacing's: iracing-runtime/src/sim.ts, over IRacingNative

const keyboard = initializeKeyboard(
  adapter.createLogger("Keyboard"),
  (scanCodes) => input.sendKeyDown(scanCodes),         // press
  (scanCodes) => input.sendKeyUp(scanCodes),           // release; a tap is both, held on a timer (#1911)
  (chords) => input.sendKeySequence(chords),           // atomic multi-chord sequence (#818)
);
process.on("exit", () => keyboard.releaseAll());       // lets up every key still down (#1911)

// plugin-runtime/src/phases/register-actions.ts — registerActions(core, actions, input, usage)
// isRunning picks warn vs debug for a missing window; hasElevationMismatch
// skips a focus that cannot succeed (#976). Both injected, never imported inside
// deck-core, which imports no sim package (#1176, #1351).
initWindowFocus(
  adapter.createLogger("WindowFocus"),
  () => input.focusWindow(),
  core.sim.process.isRunning,
  core.sim.process.hasElevationMismatch,
);

// Mouse pointer placement for the View Adjustment Mouse to Sim mode (#926)
initMousePointer(adapter.createLogger("MousePointer"), (x, y) => input.movePointer(x, y));

// Every action, wrapped: the press-time focus and the per-key scope (#1654),
// outside the press sounds, so a focus that blocks comes before they stamp the press
for (const action of [...actions.registrations, ...(core.host.extension?.extraActions ?? [])]) {
  adapter.registerAction(
    action.uuid,
    withWindowFocus(withPressSounds(action.create(adapter.createLogger(action.scope)))),
  );
}
```

`focusIRacingWindow` is a three-value **mode** since #977 — `always` (default), `required`, `never` — read through `getGlobalSettings().focusIRacingWindow` (the schema folds the pre-#977 boolean in: `true` → `always`, `false` → `never`). Two call sites serve it, both in `window-focus-service.ts`. `focusIRacingIfEnabled()` is the press-time site, reached through `withWindowFocus` (`window-focus-wrapper.ts`) at every key down, dial down and dial rotation, before the handler, and runs under `always` only. `focusIRacingBeforeInput()` is the keystroke site and runs under `always` and `required`. The **keyboard service** is what calls it, immediately before each keystroke's first key goes down, when its unit of the queue starts (#1911) — in `sendKeyCombination`, `pressKeyCombination` and `sendKeySequence`, after every check that would send nothing has returned. So a send abandoned for a missing sender or an unmappable key focuses nothing, and `releaseKeyCombination` never focuses at all, since the press it pairs with has already brought the window forward. That layer rather than the binding dispatcher is deliberate: a SimHub role never reaches the keyboard service (the dispatcher hands it to SimHub over TCP, so it can never focus), while the two actions that bypass the dispatcher and call `getKeyboard()` directly — Race Admin's Ctrl+V paste into the chat box and Car Control's Escape — are covered without knowing it. `ChatCommand.sendMessage` calls it through the `beforeKeystrokes` hook `createSDK` accepts (`iracing-sdk` cannot import deck-core, so `deck-iracing`'s `initializeSDK` injects it, behind `waitForQueuedKeys()`; `macro()` and the other chat broadcasts take no hook), and the Chat action's **Open Chat** and **Reply** modes call it themselves before their broadcast — those open a prompt for the driver to type into, so the sim has to be in front even though the action sends no key of its own. Under `always` a keybind press therefore asks twice, the second returning `AlreadyFocused` — that second ask is what covers Stream Deck+ touch-strip gestures (#978) without an `onTouchTap` on `IDeckPlatformAdapter`. The comms catalog (#612) is deliberately not consulted. Since #930 the default is on, so the press-time site runs on essentially every press — hence two logging rules: a `WindowNotFound` result logs at `warn` only when `isIRacingActive()` says iRacing is running and at `debug` otherwise (the injected check, see `plugin-structure.md`; one that throws reads as not running), and `FocusTimedOut` warns once per episode then drops to `debug` until a focus succeeds (its usual cause, an elevation mismatch, makes *every* press time out). A timed-out ask also costs the native focuser's full ~1 s wait, so after one both sites skip the native call for `FOCUS_TIMEOUT_COOLDOWN_MS` (2000 ms): without that cooldown the doubled ask under `always` would stall a press for two seconds rather than one, for as long as the cause lasts. Ahead of the cooldown, both sites skip outright while the injected elevation check (`deck-iracing`'s `hasElevationMismatch`, `initWindowFocus`'s fourth argument, #1351) says the probe found a mismatch (#976); the cooldown is what still covers a mismatch the probe has not answered for and any other window that refuses focus. Both sites gate on `isSettingsStoreReady()`, **not** `isGlobalSettingsInitialized()`: the latter flips true before the settings store has loaded, while the cache is still schema defaults — which say `always` — so it would override an explicit `never` during startup. Note what focusing does and doesn't fix: keystrokes (keybind and chat actions) go to the focused window, but pure SDK broadcasts use `SendNotifyMessage(HWND_BROADCAST, …)` and arrive regardless of focus — those fail only on an integrity-level mismatch, which is what the elevation probe above covers.

**A key's own `windowFocus` overrides the mode for that key (#1654).** It is a `CommonSettings` field (`global` default, `focus`, `no-focus`). `withWindowFocus` reads it from each event's settings through `readWindowFocusOverride` (anything unreadable is `global`), runs every press member (`onKeyDown`, `onKeyUp`, `onDialDown`, `onDialUp`, `onDialRotate`, `onTouchTap`) inside `runInWindowFocusScope(value, …)`, an `AsyncLocalStorage`, and at a key down, dial down or dial rotation first makes the press-time decision inside that scope through `focusIRacingForPress()` — `global` → `focusIRacingIfEnabled()`, `focus` → `focusIRacingForKey()`, `no-focus` → nothing; a touch tap never focuses at press time (#978). `focusIRacingBeforeInput()` reads that scope first: `no-focus` returns, `focus` asks through `focusIRacingForKey()`, `global` or no scope (a keystroke not started by a press) falls through to the mode. So the key's choice reaches the keyboard service, the direct `getKeyboard()` callers and the chat hook with no signature carrying it, and follows awaits, promise chains and timers the handler starts (hold-to-repeat); a callback handed to a queue that something outside the press drains later runs in that queue's context, not the press's, unless the queue binds it (`AsyncResource.bind`), as the keyboard service's queue (#1911) and the camera-switch waiter do; one added later must bind or the key's choice is lost. Never pass the choice down a call chain, and never add a focus listener to the adapter. `focusIRacingForKey()` skips the mode and the `isSettingsStoreReady()` gate — the key's stored value is the decision — but keeps the elevation gate and the cooldown. Each per-key debug line is logged where the key changes the outcome, at most once per handler call (the scope is a fresh object per call carrying the value and two logged flags; a key's down and up are separate calls, so each may log): `Focus skipped for this key (per-key setting)` for `no-focus` at press time under `always` and at a keystroke under `always` or `required`, `Focus requested by this key's setting` for `focus` at press time under any other mode and at a keystroke under `never` or before the settings store has loaded.

Action code where focusing IS the pressed action calls `focusIRacingNow()` instead (#926) — the View Adjustment **Mouse to Sim** mode is the only consumer today. It shares the same result handling and logging but skips ALL FOUR gates: the mode (it focuses even under `never`), the `isSettingsStoreReady()` startup gate, the elevation-mismatch gate and the post-timeout cooldown all exist to keep the *implicit* before-every-action focus from surprising anyone or stalling the plugin, and there is nothing implicit about pressing that key. Pointer placement is a separate service (`initMousePointer` / `movePointerToSim`), never gated on the focus setting for the same reason.

## Global Key Bindings (Shared Across Actions)

When key bindings should be shared across all instances of an action type (e.g., black box hotkeys), use global settings instead of per-action settings:

### Property Inspector Setup
```html
<!-- Add 'global' attribute to store in global settings -->
<ird-key-binding setting="blackBoxLapTiming" default="F1" global></ird-key-binding>
```

### Plugin Setup
```typescript
// plugin-runtime: the store is built in initSettings (src/phases/settings/settings-store.ts) and
// initGlobalSettings runs in startServices (src/phases/start-services.ts) —
// MUST pass adapter + settings store, and run BEFORE startPlugin's connect()
import { getPluginPlatform, getPluginVersion } from "@iracedeck/deck-core";
import {
  createFileSettingsStore,
  createSettingsFileRejectionReporter,
  initGlobalSettings,
  resolveSettingsStorePath,
} from "@iracedeck/settings";

const settingsStore = createFileSettingsStore({
  path: resolveSettingsStorePath({ platform: getPluginPlatform(), env: process.env }),
  logger: adapter.createLogger("SettingsStore"),
  onRejected: createSettingsFileRejectionReporter(), // the rejected-file banner (#1036)
});

initGlobalSettings(adapter, adapter.createLogger("GlobalSettings"), settingsStore, {
  // Lets a migration a previous version gave up on be re-asked once (#1047).
  pluginVersion: getPluginVersion(),
});
adapter.connect();
```

### Executing Global Key Bindings

Use the binding dispatch delegates from `ConnectionStateAwareAction`:

```typescript
// Execute (routes to keyboard or SimHub automatically)
await this.tapBinding("blackBoxLapTiming");
```

### Logging Key Bindings

Use the shared `formatKeyBinding` utility for human-readable log output:

```typescript
import { formatKeyBinding, parseBinding } from "@iracedeck/deck-core";

const binding = parseBinding(globalSettings["blackBoxLapTiming"]);
if (binding && !isSimHubBinding(binding)) {
  this.logger.debug(`Key combination: ${formatKeyBinding(binding)}`);
  // Output: "Key combination: Ctrl+Shift+F1" or "Key combination: F3"
}
```

## Reference Implementations
- Binding dispatch (tap): `packages/iracing-actions/src/actions/black-box-selector/black-box-selector.ts`
- Binding dispatch (cycle): `packages/iracing-actions/src/actions/splits-delta-cycle/splits-delta-cycle.ts`
- Binding dispatch (hold): `packages/iracing-actions/src/actions/look-direction/look-direction.ts`
- Binding dispatcher service: `packages/deck-core/src/binding-dispatcher.ts`

## Do NOT Use
- Hardcoded key mappings in action code
- Direct `getKeyboard()` calls in actions (use `tapBinding`/`holdBinding` instead)

## Cross-Package Sync

When modifying keyboard functionality, changes must be synchronized across all layers:

1. **Native addon** (`iracing-native/src/addon.cc`) — C++ implementation + register in `Init()`
2. **TS wrapper** (`iracing-native/src/index.ts`) — must mirror every native export
3. **Keyboard service** (`deck-core/src/keyboard-service.ts`) — callback types, `IKeyboardService` interface, `KeyboardService` implementation, `initializeKeyboard()` signature
4. **Plugin init** (`plugin-runtime`'s `initInput`, `src/phases/input.ts` — one place for all three plugins) — `initializeKeyboard()` call must pass all callbacks
5. **Tests** (`packages/deck-core/src/keyboard-service.test.ts`) — must cover all paths: the scan-code send, and the skip (`false`, nothing sent, nothing focused) for a missing sender, a missing or empty `code`, an unmappable one and an unknown modifier, on taps, presses, releases and sequences alike
6. **Rules** (`.claude/rules/keyboard-shortcuts.md`, `.claude/rules/plugin-structure.md`) — must reflect the current API
7. **Package CLAUDE.md** (`iracing-native/CLAUDE.md`) — must document all native keyboard functions
