# Keys for any sim

> **Issue:** [#2307](https://github.com/iracedeck/iracedeck/issues/2307) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Problem

Pressing keys, focusing the window, moving the pointer and checking for administrator rights are Windows calls that any sim needs. They live in iRacing's native add-on, beside its SDK, and find the window by iRacing's title. A second sim would have to ship iRacing's SDK to press a key, and copy the code that wires it.

Right Shift and Right Ctrl by themselves, and F13 to F24, can't be recorded or sent.

## Decision

### A package for input

1. **A new native package, `@iracedeck/input-native`**, built like `audio-native`, with a mock off Windows. It takes these out of `iracing-native`, which keeps the SDK and the chat:

   | Today | In `InputNative` |
   | --- | --- |
   | `sendScanKeyDown`, `sendScanKeyUp`, `sendScanKeySequence` | The same |
   | `setClipboardText` | The same |
   | `focusIRacingWindow()` | `focusWindow()` |
   | `moveMouseToIRacingWindow(x, y)` | `movePointer(x, y)` |
   | `getElevationStatus()`, with `iracingFound`, `iracingElevated`, `iracingQueryDenied` | The same, with `simFound`, `simElevated`, `simQueryDenied` |

   Only the window's title changes inside them. How a window gets the focus (#1738), the scan codes and the one-batch sequence stay as they are.

2. **The window is given once, to the constructor:** `new InputNative({ windowTitle })`. The title must match exactly, as now. An empty one is refused, because Windows would match a window without a title.

3. **The chat keeps its own paste in `iracing-native`.** It runs on a worker thread, between two SDK messages, so it can't call another add-on through JavaScript. The short clipboard function is then in both add-ons. The code that decides between the add-on and the mock is copied too, for a third time: a plugin installs these packages as they are, so they have no workspace dependencies.

   The new package needs its own build task in `turbo.json`, or a cached build would leave out the `.node` file without an error. It also joins `build:native`, `BASE_EXTERNALS`, the test aliases, the sim-neutral list in ESLint and each plugin's `.sdignore`.

### The runtime builds it

4. **`plugin-runtime` makes the `InputNative`.** `SimModule.createInput()` goes, and two values come instead: `name` (`"iRacing"`) and `windowTitle` (`"iRacing.com Simulator"`). A sim then writes no input code at all. `SimSubscriberDeps.input` goes too, since the administrator check was its only reader.

5. **The administrator check moves with it.** `createElevationCheckSubscriber` and its banner go from `deck-iracing` to `deck-core` and take the sim's name. `plugin-runtime` starts the check over `SimConnection`, just before the sim's own subscribers, which is its place today. Window focus and the Telemetry Snapshot read the answer there, so `SimProcess.hasElevationMismatch` goes. The banner, its ID and the log lines read the same for iRacing. `plugin-runtime` adds the banner's ID to the ones usage data knows, which iRacing's own list did until now.

6. **A fourth add-on can fail to load**, so it gets its own log line and banner, and its own entry, `input`, in the Telemetry Snapshot, the usage report and `IRACEDECK_SIMULATE_NATIVE_BLOCK`. The usage report's format already allows it. The banner says:

   > iRaceDeck could not load its input component, so keys cannot send keyboard shortcuts or focus the game. Reinstall the plugin and check that your antivirus has not quarantined it. The plugin log has the details.

   When Windows blocks the file, the existing text for that is used, with the same component and consequence.

   **If it failed to load, every call throws**, and only the mock does nothing in silence. The sim can now be connected while input is broken, and the mock's answers would then say that a key was sent and that the administrator check passed. Every caller already handles a throw.

### The new keys

7. **F13 to F24 are ordinary keys**, with or without modifiers. Their scan codes are 0x64 to 0x6E for F13 to F23, and 0x76 for F24.

8. **Right Shift (0x36) and Right Ctrl (0x11D) are keys of their own only when pressed alone.** The recorder saves one half a second after it is released, if nothing else was pressed with it. The wait is for Print Screen, which Windows reports only on release, so a modifier can come up just before it (#2279). With another key it stays what it is today: Right Shift + A is saved as Shift+A and sent with the left Shift. So no saved binding changes.

   They are stored as `right_shift` and `right_ctrl` with the codes `ShiftRight` and `ControlRight`, and shown as *Right Shift* and *Right Ctrl*.

9. **While Right Ctrl is held by a key, it counts as Ctrl** wherever the keyboard service asks whether Ctrl is down: for a Ctrl+Alt chord, which needs the Alt+F24 after it (#1508), for holding that Alt+F24 back until no Ctrl is down, and for the keys that would leave the sim (#2097). Each is still pressed and released by itself, so releasing one never releases the other.

10. **Nobody needs a keyboard with F13 to record it.** Stream Deck's own Hotkey action can send F13 to F24: click the binding field, then press that key. The website explains this. To bind the key in the sim, press the iRaceDeck key while the sim waits for one.

    The website also says to leave F24 for last, since iRaceDeck presses Alt+F24 after a Ctrl+Alt shortcut, and that Windows offers Sticky Keys after five Shift presses in a row, which can be turned off in Windows.

## Alternatives rejected

- **A title parameter in `iracing-native`.** The smallest change, but every sim would load iRacing's SDK to press a key, and a blocked iRacing add-on would take the keys with it.
- **Putting it in `audio-native`.** One file less to ship, but sound and keys would fail together.
- **Each sim builds its own input.** That is the same seven lines in every sim.
- **Finding the window by its program.** It tells two windows with the same title apart, but asks Windows about every open window on each press. iRacing has never needed it. If a sim does, it is one more option in the constructor.
- **Left Shift and Left Ctrl alone.** iRaceDeck presses those in every shortcut, so a control bound to one would fire each time.
- **Keeping left and right apart in shortcuts.** It would change what saved shortcuts send.
- **A list of F13 to F24 in the binding field.** More to build and test, and the recorder can already take them.

## Order of the work

Two pull requests:

1. `input-native` and the administrator check (1 to 6). A user sees only the new banner, and the Troubleshooting page and a changelog fragment cover it. It touches neither the recorder nor how the keyboard service works, so it doesn't wait for #2097 or #2279.
2. The new keys (7 to 10), after #2097 and #2279, which change the same recorder and keyboard service.

## Out of scope

- Right Alt, which is AltGr on many keyboards and arrives as Ctrl+Alt.
- The Windows keys, Caps Lock and the media keys.
- Default keys for another sim.
- Names in `deck-core` that still say iRacing, such as `focusIRacingBeforeInput`.

## Testing

- The existing tests for focus, pointer, elevation and the mock move with the code. The source test that no Alt tap comes back (#1738) moves too.
- The startup order test keeps every line in its place, with `InputNative` and `SimConnection` in the calls. `plugin-runtime`'s fake sim gives a name and a title, and the test checks that both arrive.
- The add-on list tests get the fourth add-on, failed and blocked, and a failed one with the sim connected: no key counts as sent, and the administrator check doesn't pass.
- The keyboard service: each new scan code, a held Right Ctrl beside an Alt shortcut, where the Alt+F24 waits until it is up, and Ctrl and Right Ctrl released in either order.
- The recorder: each right key alone, either one with another key, either one released just before Print Screen, both together, and F13 with and without a modifier.
- By hand in iRacing, before each pull request, since the tests never load the real add-on:
  1. A key and a held key reach iRacing, it gets the focus from another window, Mouse to Sim works, a chat message is sent, and the administrator banner shows when only iRacing runs as administrator.
  2. Right Shift, Right Ctrl and F13 can be recorded, bound in iRacing, pressed and held.
- The packed plugins hold `input_native.node` and none of its build files.

## Sim boundary

`input-native`, the administrator check in `deck-core` and the wiring in `plugin-runtime` are sim-neutral. iRacing's side is two strings in `iracing-runtime`. The chat stays in `iracing-native`, because it is made of iRacing's own messages.
