# A held camera key keeps moving the camera

> **Issue:** [#2097](https://github.com/iracedeck/iracedeck/issues/2097) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## What the user gets

Holding a Camera Editor Adjustments or View Adjustment key on the deck does what holding iRacing's own shortcut does: the camera keeps moving until the key is let go. A quick press still makes the same small adjustment as today. Dials work as before.

There is no new setting. Nobody chose the single tap, and a short press still gives it.

## What was tried

Niklas held a Look Direction key bound to the Latitude + shortcut in a replay on 2026-12-29, and it worked: one key down, with no repeats, keeps the camera moving. Look Direction already holds its key this way. The other modes have not been tried. They are in the hand test.

## Decisions

### 1. Key down on press, key up on release

`onKeyDown` calls `holdBinding` and `onKeyUp` calls `releaseBinding`, as Look Direction does. This covers every mode with a direction:

- **Camera Editor Adjustments:** Latitude, Longitude, Altitude, Yaw, Pitch, FOV Zoom, Key Step, Vanish X, Vanish Y, Blimp Radius, Blimp Velocity, Mic Gain, F-number, Focus Depth.
- **View Adjustment:** FOV, Horizon, Driver Height, UI Size.

Auto Set Mic Gain, Recenter VR and Mouse to Sim do one thing once and stay as they are.

All modes with a direction hold, including those that may step rather than move, such as Key Step. iRacing decides what a held key does, and a mode that steps once per key down still steps once per press, as today. If the hand test finds a mode where a held keyboard key does more than ours, this spec is amended for that mode.

A SimHub role is held the same way, through the same two calls.

### 2. A press lasts at least 100 ms

A tap today holds the key for 100 ms. A finger can be quicker, and the camera would then move even less than it does now. So `holdBinding` takes an optional minimum time, and these two actions pass 100 ms. A release that comes sooner waits for the rest of it.

- The time counts from when the key went down, not from the press on the deck.
- The wait is a timer in the binding dispatcher. It never occupies the keyboard queue of #1911, so other keys are not held up.
- It applies to keyboard bindings only. A SimHub tap has no such time today.
- Look Direction, Push to Talk and the other holds pass no minimum and don't change.

### 3. The base class ends every hold

`ConnectionStateAwareAction` releases what a key or dial holds when it leaves the screen and when the sim goes away. An action only has to release on key up. This is the "a hold always ends" rule of #714 (decision 12), which #2144 lists as a task. Whichever of the two issues is built first builds it, and the other uses it.

It covers all actions that hold a binding, not only these two. The sim counts as gone after about 5 seconds without a connection, the same signal the disconnected look uses, and the key is released whether or not that look is on.

### 4. Two held keys can share a modifier

Yaw + is `Ctrl+D` and Pitch + is `Ctrl+W`, and holding both to pan diagonally is a natural thing to do. Today, letting go of one also lifts Ctrl for the other. The remaining `D` is Latitude +, so the camera would start sliding sideways (read from the code and the default bindings, not tried in iRacing).

#1911 gives the keyboard service a count of how many presses hold each key down. A release uses it: the key up goes out only when no other press still holds that key. #1911 left a shared modifier out of its scope; with camera keys that hold, it becomes an ordinary case.

The other half can't be fixed. While Ctrl is down for one key, any other key reaches iRacing as Ctrl plus that key, exactly as on a keyboard. The two action pages get a line about it.

### 5. When the plugin stops

#1911 decides this for the keyboard: every key still down is released when the plugin exits. A plugin that is killed can't do it, and the key stays down until it is pressed again. A held SimHub role is not released on exit, since that takes a network request.

### 6. No time limit on a hold

A long camera move is a legitimate use, and the existing holds have no limit either. If a key up from the deck is ever lost, pressing the same key again releases the old hold first, so the next press and release clears it.

### 7. The press sound

It stays the default single sound at key down, as for Look Direction. Neither action declares a `keyPressShape`.

## Order

#1911 (3.13.0) is built first. Decisions 4 and 5 rest on its count and its release at exit.

## Alternatives rejected

- **Repeating the tap while the key is held**, as the setup keys do. The camera would move in small jerks, and 100 ms taps would fill the keyboard queue.
- **Resending key down at an interval**, as a keyboard does. The test showed it isn't needed.
- **A Tap or Hold setting.** A short press already is the tap.
- **Only one held key at a time.** It avoids the shared modifier, but takes away diagonal moves.
- **Lifting a held modifier around every other key press.** It would interrupt the camera move and add key events that nobody pressed.

## Sim boundary

The minimum time, the end of a hold and the shared modifier are in `deck-core` and know no sim. Which modes hold is in the two actions. Both stay on bindings for now: #714 leaves the camera editor as iRacing's own, and when View Adjustment moves to the contract, its hold becomes `press: "hold"` on an intent.

## Affected artifacts

- `packages/iracing-actions`: both actions and their tests.
- `packages/deck-core`: `binding-dispatcher.ts`, `connection-state-aware-action.ts`, `keyboard-service.ts`, their tests, and its `CLAUDE.md`.
- All three plugins, through the shared runtime. No manifest change.
- `.claude/rules/keyboard-shortcuts.md`: the hold pattern no longer needs its own release on disappear; the minimum time; when to hold and when to tap.
- Website: the Camera Editor Adjustments and View Adjustment pages, and a changelog fragment.
- `docs/reference/actions.json`, where it describes each mode as a tap.

## Out of scope

- **Dial rotation.** A turn has no held state, so it stays one tap per detent.
- **Force Feedback and the paired modes of Cockpit Misc.** They ignore a hold too, but step a value.
- **iRacing losing focus during a hold.** The key up then goes to another window, as it does with a keyboard.

## Testing

**Unit tests**

- Both actions: press and release for each mode with a direction; one-shots still tap; a dial still taps.
- Dispatcher: a release before 100 ms waits and one after it doesn't; the time counts from the key down; a second press during the wait releases the first and presses again; a hold without a minimum releases at once; a SimHub role ignores the minimum.
- Base class: a hold ends when the key leaves the screen and when the sim goes away, with the disconnected look on and off; another key's hold is left alone.
- Settings changed during a hold: the key that was pressed is the one released.
- Keyboard service: with `Ctrl+D` and `Ctrl+W` held, releasing either keeps Ctrl down and releasing the second lifts it; a tap of `Ctrl+A` during a hold of `Ctrl+D` leaves Ctrl down.

**By hand, in a replay with the camera tool open**

- Hold a key for each of the 14 camera modes and compare it with holding the same shortcut on the keyboard.
- Tap Latitude + quickly: the camera moves about as far as it does today.
- Hold Yaw + and Pitch + together, then let go of one: the other keeps going and the camera doesn't slide.
- Hold a key and switch page: the camera stops.
- Turn a Camera Editor dial: as before.

**By hand, in the car**

- Hold a key for each of the four View Adjustment modes and compare it with the keyboard.
