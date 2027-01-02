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

The Camera Editor modes hold their key through `holdBinding`. The View Adjustment modes moved to the neutral contract with #2146, so theirs is an intent sent with `press: "hold"`. Both end at key up. This covers every mode with a direction:

- **Camera Editor Adjustments:** Latitude, Longitude, Altitude, Yaw, Pitch, FOV Zoom, Key Step, Vanish X, Vanish Y, Blimp Radius, Blimp Velocity, Mic Gain, F-number, Focus Depth.
- **View Adjustment:** FOV, Horizon, Driver Height, UI Size.

Auto Set Mic Gain, Recenter VR and Mouse to Sim do one thing once and stay as they are.

All modes with a direction hold, including those that may step rather than move, such as Key Step. iRacing decides what a held key does, and a mode that steps once per key down still steps once per press, as today. If the hand test finds a mode where a held keyboard key does more than ours, this spec is amended for that mode.

A SimHub role is held the same way, through the same calls.

### 2. A press lasts at least 100 ms

A tap today holds the key for 100 ms. A finger can be quicker, and the camera would then move even less than it does now. So a hold can have a minimum time, and these two actions have one of 100 ms: the Camera Editor passes it to `holdBinding`, and View Adjustment's is set on the command's route. A release that comes sooner waits for the rest of it.

- The time counts from when the key went down, not from the press on the deck.
- The rest of the time passes inside the keyboard queue of #1911, as a tap's does. Outside it, the next key could go out while Ctrl is still down: Yaw (`Ctrl+D`) tapped quickly and then Longitude (`W`) would become `Ctrl+W`, which is Pitch.
- It applies to SimHub roles too, where it passes in the role's own queue.
- Look Direction, Push to Talk and the other holds pass no minimum and don't change.

### 3. Every hold ends by itself

What a key or dial holds is released when it leaves the screen and when the sim goes away, and at key up. This is the "a hold always ends" rule of #714 (decision 12). #2144 built it for intents, and `holdBinding` now ends through the same mechanism, so `releaseBinding` is gone.

It covers all actions that hold a binding, not only these two. The sim counts as gone after about 5 seconds without a connection, the same signal the disconnected look uses, and the key is released whether or not that look is on.

### 4. Two held keys can share a modifier

Yaw + is `Ctrl+D` and Pitch + is `Ctrl+W`, and holding both to pan diagonally is a natural thing to do. Today, letting go of one also lifts Ctrl for the other. The remaining `D` is Latitude +, so the camera would start sliding sideways (read from the code and the default bindings, not tried in iRacing).

#1911 gives the keyboard service a count of how many presses hold each key down. A release uses it: the key up goes out only when no other press still holds that key. #1911 left a shared modifier out of its scope; with camera keys that hold, it becomes an ordinary case.

The other half can't be fixed. While Ctrl is down for one key, any other key reaches iRacing as Ctrl plus that key, exactly as on a keyboard. The two action pages get a line about it, and another that a chat message sent while a camera key is held may not arrive.

Two cases need more than that:

- **Ways out of iRacing.** A key that the modifier of a held key would turn into one is not sent: F4, Tab, Esc, Enter and Space while Alt is held, and Esc while Ctrl is held. Otherwise, pressing the fuel black box key (`F4`) while holding Altitude + (`Alt+W`) would send Alt+F4. A shortcut bound with that modifier itself is still sent.
- **Ctrl and Alt from two keys.** `Alt+W` and `Ctrl+D` held together are a Ctrl+Alt chord for iRacing, which can lock its text input (#1508). The Alt+F24 that releases it follows once Ctrl is up.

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

The minimum time, the end of a hold and the shared modifier are in `deck-core` and know no sim. Which modes hold is in the two actions. The camera editor stays on bindings, since #714 leaves it as iRacing's own. View Adjustment is on the contract, and its minimum time is on iRacing's route for the command, in `deck-iracing`.

## Affected artifacts

- `packages/iracing-actions`: both actions and their tests.
- `packages/deck-core`: `binding-dispatcher.ts`, `sim-commander.ts`, `connection-state-aware-action.ts`, `keyboard-service.ts`, their tests, and its `CLAUDE.md`.
- `packages/deck-iracing`: the minimum time on View Adjustment's routes, in `intent-routes.ts`.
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
- Dispatcher: a release before 100 ms waits and one after it doesn't; the time counts from the key down; a second press during the wait releases the first and presses again; a hold without a minimum releases at once; a SimHub role keeps the minimum too.
- Ending a hold: it ends when the key leaves the screen and when the sim goes away, with the disconnected look on and off; another key's hold is left alone.
- Settings changed during a hold: the key that was pressed is the one released.
- Keyboard service: with `Ctrl+D` and `Ctrl+W` held, releasing either keeps Ctrl down and releasing the second lifts it; a tap of `Ctrl+A` during a hold of `Ctrl+D` leaves Ctrl down; a key pressed right after a quick release doesn't get its modifier; `F4` during a hold of `Alt+W` is not sent, and `Alt+F4` bound as such is; the Alt+F24 waits until Ctrl is up.

**By hand, in a replay with the camera tool open**

- Hold a key for each of the 14 camera modes and compare it with holding the same shortcut on the keyboard.
- Tap Latitude + quickly: the camera moves about as far as it does today.
- Hold Yaw + and Pitch + together, then let go of one: the other keeps going and the camera doesn't slide.
- Hold a key and switch page: the camera stops.
- Turn a Camera Editor dial: as before.

**By hand, in the car**

- Hold a key for each of the four View Adjustment modes and compare it with the keyboard.
