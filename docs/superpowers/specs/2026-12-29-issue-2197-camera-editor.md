> **Issue:** [#2197](https://github.com/iracedeck/iracedeck/issues/2197) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# One Camera Editor action (epic)

## Goal

**What users get.** One action for iRacing's camera tool that can be set up without knowing iRacing's terms, keys that show whether a switch is on, the eight controls we lack today, and a Stream Deck profile that comes up with the tool. Nobody has to rebuild a key or a dial.

**What we get.** One list of modes behind the dropdown, the key titles, the binding labels and the dial, in place of two actions that repeat each other. Six modes that need no key binding, if the test below passes, so they can't be set up wrong.

Niklas approved the proposal on 2026-12-29, with the merge, the names and the profile.

## What we know, and how

| Fact | Source |
| --- | --- |
| `CamCameraState` reports the camera tool open, UI hidden, auto shot selection, temporary edits, key acceleration, key 10x and mouse aim mode, and two read-only facts: session screen and scenic camera | `irsdk_defines.h`, SDK 1.19 |
| The seven can be changed with `irsdk_BroadcastCamSetState`, which sends the whole bit field | The same header, and iRacing's own `msgtest.cpp`. We use it for UI hidden (Toggle UI Elements) and for Camera Controls' Set Camera State, which writes one fixed value |
| The camera tool can only be opened out of the car | The header's comment |
| Position, angles, zoom, focus and step size are not in telemetry, and no broadcast message takes one | The header: 14 messages, none with a camera value |
| iRacing's names for the camera controls, their keys, and that it has eight we lack | Niklas's `binding-reference.csv` |
| Looking up lowers iRacing's pitch value. Moving right and looking right lower latitude and yaw | Niklas in the sim for pitch; the CSV for all three |
| A `.cam` file is a small binary file (below) | One file from Niklas, `car.cam` for the Formula 4 |

**Assumed until tested:** that Mouse Navigation in the camera tool is the flag called mouse aim mode, and that the keys the CSV shows for the new controls are iRacing's defaults and not Niklas's own.

### The camera file

Little-endian. `MACC`, a version (15), the length of the rest, then one record of 184 bytes per camera. The Formula 4 file has nine: Nose, Gearbox, Roll Bar, LF Susp, LR Susp, Gyro, RF Susp, RR Susp and Cockpit.

| Offset in the record | Value | How sure |
| --- | --- | --- |
| 0 | `Cam` and the camera's name | certain |
| 52, 56, 60 | Position in meters: forward, left, up | the nose is at 2.80 forward, the gearbox at -2.35, the suspension cameras at 0.93 and 0.95 left and right |
| 64, 68, 72 | Yaw, pitch and roll in radians, pitch positive downward | the gearbox camera has a yaw of 3.14, so it looks back; roll is 0 in all nine, so its place is a guess |
| 76 | Field of view in radians | 75 degrees on the nose, 70 to 95 on the others |
| 152 | F-number | 32, 16 and 8 |
| 172, 176 | Infrared minimum and maximum | 70 and 150 in all nine; a guess |

## Work Items

| # | Concern | Kind | Changelog fragment |
| --- | --- | --- | --- |
| 1 | Camera states: read, set, ON / OFF / N/A | groundwork | none |
| 2 | The merged action, the names, Camera Editor Controls retired; makes the feature visible | complete slice | `Features` |
| 3 | The eight missing controls | complete slice | its own |
| 4 | New graphics for every mode | complete slice | its own |
| 5 | Reset Position and Reset Angle | complete slice | its own |
| 6 | The Camera Tool profile and its switch | complete slice | its own |

#2192 and #2097 merge before 2, since 2 renames the directions the first corrects and moves the code the second changes. 1 merges before 2. 3, 4 and 5 follow 2 and can run side by side. 5 also waits for `@iracedeck/windows-native` from #2194. 6 needs 2, 3 and 4, and #2094 as amended with this spec. No flag: 2 is useful alone, and so is every step after it.

**The interface between them** is the mode list of decision 2. 3 and 5 add rows, 4 changes only the artwork the rows name, and 6 uses the state reader from 1.

## Decision 1: Camera Editor Adjustments becomes Camera Editor

- **It keeps its action ID,** `com.iracedeck.sd.core.camera-editor-adjustments`, and its stored `adjustment` and `direction`. Every key and dial carries over, with no migration.
- **`adjustment` also takes the 30 ids of Camera Editor Controls,** spelled as they are there. The dial's gestures already use the same ids.
- **Camera Editor Controls stays registered,** hidden from the action list (`VisibleInActionsList: false`) and named **Camera Editor Controls (Legacy)**, like Camera Cycle. Its class only maps its `control` setting onto the shared modes, so its keys get the new look and the states with no second implementation. Each of its modes gets a deprecation entry that names the same mode in Camera Editor.
- **Folder, class and icon folder names** change to `camera-editor`. The action ID, the stored values and the binding keys never do.

**Rejected.** *Two actions, redone in place:* cheapest, but someone who wants to open the tool and move the camera still needs two actions with nearly the same name. *A new action and both old ones retired:* every existing key and dial would have to be rebuilt by hand, for a new ID nobody sees.

## Decision 2: one list of modes, named for what the camera does

One table holds a row per mode: its id, name, iRacing's name, group, kind (moves in two directions, on/off, does one thing), the words for its two directions, its key title and its binding keys.

- **The list is a data module** that imports no icon and no sim package, so the settings page and the website can read it. The artwork is a separate record keyed by mode id, so a mode without an icon doesn't compile.
- **What comes from it, generated or derived:** the dropdown, the dial's gesture options and their labels, the key titles, the camera entries of `comms-catalog.ts`, the camera groups of `key-bindings.json`, and the website's mode list. The generator's inputs are declared in `turbo.json`.
- **iRacing's control names** are also in the table of #2194's decision 3. Whichever of the two is built second adds a test that they agree.
- **One alias:** a key stores `auto-set-mic-gain` and a dial gesture `auto-mic-gain`. Both reach the same row, and neither is rewritten.
- **Names are plain and iRacing's name follows in brackets** where they differ: `Move Left / Right (Latitude)`.
- **Directions are words, never plus or minus.** Some of iRacing's values fall when the camera goes up or right. A binding is labeled by both: `Move Right (Decrease Latitude)`.
- **What is stored stays** `increase` and `decrease`, meaning the direction each has today with #2192 in.
- **Key titles are never cut to initials.** A name that doesn't fit gets a shorter word.

| Group | Modes, new name (iRacing's name today) |
| --- | --- |
| Move and aim | Move Left / Right (Latitude), Move Forward / Back (Longitude), Move Up / Down (Altitude), Look Left / Right (Yaw), Look Up / Down (Pitch), Tilt Left / Right (Roll, new), Mouse Control (Mouse Navigation), Next Position Type, Next Aim Type |
| Speed of movement | Step Size (Key Step), 10x Speed (Key 10x), Speed Up While Held (Key Acceleration) |
| Lens | Zoom (FOV Zoom), Manual Zoom (Zoom Toggle), Background Blur (F-number), Focus Distance (Focus Depth), Manual Focus, Exposure (new), Shift Picture Sideways (VanishX), Shift Picture Up / Down (VanishY) |
| Camera options | Smooth Movement (Dampening), Camera Shake (Shake, new), Keep Level: Pitch (Pitch Gyro), Keep Level: Roll (Roll Gyro), Cockpit Detail (In Cockpit), Draw Car Over Fence (Beyond Fence), Show Camera, Near Plane Bias (new), Next Sensor Type (new), Infrared (new), Infrared Min Temperature (new), Infrared Max Temperature (new), Blimp Circle Size (Blimp Radius), Blimp Speed (Blimp Velocity) |
| When the camera is used | Auto Shot Selection (Shot Selection), Use Only in Track Range (Limit Shot Range), Set Range Start (Acquire Start), Set Range End (Acquire End) |
| Sound | Microphone Volume (Mic Gain), Set Microphone Volume Automatically (Auto Set Mic Gain), Directional Microphone (Parabolic Mic) |
| Tool and files | Camera Tool, Temporary Edits, Add Camera (Insert), Delete Camera (Remove), Copy Camera, Paste Camera, Copy Camera Group, Paste Camera Group, Save Track Cameras, Load Track Cameras, Save Car Cameras, Load Car Cameras |

Niklas checks each name against what the sim does as part of Work Item 2's hand test. A name that turns out wrong is corrected there; the ids don't move.

## Decision 3: ON, OFF and N/A come from iRacing, never from our own presses

**Six modes have a state:** Camera Tool, Temporary Edits, Speed Up While Held, 10x Speed, Mouse Control and Auto Shot Selection. They draw the shared status bar (`generateToggleStateSvg`), as ABS and TC do.

- **One reader** in `iracing-sdk`, beside `isPlayerInPitStall`: the raw field in, and for each flag on, off or not available out. The action, `CameraCommand` and `sim-events-iracing` all use it.
- **N/A** when there is no telemetry, or when iRacing is not on its session screen, which means that the driver is in the car.
- **A press flips the one bit** in the state iRacing last reported and sends the field, so every other flag stays as it is. No key binding is involved, and the iRacing window needs no focus. On N/A nothing is sent.
- **Two quick presses.** The second may come before telemetry shows the first, and would send the old field back. `CameraCommand` therefore remembers each bit it has sent until telemetry reports it, for 500 ms at most, and builds the next field on top. A lost connection clears what it remembers.
- **`CameraCommand` owns the whole field.** Toggle UI Elements' Replay UI flips its bit through the same method, which replaces `hideUI` and `showUI`. Camera Controls' Set Camera State still writes its fixed value, and that replaces everything remembered.
- **A paused replay** is where people edit cameras, and there the clock can stand still. `SDKController` drops a read whose clock hasn't moved, so the keys, the dial and the profile switch would show the old state until the replay ran. A read with a changed `CamCameraState` is therefore delivered too, as a changed replay speed is since #2141.
- **A mode that doesn't respond to the command** in the sim test keeps its key binding for the press and still shows its state.
- **Its binding** leaves the Key Bindings section once the command works. The stored value is left alone.

**The other on/off modes have no state in telemetry,** so they show none: Manual Zoom, Manual Focus, Smooth Movement, both Keep Level modes, Cockpit Detail, Draw Car Over Fence, Show Camera, Use Only in Track Range, Directional Microphone and Infrared. Counting our own presses is rejected: it is wrong as soon as the camera changes or someone clicks in iRacing.

**On a dial** the six work the same way from a press or a touch, and the strip shows a small `10x` while 10x Speed is on.

**#965** (Shot Selection on Camera Controls) stays its own issue and uses the method from Work Item 1.

## Decision 4: graphics

- **One camera, drawn the same in every icon:** from above for moving and looking sideways, from the side for up and down. White, with the part that changes in the accent blue.
- **An arrow shows the direction,** and there is no plus or minus where an arrow can say it. Values without a direction on screen, such as Exposure, keep the bare mark of `icons.md`.
- **One background** for the whole action, today's blue.
- **A mode with a state** fits its artwork and title above the status bar.
- **Auto Set Mic Gain gets one icon** instead of two.

The rough sketch in the proposal shows the direction, not the final artwork. Every icon is approved on a review page before it is committed.

## Decision 5: resetting a camera's position or angle

iRacing has no command and no key for it, and since the current values are unknown, stepping back to zero is impossible. The one way that changes a single camera and leaves the user's files alone is iRacing's own Copy Camera and Paste Camera:

1. Send Copy Camera.
2. Read the record from the Windows clipboard, set position (or yaw, pitch and roll) to 0, and put it back.
3. Send Paste Camera, and restore what the clipboard held before.

Reading, writing and restoring the clipboard go in `windows-native`, behind `deck-core`'s clipboard service, since they are not about a sim. Reading and changing the camera record are pure functions in `iracing-sdk`. The action only runs the steps, and holds one lock from the first to the last, shared with Race Admin's paste and the chat, which use the clipboard too.

This is built only if the sim test finds the camera on the clipboard in a form we can read. A record that doesn't look exactly as expected is never pasted: the key shows that it failed, and the camera stays as it was. **If the camera isn't on the clipboard, Work Item 5 is dropped.**

**Rejected: writing a camera file and loading it.** The format is readable, so it can be done, but loading replaces every camera of the car or the track. Edits that weren't saved would be lost, and saving them first would overwrite the user's own file.

## Decision 6: the Camera Tool profile

**iRaceDeck Camera Tool**, for the classic Stream Deck, XL, + and + XL. Mirabox and Ulanzi have no profiles.

- **First page:** moving and looking, 10x Speed, Step Size, Temporary Edits, Camera Tool and a Back to previous key. On the + and + XL, moving, looking and Zoom are on the dials.
- **Further pages:** lens, sound, camera options, and files. Delete Camera and the four Save and Load keys are never on the first page.
- **Switching:** a **Camera Tool** row on the *Automatically switch to profile* card, stored as `profileForCameraTool`, `""` by default for "Do not change the profile", and active only while `profileAutoSwitchEnabled` is on.
- **The signal** is iRacing's own flag for the open tool, so the deck switches at once, both ways. #2094's one-second wait is for a signal that has to be guessed.
- **Coming back.** The camera tool is a second entry in the list of screens that #2094 brings (its amendment of 2026-12-29), above the replay and with no wait. Closing the tool returns the deck to what it showed before, by the one rule every screen has. No new branch in the reactor.
- **The rest is #2094's:** a deck the user left out is not touched, and a deck the user moved to another profile by hand stays there.

The profiles are laid out in the Stream Deck app and exported, one per model, so this Work Item needs Niklas or a session on Niklas's PC.

## Sim boundary

**iRacing-only, and staying so:** the mode list, the bindings, the camera states and the clipboard record. #714 leaves the camera editor in iRacing's actions, because no other sim is known to have such a tool. The camera state is read in one place, in `iracing-sdk`.

**Neutral:** the profile switching and the clipboard. The reactor, the setting and the card see one more value, `"camera-editor"`, from `HostSim.getScreen()`, which #2094 adds. A sim without a camera tool never answers it, and needs no code for that. How iRacing answers lives in `sim-events-iracing`, beside `getSessionKind()`.

## What else changes with Work Item 2

- `scripts/lib/sim-use-list.mjs`, for the renamed files.
- The developer Architecture page: its dated counts, and the `HostSim` row with Work Item 6.
- `SCHEMAS` in `deprecations.test.ts`, and the usage catalog.
- The camera switch guard in `packages/replay-engine`, which has to know the new `CameraCommand` method (with Work Item 1).
- The website's action pages, `README.md` and the action counts.

## Out of scope

- Holding a key to keep the camera moving (#2097), the swapped defaults (#2192) and matching iRacing's keys (#2194, which gets entries for the new controls with Work Item 3).
- An orbit camera on a dial. iRacing has no such command.
- Showing or setting any other camera value.
- Reading or writing `.cam` files.
- Removing Camera Editor Controls for good.

## Testing

**In the sim, before the Work Item that needs it**

- *Before 1:* for each of the six, send the command and see the camera tool and `CamCameraState` follow, with the tool open and closed. Check that the other flags don't change. Repeat it in a paused replay, from our key and from iRacing's own bar.
- *Before 3:* the default keys of the eight new controls on a fresh control profile, and what Near Plane Bias, Sensor Type and Show Camera do.
- *Before 5:* press Copy Camera and list the clipboard's formats. If there is a record, compare it with the file's.

**Unit tests**

- The mode list: every stored id of both old actions has a row, no id or binding key changed, and every label, title and direction word is present.
- Every deprecation entry of Camera Editor Controls names an existing mode with its exact label.
- States: each flag on and off, in the car, no telemetry; two presses inside one telemetry update; a sent bit that never shows up; a UI hidden toggle between two others; Set Camera State between two toggles; a lost connection; a changed state on a clock that stands still.
- Reset: a good record, a wrong length, an unknown version, an empty clipboard, and the old clipboard content restored after each.
- The reactor, on a fake clock: the tool opened from a session and from a replay; closed after the replay ended; a session change while it is open; a manual switch; a left-out deck; iRacing closing.

**By hand**

- Keys and dials set up with the released version, both actions, on all three hosts: they work and show the new look.
- Every mode in the camera tool, both directions, against its name.
- The profile on each model Niklas has.
