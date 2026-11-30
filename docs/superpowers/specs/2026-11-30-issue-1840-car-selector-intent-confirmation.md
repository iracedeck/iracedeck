# A Car Selector focus intent lives only until the grid shows

> **Issue:** [#1840](https://github.com/iracedeck/iracedeck/issues/1840) (item 4) · **Related:** [#790](https://github.com/iracedeck/iracedeck/issues/790), [#1806](https://github.com/iracedeck/iracedeck/issues/1806), [#736](https://github.com/iracedeck/iracedeck/issues/736), [#762](https://github.com/iracedeck/iracedeck/issues/762) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

#1840 collected five findings from #1806's last CodeRabbit run. #1839 fixed items 1, 2, 3 and 5; this spec covers item 4 only. Items 6 to 19, deferred to the issue in its comment of 2026-11-29, are not part of it.

A Focus Car (pick from grid) press, on a Camera Controls key or a Replay Control key, runs `pressFocusSelectCar` (`packages/iracing-actions/src/shared/car-picks.ts`). It sets the device's `{ action: "focus-camera" }` intent (`packages/iracing-actions/src/shared/car-select-intent.ts`, #790) and then awaits `requestProfileSwitch(deviceId, profile, 0)` (`packages/deck-core/src/profile-switcher.ts`). The intent is set first on purpose: the grid's first press must find it, and a test holds that ("arms the intent before it asks for the switch, so the grid's first press finds it").

If the switch never happens, the intent stays. The next time the user reaches the Car Selector by a path that does not clear it, its car keys focus the camera instead of setting the admin target. Two paths clear an intent today (#790): any Switch Profile press on the device, and a host-profile marker key reporting a profile other than the Car Selector. A failed switch leaves the user on the profile they were on, where no new marker reports. The paths that do not clear it are the settings window's Profiles pane and the Stream Deck app's own profile navigation.

The switch can fail in two ways the plugin sees differently:

- **Detectable.** `requestProfileSwitch` returns without sending when the press has no device id or no switcher is registered (before the Elgato extension's `start`, and always on Mirabox and Ulanzi, which have no profiles). The registered switcher's promise rejects when `sd.profiles.switchToProfile` fails to send. Today the first two resolve `undefined` like a success, so the caller cannot tell; the third propagates and skips nothing in `pressFocusSelectCar`, so the intent stays armed.
- **Silent.** `sd.profiles.switchToProfile` resolves once the message is sent. The Stream Deck app may then do nothing: it logs "Profile not found", or it shows its install prompt for a bundled profile that is not installed (the install path `profiles-and-devices.md` describes) and the user declines. The plugin is never told.

The PO decided to close both, each at its own layer.

## Decision

### 1. `requestProfileSwitch` says whether it sent

`requestProfileSwitch(deviceId, profile?, page?)` returns `Promise<boolean>`:

- `false` when there is no `deviceId` or no registered switcher. Both paths keep their debug log.
- `true` once the registered switcher's promise resolves, meaning the switch was sent to the host. It does not mean the host switched, and the doc comment says so.
- A rejected switcher promise still rejects. `requestProfileSwitch` does not catch it.

Rethrowing keeps every existing caller's error path as it is. The Elgato adapter's `switchToBundledProfile` logs a rejection in its own `.catch`, and the session-kind reactor (`session-profile-reactor.ts`) catches and logs per deck. Catching inside `requestProfileSwitch` would make both of those dead code and hide a send failure behind a plain `false`.

The history push (`recordProfileVisit`) stays where it is, before the send.

**What changes for the callers.** Each one below has been checked; none breaks at run time, and one needs a type-level change:

- `requestProfileSwitchBack` (deck-core) awaits it three times and keeps returning `Promise<void>`.
- Switch Profile's press (`switch-profile.ts`) and Race Admin's select-car admin switch (`race-admin.ts`) await it and ignore the value.
- The Elgato adapter's `switchToBundledProfile` calls it with `.catch` and ignores the value.
- `pressFocusSelectCar` reads the value (§2).
- **The one compile change:** `iracing-plugin-stream-deck/src/elgato-extension.ts` passes `(deviceId, profile, page) => requestProfileSwitch(deviceId, profile, page)` as the reactor's `switchProfile` dependency, which is typed `Promise<void>`. `Promise<boolean>` is not assignable to `Promise<void>` (TS2322, checked with the repo's `tsc`). The arrow gets a block body that awaits the call and returns nothing. The reactor's dependency type and its test fakes stay as they are.
- Test doubles: `car-picks.test.ts`'s `mockImplementationOnce(async () => { … })` must return `true` to type-check. The `vi.fn(async () => {})` factories in the action tests and `elgato-extension.test.ts` are untyped and still compile. Each should resolve `true` where a test relies on a sent switch, so a test cannot pass only because the double reads as a failure. `profile-switcher.test.ts`'s `.resolves.toBeUndefined()` becomes `.resolves.toBe(false)`.

**`ProfileSwitcher`'s JSDoc is corrected in this change** (`profile-switcher.ts`, the comment above the type). Its signature does not change. The comment says four things:

- the promise settles once the switch has been handed to the host;
- it rejects when the switch could not be handed over;
- it never means the host switched, because the Stream Deck app can still ignore the switch ("Profile not found") or wait on its install prompt;
- a host without profiles registers no switcher.

The existing sentences about omitting `profile` and the app's one-shot back-link stay.

**What does not change.** The `ProfileSwitcher` type that the Elgato extension registers stays `(deviceId, profile?, page?) => Promise<void>`. `IDeckPlatformAdapter.switchToProfile` and `SettingsHost` are not touched, their JSDoc included (see Out of scope). So no published contract in `code-review.md`'s `xhigh` row changes: `requestProfileSwitch` is a deck-core helper used inside the monorepo, not the adapter seam. If implementation finds it has to change `ProfileSwitcher` or `switchToProfile`, that is a published-contract change: stop and amend this spec first, and review it at `xhigh`.

### 2. `pressFocusSelectCar` drops the intent when the switch is not sent

The order stays the same: resolve the profile, arm the intent, then ask for the switch. Arming first is still what lets the grid's first press find the intent.

**A failed press drops only the intent it armed, and only while that intent is pending.** `setSelectIntent` returns the entry it stored. It is an opaque handle: callers compare it and never read it. The failure paths call `dropPendingSelectIntent(deviceId, armed)`, which deletes the device's entry only when it is that same entry and still pending, and cancels its timer. The press awaits the send, and two things can happen in that time that a plain `clearSelectIntent` would undo:

- **Another press re-arms the device.** A arms entry E1 and awaits its send. B arms E2. Then A's send rejects. A must not clear E2, which B's switch may already have confirmed or may still be waiting on.
- **The grid appears before the send settles.** The new page's `willAppear` confirms E1, and then the send rejects or resolves late with an error. The user is on the grid, so the confirmed intent must survive.

After the switch request:

- **`false`:** drop the armed entry as above, and warn: `Focus car selector not opened: no profile switch for device <id>`.
- **A throw:** drop the armed entry as above, then rethrow, so the rejection takes the path it takes today.
- **`true`:** leave the intent armed. §3 decides what happens to it next.

The `info` line "Focus car selector opened" moves after the `true` result, so it is logged only for a switch that was sent.

### 3. A sent switch must be confirmed by the grid appearing, within 30 seconds

Every `setSelectIntent` now arms the intent as **pending**. It becomes **confirmed** when a Car Selector car key appears on the same device. If no such key appears within `SELECT_INTENT_CONFIRM_MS` (30 000 ms), the intent is cleared.

**What "appears" means:** a `willAppear` of a Race Admin key whose settings parse to `mode: "select-car"`, on the same device. Device ids are normalised as the intent module already does (`undefined` → `""`), matching Race Admin's own grouping. `onDidReceiveSettings` never confirms. A visible key switched to select-car in the PI is a settings edit, not a profile arriving. Race Admin decides this at the top of `onWillAppear`, before `super.onWillAppear` and before any other `await`:

- It parses `ev.payload.settings` with its own `parseSettings`, which runs the viewed-car migration (`migrateUseViewedCarToDriverTarget`) before the schema parse. A legacy select-car key's mode is therefore read the way every other path in the action reads it.
- When that mode is `select-car`, it calls `confirmSelectIntent(ev.action.deviceId)`.

The appear itself is the evidence, whatever happens to the event afterwards, and a slow base appear cannot push the confirmation past the deadline.

**Why 30 seconds.** The window has to be longer than the slowest switch that does succeed, and short enough that an intent left by a silent failure is gone before the user is likely to reach the grid another way.

- **The shortest switch is fast.** On Elgato a switch is a profile load followed by the new page's `willAppear` burst. The repo has no measurement of how long that takes, so the hand test records it. The plugin's own timings, such as the 500 ms `SELECTOR_COUNT_SETTLE_MS` that waits out a page flip, treat a profile change as well under a second.
- **The slowest switch that succeeds goes through a human.** Switching is how a bundled profile gets installed (`profiles-and-devices.md`), so the first Focus Car press on a deck without the Car Selector shows the app's install prompt. If the user accepts and the app then shows the grid, the user's reading time is part of the latency. Whether the app goes on to the grid after an install is not established, since the Car Selector ships with `DontAutoSwitchWhenInstalled: true`. The hand test records it. If the app does not go on, the intent expires and nothing is lost: the user presses Focus Car again.
- **A long window costs little.** For a pending intent to reach the grid wrongly, the user has to get there inside the window by a path that does not clear it: the settings window's Profiles pane or the Stream Deck app's own navigation. A Switch Profile key, which is how the bundled layouts navigate, clears it. Within the window a manual entry is indistinguishable from a slow switch, and the grid focuses. This is the accepted residue.
- **Mirabox and Ulanzi never start the window.** They have no switcher, so §2's `false` clears the intent at once. Focus Car is Elgato-gated there anyway.

### 4. The timer lives in `car-select-intent.ts`

The intent module already owns the per-device state and the `_reset` hook. A timer kept anywhere else would need to share that state:

- Each entry is `{ intent, timer? }`. An entry with a timer is pending; one without is confirmed.
- **`setSelectIntent(deviceId, intent, logger)`** keeps its name. The logger is a required parameter, so every arming can log its expiry; the test callers that set an intent directly pass a stub logger.
  - It replaces any entry for the device, cancelling that entry's timer.
  - It starts a new `SELECT_INTENT_CONFIRM_MS` timer.
  - It returns the entry it stored, as the opaque handle §2 uses.
  - When the timer fires, it deletes the entry only if the map still holds that same entry, so a stale timer can never clear a later arming.
  - Then it logs `info` `Focus intent dropped: no Car Selector key appeared`, and a `debug` line with the device id and `SELECT_INTENT_CONFIRM_MS`. That is `logging.md`'s rule: the event at info, the detail at debug.
  - `pressFocusSelectCar` passes its own logger.
- **`confirmSelectIntent(deviceId)`** (new) cancels a pending entry's timer and keeps the intent. It does nothing to a confirmed entry and creates nothing when the device has no entry.
- **`dropPendingSelectIntent(deviceId, armed)`** (new) deletes the device's entry and cancels its timer only when the entry is `armed` and still pending (§2). Otherwise it does nothing.
- **`clearSelectIntent(deviceId)`** also cancels the timer. It stays unconditional: the #790 clears mean "whatever the device holds".
- **`_resetSelectIntents()`** cancels every timer before clearing the map, so no test leaves one running.
- `getSelectIntent` returns a pending intent as well as a confirmed one. The grid's first press only ever comes after an appear has confirmed it, and the highlight render reads it too.
- `SELECT_INTENT_CONFIRM_MS` is exported for the tests and marked `@internal`.

Pressing Focus Car again while pending re-arms the intent and restarts the window. Pressing it while confirmed (the user left the grid by a path that did not clear the intent) makes it pending again, and the new grid's appear confirms it.

### 5. The two #790 clears are unchanged and apply in both states

- **Any Switch Profile press** clears a pending or confirmed intent and cancels its timer. The selector's Back key is one of these.
- **A host-profile marker reporting a profile other than the Car Selector** clears it in either state. On a successful switch the Car Selector's own marker reports the Car Selector, so it does not clear. When the stored `focusSelectorProfile` names a profile that is not a grid (#1840 item 7), that profile's marker clears the intent at once if it has one; otherwise the timer does.
- A confirmed intent never expires. It lasts until one of these two clears, as it does today, so a user can stay on the grid for the whole session.

### 6. Review level and second read

`high`: ordinary domain code in deck-core and iracing-actions, with no published contract changed (§1). A second read applies, because the diff adds a **state machine**: an intent that is none, pending or confirmed, changed by the timer, appears, two clears and re-arming.

## Alternatives rejected

- **Arm the intent only after the switch resolves** (the issue's other wording). `switchToProfile` resolves when the message is sent, and the new page's `willAppear` can arrive and be pressed around that moment. This also breaks the guarantee the existing test holds, and still does nothing about a silent failure. Arming first does open a window while the send is awaited, in which another press can re-arm the device or the grid can confirm the intent. §2 closes it: a failure drops only the entry its own press armed, and only while that entry is pending.
- **Clear the device's intent on failure (`clearSelectIntent`).** It would clear another press's intent, or a confirmed one, as §2 shows.
- **Return `false` for a rejected send as well.** That would swallow a real send error and make the adapter's and the reactor's error logging dead code (§1).
- **Confirm on the Car Selector's host-profile marker instead of a select-car key.** A user's own grid, or a stored `focusSelectorProfile` naming one, may carry no marker. The select-car key is what a grid press needs, so it is the evidence that matters.
- **Confirm on `notifyProfileVisible` inside deck-core.** It would move a car-selector rule into the sim-neutral switcher, and it inherits the marker problem above.
- **A short window (2–5 s).** It would drop the intent during an accepted install prompt, so the grid's first press would set an admin target and switch to the Per Car profile: the exact misbehaviour this fixes, on a successful switch.
- **No window, only §1.** That leaves the silent failure, which is the common one on a deck where the profile was deleted or never installed.

## Out of scope

- #1840's items 6 to 19, item 7 included. This change makes item 7's stored non-grid profile harmless for the intent, but the dropdown still offers it.
- A confirmed intent left behind by app-side navigation away from the grid to a profile with no marker. This is the residual gap `profiles-and-devices.md` already names, and it is unchanged.
- **A Focus Car key placed on a profile that already shows select-car keys.** It is no bundled layout. A switch to the profile already on screen may fire no `willAppear`; that is not measured. If it fires none, the intent expires after 30 s while the user stands on the grid. Closing it would need a per-device registry of visible select-car keys.
- **A grid whose first page holds no select-car key.** Every named switch opens page 0 (#754), and every bundled selector has select-car keys there. Without one on page 0, no appear confirms the intent, so it expires.
- The history push `recordProfileVisit` that happens before a send which then rejects. The pre-existing gap: the profile stays on the Back stack.
- `requestProfileSwitchBack`'s return type, and any switch-success signal from the Stream Deck app, which the SDK does not offer.
- **A named follow-up, not blocking this one: `IDeckPlatformAdapter.switchToProfile`'s JSDoc** (`deck-core/src/types.ts`).
  - It lacks the sentence that resolving means the switch was sent, not that the host switched.
  - It says that omitting `profile` "returns to the device's default profile", which is stale. The app returns to the previous profile, and only after a plugin-pushed switch (`profile-switcher.ts`, #762).
  - It is a separate hygiene issue, reviewed at `xhigh` because it edits the adapter contract's text. It is proposed through the `file-issue` skill.
- Mirabox and Ulanzi, which have no profiles.

## Testing

Every timing case runs on a fake clock (`vi.useFakeTimers()`, advanced explicitly), per `testing.md`'s #1818 section. No case waits on a real timer.

- **`profile-switcher.test.ts` (deck-core):**
  - No switcher registered resolves `false`; the existing `.resolves.toBeUndefined()` becomes this.
  - A missing device id resolves `false` and does not call the switcher.
  - A registered switcher that resolves gives `true`.
  - A switcher that rejects makes `requestProfileSwitch` reject with that error.
  - The history tests still pass unchanged.
- **`car-select-intent.test.ts`:**
  - An armed intent is readable at once. It is still set at `SELECT_INTENT_CONFIRM_MS − 1` and cleared at `SELECT_INTENT_CONFIRM_MS`. The expiry logs the info line and a debug line with the device id and the window, through the given logger.
  - `dropPendingSelectIntent` drops its own pending entry. It leaves a different entry (re-armed) and its own entry once confirmed.
  - After `confirmSelectIntent`, advancing well past the window keeps it.
  - `confirmSelectIntent` on a device with no intent creates nothing, and on an already confirmed one changes nothing.
  - Confirming device A does not confirm device B: B expires and A stays.
  - Re-arming at 20 s restarts the window: set at 49 999 ms after the first arming, cleared at 50 000.
  - Clear, then re-arm: the first arming's timer firing does not clear the second (the same-entry check).
  - `clearSelectIntent` cancels the timer, and advancing past the window throws nothing and logs nothing.
  - `_resetSelectIntents` leaves no pending timer (`vi.getTimerCount()` is 0).
  - The four existing cases still pass.
- **`car-picks.test.ts`, `pressFocusSelectCar`:**
  - `requestProfileSwitch` resolving `false` clears the intent and warns.
  - Rejecting clears the intent and the press rejects with the same error.
  - Press A arms and its switch is held. Press B arms, then A's switch rejects. B's intent survives.
  - Press A arms and its switch is held. `confirmSelectIntent` runs (the grid appeared), then A's switch rejects. The intent survives and stays confirmed past the window.
  - The same two cases with A's switch resolving `false` instead of rejecting.
  - Resolving `true` leaves it armed (pending): set at once and cleared after the window when nothing confirms it.
  - The existing "arms the intent before it asks for the switch" test is kept; its double returns `true`.
  - The existing "no profile resolves" case still neither arms nor switches.
- **`race-admin.test.ts`:**
  - A select-car key's `willAppear` on the armed device confirms the intent, so it survives past the window.
  - A Race Admin key in another Mode does not confirm it.
  - A select-car key on another device does not confirm it.
  - A key changed into select-car by `onDidReceiveSettings` does not confirm it.
  - Each of these fails on the current code, where nothing expires. Each is checked to fail without the confirm call.
- **`switch-profile.test.ts`:**
  - A press clears a pending intent, and advancing past the window afterwards does not disturb a new intent armed in the meantime.
  - A non-selector marker clears a pending intent.
- **`elgato-extension.test.ts`:** the reactor's `switchProfile` still reaches `requestProfileSwitch` with the device, the manifest name and page 0.
- **Gate:** `pnpm typecheck` covers the `Promise<boolean>` change across the shell and the test doubles.

**By hand (Niklas, Stream Deck).**

1. **The leak is gone.**
   1. In the Stream Deck app, delete the installed Car Selector profile for the deck.
   2. Press a Focus Car (pick from grid) key, on Replay Control and once on Camera Controls. The app shows its install prompt (decline it) or does nothing.
   3. Wait more than 30 seconds.
   4. Open the Car Selector from the settings window's Profiles pane, which installs it if needed.
   5. Press a car. It sets the admin target and opens Race Admin Per Car. It does not focus the camera.
   6. The plugin log shows the info line `Focus intent dropped: no Car Selector key appeared`.
2. **The normal path is unchanged.** On a deck with the Car Selector installed, press Focus Car. Presses on the grid focus the camera and the watched car's key is highlighted. Stay on the grid for over a minute: presses still focus. Back returns to the profile you came from.
3. **The install path.** With the Car Selector not installed, press Focus Car and accept the prompt. Note whether the app goes on to the grid, and how long the whole thing took. If the grid shows within 30 seconds, its presses focus.
4. **How long a switch takes.** Note roughly how long a normal Focus Car press takes to show the grid. That is the measurement §3 says the repo lacks.

## Documentation to update

- `.claude/rules/profiles-and-devices.md`, the *Focus intent (#790)* paragraph:
  - Replay Control's Focus Car key arms the intent as well as Camera Controls' (since #1806; the paragraph still names Camera Controls alone).
  - An intent is pending until a select-car key appears on the device and expires after 30 s.
  - A switch that is not sent clears it.
  - The residual-gap sentence narrows to a confirmed intent.
- `packages/deck-core/CLAUDE.md`, the `profile-switcher.ts` entry: `requestProfileSwitch` resolves whether the switch was sent, not whether the host switched. The `ProfileSwitcher` JSDoc itself is corrected in code (§1).
- `packages/iracing-actions/CLAUDE.md`, the `car-select-intent.ts` entry: pending and confirmed, the confirmation by a select-car `willAppear`, and the 30 s window.
- A changelog fragment, `changelog.d/1840-car-selector-focus-intent.md`, under `Bug Fixes`: Camera Controls' Focus Car has shipped since #790, and Replay Control's since 3.10.0. For example: "After a **Focus Car (pick from grid)** press that could not open the Car Selector, opening the Car Selector some other way now selects a car again instead of focusing the camera on it." It links to the Replay Control page's Focus Car section.
- The website's Focus Car sections (`camera-focus.md`, `replay-control.md`): no change expected. They describe the working path, which is unchanged.
