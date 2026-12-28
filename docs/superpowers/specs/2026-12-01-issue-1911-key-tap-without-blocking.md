# A key tap holds its key on a JS timer, through one keyboard queue

> **Issue:** [#1911](https://github.com/iracedeck/iracedeck/issues/1911) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Sim boundary

None: `KeyboardService` in `deck-core` and the native key functions know no sim. Track Order's count is iRacing's camera order and stays in `iracing-actions`.

A bug, but the fix changes the shape of every keystroke iRaceDeck sends, so it gets a spec. The issue carries the report; this records how a tap holds a key without blocking the main thread, and why that way.

## The code this changes

Read on `master` at `338961097`:

- **Four native keyboard exports** in `packages/iracing-native/src/addon.cc`: `SendScanKeys` (every scan code down, `Sleep(100)`, every one up in reverse), `SendScanKeyDown` and `SendScanKeyUp` (no sleep), and `SendScanKeySequence`, which at `holdMs = 0` emits every event of every chord in one `SendInput` batch and at `holdMs > 0` presses, `Sleep(holdMs)` (clamped to 50 ms) and releases chord by chord. All four run on the JS main thread.
- **One caller of each**, `KeyboardService` in `packages/deck-core/src/keyboard-service.ts`, wired by `plugin-runtime`'s `initInput` with four injected senders. A tap calls `focusIRacingBeforeInput()` then the tap sender; a Ctrl+Alt chord (a tap, the release of a held one, a sequence containing one) is followed by an Alt+F24 tap through the same tap sender (#1508).
- **The focus step reads a per-key scope** (#1654): `focusIRacingBeforeInput()` consults an `AsyncLocalStorage` set by `withWindowFocus` for the press. `keyboard-shortcuts.md` already says a queue added on a keystroke path must bind its callbacks (`AsyncResource.bind`) or the key's choice is lost.
- **The only `holdMs` in use is 0** (`BLACK_BOX_SEQUENCE_HOLD_MS`); the native held path is unused.
- **Replay Control's Track Order** (`replay-control-track-order-mode.ts`) taps once per rotate event whatever its `ticks`, through the engine's camera-switch waiter (`requestCameraSwitch`, #1467), which holds one switch for the whole plugin behind a position jump and lets a later request replace it.

## Decision

### 1. A tap is a down, a JS timer and an up

`sendKeyCombination` presses with the presser (`sendScanKeyDown`), waits `TAP_HOLD_MS` on a `setTimeout`, and releases with the releaser (`sendScanKeyUp`). `TAP_HOLD_MS` is 100, today's native hold, in `keyboard-service.ts`: the hold's length is not what this issue changes, and 100 ms is the shape verified in iRacing (#1508, and the chat pipeline's Enter, #581/#589, where a zero-duration press was dropped under load). The wait is a `setTimeout`, never `node:timers/promises`, so the suite drives it on Vitest's fake clock (`testing.md`, #1818).

A busy event loop can stretch a hold past 100 ms. That is harmless: injected input never auto-repeats, so a longer hold is still one press. No gap is added between one tap's up and the next tap's down; consecutive taps leave back to back as two blocking `sendScanKeys` calls did.

The promise each method returns settles when its unit (below) has finished, not when it was queued: a tap's after its up and any Alt+F24 follow-up, a press's after its down, a release's after its up and any follow-up, a sequence's after its batch and any follow-up. `true` still means the press went out; a failure after it (the up, the follow-up) is logged and does not turn the result false, as a SimHub tap whose stop fails still reports `true`. Callers already tolerate a tap that yields, because any binding may be a SimHub role, whose tap is two HTTP requests.

### 2. One FIFO queue for the keyboard, and every emit is a unit

`KeyboardService` owns one queue, and everything it sends goes through it as a **unit**: a tap, a press, a release and a sequence, each with its focus step and its Alt+F24 follow-up inside it. Units run one at a time in the order they were asked for; the next starts only when the one before has settled, whether it succeeded or threw, by the pattern the dispatcher's SimHub role queue uses (`inRoleOrder`, #1693: an async wrapper so a synchronous throw still settles the tail). Nothing the service sends can land inside another unit, so two taps' downs and ups never interleave, a hold's press never lands while a tap's Shift is down and turns its key into Shift+key, and a sequence's batch never runs under another tap's modifiers.

One queue for the keyboard, not one per key: the OS has one keyboard state, and modifiers are part of it, so taps of different keys are not independent. The queue keeps exactly today's ordering (with a blocking tap, nothing else could run until it ended) and removes only the stall. SimHub keeps its own per-role queue; the two never wait for each other.

The queue has no length cap and drops nothing: every unit in it is a press someone made. A source that can produce a burst bounds itself where it knows what the burst means (Track Order, §7).

### 3. The focus step runs at the head of each unit, in the press's scope

A unit that presses anything (a tap, a press, a sequence) calls `focusIRacingBeforeInput()` when the unit starts, immediately before its first down: #977's rule ("immediately before each native emit") kept. A release never focuses, and neither does an Alt+F24 follow-up. Each unit's function is wrapped with `AsyncResource.bind` when it is queued, so the focus step reads the per-key `windowFocus` scope of the press that asked for it (#1654) even when the unit starts after that press's handler has returned.

Focusing when the unit is queued instead was rejected: a tap queued behind others would bring iRacing forward up to a few hundred milliseconds before its key goes down, leaving room for another window to take the foreground first, and it would focus for a unit that is later abandoned.

### 4. Sequences: the batch stays native, the held path moves to JS

- **`holdMs = 0`** is unchanged natively: one `SendInput` batch, no sleep. It becomes one unit (focus, batch, then the Alt+F24 follow-up when a chord is Ctrl+Alt), so the atomicity #818 needs now also holds against our own other sends.
- **`holdMs > 0`** is implemented in the keyboard service, inside the sequence's one unit: per chord, down, a `holdMs` timer, up. The native held path, its `Sleep` and `kMaxSequenceHoldMs` are removed, and the native `sendScanKeySequence` takes only the chords. The service clamps `holdMs` to `[0, 50]` as the native code did (`MAX_SEQUENCE_HOLD_MS`): no longer to cap a stall, but because the only use of a hold is surviving a frame or two, and a bad value must not hold a key for seconds. The lever stays for a target that samples keyboard state per frame; iRacing does not need it.
- **The Ctrl+Alt lock release** (#1508) is one more tap inside the unit of the chord it follows: down, `TAP_HOLD_MS`, up, never focusing, after the chord's up or the batch. It still follows every Ctrl+Alt chord the service completes, and it can no longer be separated from its chord by another send. Its failure still never changes the chord's result.

### 5. A key still down when the plugin stops

The keyboard service records every scan code it has pressed and not released, as a count per code (a modifier shared by a hold and a tap is counted twice), from the presser and the releaser, holds included. A synchronous `releaseAll()` sends one up for every code still counted, in reverse order of first press, outside the queue, with no focus step and no Alt+F24 follow-up, and clears the record. `plugin-runtime`'s `initInput` registers it on `process.on("exit")`, beside the phases' `flushSync` hooks. An up that throws during normal running leaves its code counted, so the exit hook tries again.

Node emits `exit` on `process.exit`, an empty event loop, an uncaught exception and an unhandled rejection (all four checked on Node 24.21.0 on 2026-12-01, the last two with a sync write in the listener). It cannot help when the process is ended from outside (a host's `TerminateProcess`) or by a native crash: no code runs then. There a key stays down for the moment it was down, exactly as today, when a kill during `Sleep(100)` or during a held look key left it down; the user's own press of that key clears it.

Releasing at the next start was rejected: the new process does not know which keys the old one held, and releasing modifiers blindly would release a key the user is holding.

### 6. The native surface and the macOS mock

- **`sendScanKeys` is removed** from `addon.cc`, `IRacingNative` and `IRacingNativeMock`, and `initializeKeyboard` loses its first sender (`ScanKeySender`): a tap is the presser and the releaser. Keeping a native tap nobody calls would invite the stall back. No keyboard export then sleeps on the main thread.
- **`sendScanKeySequence` takes only the chords** (§4).
- **The mock stays a set of no-ops that log.** The hold, the queue, the focus step and the exit release all live in the keyboard service above the native seam, so on macOS, and in every test, the same code runs as on Windows; the mock needs no timing of its own.

### 7. Track Order: one car per detent, bounded

Replay Control's Track Order goes back to one tap per detent, which only the stall prevented:

- **A turn asks for `|ticks|` steps** in its direction (clockwise: Next Car).
- **Steps not yet tapped are one signed count for the whole plugin**, as the waiter is one for the whole plugin: a turn adds its ticks, a turn the other way cancels steps not yet sent, and the count is clamped to `±MAX_PENDING_TRACK_ORDER_STEPS` (5, about half a second of taps at `TAP_HOLD_MS`, tuned in the hand test). A fast spin therefore ends with the camera at most five cars behind the dial, instead of moving for seconds after the dial stops, and other keys never wait behind a long Track Order backlog.
- **One step is one camera switch.** A single drain at a time asks the waiter for each step in turn, taps one car, then re-reads the count, so at most one Track Order tap sits in the keyboard queue and other keys go between steps. A jump that starts between steps holds the rest, as it holds a single tap today. A turn that finds a drain running only adds to the count.
- **The waiter's rules stand.** Behind a position jump the waiting switch is the drain, and a later turn's request replaces it with the same drain, so the turns made during a jump add up (clamped) rather than the last one winning. When the waiter replaces Track Order's waiting switch with another switch (a camera key, a dial gesture) or drops it (the jump ceiling, the dial off screen, the replay left), the count is zeroed, so no later turn sends steps owed to an earlier one. A step whose tap returns `false` zeroes it too.

This revises one point of the #801 design (`2026-10-12-issue-801-replay-control-dial-stepping.md`, one tap per event) and, for Track Order only, the "a later turn moves the camera by one car" consequence of #1467's waiter; neither spec is edited, since both shipped.

## Alternatives rejected

- **A native worker thread per tap** (an `AsyncWorker`, as the chat send does), sleeping off the main thread behind a native mutex. A `std::mutex` is not FIFO, so two taps could swap order; a hold's press and release, which stay synchronous, would not be ordered against them; the focus step and its per-key scope live in JS; each tap would occupy one of libuv's four pool threads for 100 ms; and a worker mid-sleep at exit leaves its keys down with nothing in JS knowing. It would also need native mutex and lifetime code the mock cannot exercise.
- **A dedicated native input thread with its own queue.** The most precise holds, but it moves ordering, focus and shutdown into C++, needs a thread-safe function back to JS for every completion, and the precision it buys does not matter: a hold that runs long is still one press.
- **A queue per key or per binding.** Modifiers are shared OS state (§2).
- **Keeping the native `sendScanKeys` beside the new path**, or the native held sequence path: two implementations of a hold, one of them the stall.
- **A cap on the keyboard queue.** It would drop a press someone made, chosen by position rather than meaning; Track Order bounds its own burst instead.
- **Track Order staying at one tap per event**, or scaling by `ticks` with no bound: the first keeps the limitation the stall forced; the second queues seconds of taps behind a fast spin and makes every other key wait behind them.

## Contracts that change

All internal to the repository; no settings, manifest or event-bus contract changes.

- `@iracedeck/iracing-native`: `sendScanKeys` removed; `sendScanKeySequence(chords)` loses `holdMs`.
- `@iracedeck/deck-core`: `initializeKeyboard(logger, presser, releaser, sequenceSender)`; `ScanKeySender` removed; `ScanKeySequenceSender` takes only the chords; `IKeyboardService` promises settle when the unit has finished (§1); a `releaseAll()` for the exit hook.
- `plugin-runtime`'s `initInput`: the new `initializeKeyboard` call and the `exit` registration.

## Affected artifacts

`addon.cc`, `iracing-native/src/index.ts` and `mock-impl.ts` with their tests; `keyboard-service.ts` and `keyboard-service.test.ts`; `plugin-runtime/src/phases/input.ts` and the recorder test that names `sendScanKeys`; `replay-control-track-order-mode.ts` and its tests; `.claude/rules/keyboard-shortcuts.md` (the Plugin Setup snippet, the "~200 ms" and "100 ms tap" wording, the Alt+F24 paragraph) and `plugin-structure.md` where it names the senders; `iracing-native/CLAUDE.md` (the keyboard functions); the Replay Control page's Track Order section, which promises one car per turn however fast you spin; and one changelog fragment for keys feeling more responsive and Track Order following the dial, with no timings in its text. All three plugins take it through the shared runtime.

## Out of scope

- **The window focus's own wait.** `focusIRacingWindow` still polls for up to a second on the main thread when the window refuses focus; #976's elevation gate and the timeout cooldown bound it, and moving it is a separate change.
- **The chat send.** It already runs on a libuv worker; whether its `SendInput` calls should join the keyboard queue is not this issue.
- **Cars by Number and Cars by Position, and Camera Controls' dial.** They switch with camera broadcasts whose target is worked out from telemetry, or are kept at one step per event by their own decisions (#884, #1840 item 6); the stall was not what held them back.
- **A held combination and a tap sharing a modifier** (a tap's Shift up releasing a held Shift): it happens today and does not change.
- **The hold's length.** `TAP_HOLD_MS` stays 100; shortening it is a measurement for another day.

## Testing

- **Unit, `keyboard-service.test.ts`, on fake timers:**
  - a tap presses, returns to the event loop with the key down, and releases after `TAP_HOLD_MS`; its promise settles after the up;
  - two taps asked for back to back emit down, up, down, up, never down, down; a press and a release queued behind a tap wait for its up; a sequence queued behind a tap waits too;
  - a unit whose presser or releaser throws settles, logs, and lets the next unit run;
  - the focus step runs once per pressing unit, at its start, after the previous unit's up, never for a release or a follow-up, and reads the `windowFocus` scope of the press that queued it (a `no-focus` press queued behind a `global` one focuses nothing);
  - a Ctrl+Alt tap, release and sequence each carry their Alt+F24 inside the unit, with nothing between chord and follow-up even when another tap was asked for in the meantime;
  - `holdMs > 0` presses and releases chord by chord on the timer, and is clamped; `holdMs = 0` is one sequence call;
  - `releaseAll()` releases exactly the codes still down (a tap mid-hold, a held combination, a code whose up threw), in reverse order of first press, without focusing, and releases nothing twice;
  - every existing skip case keeps sending and focusing nothing.
- **Unit, elsewhere:** `initInput` registers the exit release; `IRacingNative` and the mock no longer have `sendScanKeys`, and pass only chords to `sendScanKeySequence`; Track Order: `|ticks|` steps, netting, the clamp, one tap in flight at a time, the drain re-asking the waiter per step, and the count zeroed on a replaced or dropped switch and on a failed tap.
- **Agent-verifiable:** `pnpm build` (the native rebuild included), `typecheck`, `lint`, `format`, `test`.
- **Manual, in iRacing, by the maintainer** (Stream Deck; the Mirabox knob for Track Order):
  - Track Order in a replay: one detent moves one car; three detents turned quickly move three; a fast long spin stops within about half a second of the dial and no more than five cars on; a spin back cancels steps not yet made; a turn during a marker jump moves the camera after it lands, by the detents turned during it.
  - Responsiveness: while a Track Order spin or a run of black-box taps is under way, other keys and the dial's strip keep updating, and a second key pressed meanwhile still works.
  - Regressions: a Black Box key (no flash of the priming box), a Ctrl+Alt binding followed by Tire Service (tires selected) and a chat macro (#1508), Look Left held and released while another key is tapped, Race Admin's Type in Chat paste, and the focus modes Always, When required and Never with a per-key No focus key.
  - Stop: with Look Left held, quit the Stream Deck app; record whether the look returns (the `exit` path ran) or stays until the key is pressed (the host ended the process from outside).
