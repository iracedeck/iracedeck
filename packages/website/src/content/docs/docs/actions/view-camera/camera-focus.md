---
title: Camera Controls
description: Cycle cameras, change camera groups, and let the cameras run by themselves with a single button.
sidebar:
  badge:
    text: "6 modes"
    variant: tip
---

Camera Controls combines camera group selection and camera cycling into one action. Most modes are driven by the iRacing SDK camera commands and need no configuration. **Cycle Sub-Camera** uses iRacing's own Next / Previous Sub Camera key bindings instead, because the sim's camera commands cannot step a sub-camera (see [that mode](#cycle-sub-camera)); they come preconfigured with iRacing's default keys, so the mode works out of the box. Change Camera and Cycle Camera reach any camera group a custom camera file defines, not only iRacing's standard ones, and remember them for setting up keys away from the track ([Custom camera files](#custom-camera-files)). **Auto Group on Car Change** lets the cameras run by themselves, switching to a new camera group each time the camera moves to another car ([that mode](#auto-group-on-car-change)). Placed on a Stream Deck+ dial the action becomes a camera dial — turn to flip through cameras with the live camera on the touch strip ([On a dial](#on-a-dial)). To choose which car the camera watches, use [Replay Control](/docs/actions/view-camera/replay-control/), live and in a replay ([Moved to Replay Control](#moved-to-replay-control)).

In a replay, a camera switch made while the replay is jumping — a Replay Markers jump, a Replay Control Jump to Fastest Lap landing, a fast Frame Jog spin — goes out once the jump has landed, because iRacing ignores a camera change during a jump, and if you leave the replay before it lands, it still goes out, live; a further camera press meanwhile, here or on Replay Control, key or dial, replaces it, so the camera moves once. Cycle Camera, Cycle Driving Camera, Change Camera and Cycle Sub-Camera change only the angle, so they wait for a jump but leave a Replay Control [Jump to Fastest Lap](/docs/actions/view-camera/replay-control/#jump-to-fastest-lap) or [Jump to Race Start](/docs/actions/view-camera/replay-control/#jump-to-race-start) search running. [Auto Group on Car Change](#auto-group-on-car-change) changes only the angle too, and it also lets your own camera switch and a running search go first. Set Camera State always acts at once.

## Moved to Replay Control

Choosing which car the camera watches now lives in one action, [Replay Control](/docs/actions/view-camera/replay-control/), on its keys and on its dial, live and in a replay. Camera Controls no longer offers these modes for a new key or dial:

- <span id="cycle-car"></span>**Cycle Car** — Replay Control's [Next Car (Number Order)](/docs/actions/view-camera/replay-control/#next-car-number-order) and [Previous Car (Number Order)](/docs/actions/view-camera/replay-control/#previous-car-number-order)
- <span id="cycle-by-track-order"></span>**Cycle by Track Order** — [Next Car](/docs/actions/view-camera/replay-control/#next-car) and [Previous Car](/docs/actions/view-camera/replay-control/#previous-car)
- <span id="focus-your-car"></span>**Focus Your Car** — [Jump to My Car](/docs/actions/view-camera/replay-control/#jump-to-my-car)
- <span id="focus-on-leader"></span>**Focus on Leader**, <span id="focus-on-incident"></span>**Focus on Incident**, <span id="focus-on-most-exciting"></span>**Focus on Most Exciting**, <span id="switch-by-position"></span>**Switch by Position**, <span id="switch-by-car-number"></span>**Switch by Car Number** and <span id="focus-car-pick-from-grid"></span>**Focus Car (pick from grid)** — the [Replay Control modes](/docs/actions/view-camera/replay-control/#focus-on-leader) of the same names
- On a dial, the **Cycle by Car #**, **Cycle by Race Position** and **Cycle by Track Order** modes — the Replay Control dial's [Cars by Number, Cars by Position](/docs/actions/view-camera/replay-control/#cars-by-number-and-cars-by-position) and [Track Order](/docs/actions/view-camera/replay-control/#track-order)
- On a dial, the **Focus My Car**, **Focus on Leader**, **Focus on Incident** and **Focus on Most Exciting** gestures — the Replay Control dial's [gestures](/docs/actions/view-camera/replay-control/#setting-press-action--long-press) Jump to My Car, Focus on Leader, Focus on Incident and Focus on Most Exciting

A key or dial you already set to one of them keeps working, the same way as its Replay Control counterpart: a **Focus Car (pick from grid)** key opens only a car selector grid, so one set to another profile opens the iRaceDeck Car Selector instead ([Selector Profile](/docs/actions/view-camera/replay-control/#setting-selector-profile)); a **Switch by Position** key takes positions from 1 to 32767; and on a dial, **Cycle by Car #** and **Cycle by Race Position** move the camera one car per detent (while a replay jump is still landing, a later turn replaces one still waiting, so only the latest turn counts), while **Cycle by Track Order** moves it one car per turn, so a fast spin moves it fewer cars than it turned. Its Property Inspector shows the mode with **(moved to Replay Control)** after its name. Once you pick something else for it, the moved mode is no longer offered there. Such a key or dial also shows a small badge in its top-right corner, and its Property Inspector names the Replay Control Mode to use; see [Deprecated Actions and Modes](/docs/features/deprecated-actions/).

## Modes

Select the mode from the **Mode** dropdown in the Property Inspector.

### Change Camera

Switch to one specific camera group — Nose, Cockpit, TV1, TV Mixed and so on, or any group a custom camera file defines (see [Custom camera files](#custom-camera-files)). Useful when you want a single button to always jump to the same camera.

#### Details

- **Method:** iRacing API — no key binding needed
- **Dial:** No rotation support
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — the button is drawn greyed while the session you are in has no camera group of its name

#### Setting: Camera Group

The camera group to switch to. Defaults to **Cockpit**. The dropdown lists, in this order:

- **On this track** — every camera group of the session you are in, in iRacing's order, standard and custom alike. When at least one of them is not one of the 25 standard groups, the heading reads **On this track (custom camera file)**, so you can see at a glance that your own camera file is the one loaded. Not shown while iRacing isn't running.
- **Car**, **Chase**, **Track** and **Aerial** — the 25 standard groups, less any already listed under On this track, each marked *(not on this track)* while a session is loaded:
  - **Car** — Nose, Gearbox, Cockpit, Roll Bar, Gyro, and the four suspension cameras
  - **Chase** — Chase, Far Chase, Rear Chase
  - **Track** — TV1, TV2, TV3, Scenic, Pit Lane, Pit Lane 2, TV Static, TV Mixed, TV4, Spotter, Spectator
  - **Aerial** — Chopper, Blimp
- **Other remembered groups** — every other group iRaceDeck remembers, alphabetically, with up to three tracks whose camera file has it: `Drone (not on this track: Spa, Monza +2)` while a session is loaded, `Drone (on Spa, Monza +2)` while none is, or *(seen before)* when no track's camera file has it any more.
- **Saved on this key** — the button's own group, when none of the lists above has it, so a button never looks unset.
- **Other…** — opens a text field where you type a group name yourself.

The button finds the group by its **name** in the session you are in, so it reaches the same camera on every car and track even though iRacing numbers its camera groups differently from one track to the next. A name is matched exactly first, then ignoring upper and lower case, so a typed `dynamictv` reaches `DynamicTV`. If a camera file has two groups whose names differ only in case, only the exact spelling reaches either of them.

Not every track has every group. TV Static and TV Mixed exist on most content, while TV4, Spotter and Spectator are only on some — so far they have turned up on oval and dirt tracks — and a custom group exists only where a camera file defines it. If the session you are in has no group of that name, the button is drawn greyed and pressing it does nothing (the plugin log notes it) rather than switching to an unrelated camera. It looks normal again as soon as a session that has the group is loaded.

Each standard group has an icon of its own. A custom group shows one shared camera-group icon with the group's name as its title, upper-cased like the standard ones — `CAMERA` over `DYNAMICTV` — and **Title Text** replaces it as on any other key.

#### Custom camera files

iRacing's standard cameras come in the 25 groups above, but a camera file — loaded through iRacing's Camera Tool, or loaded automatically for a track — can define any groups under any names. Broadcast camera packages often ship 20 or 30, such as `DynamicTV`, `Grid_Pole` or `SpeedCam`. Change Camera and [Cycle Camera](#cycle-camera) can use every one of them.

Whenever iRacing reports a session's camera groups, live or in a replay, iRaceDeck remembers them: every group name it has seen, and for each track the groups its camera file had the last time that track was loaded. The list is kept in `cameras.json`, next to your [settings file](/docs/getting-started/settings/#where-your-settings-are-stored), so it survives restarts and updates, and you can set up a deck with iRacing closed or at another track. A track's list is replaced each time the track is loaded, so a group dropped from its camera file stops showing as on that track; the name itself stays remembered until you remove it on the Settings window's [Cameras](/docs/getting-started/settings/#cameras) tab, one by one or every name not seen for a while at once. If you load a camera file after joining a session, its groups appear in the dropdown and the Cycle Camera grids once iRacing reports the new groups to iRaceDeck.

Each name is its own group. `Drone` on one track and `Dynamic TV` on another are two groups, even when you use them for the same kind of shot, and a button set to `Drone` does nothing on a track whose camera file has only `Dynamic TV`. Give the group the same name in both camera files, or put the two on two buttons.

If the contents of `cameras.json` are damaged, iRaceDeck moves the file aside as `cameras.corrupt-<date>.json` in the same folder, shows a banner saying so, and starts a fresh list from the next session. If the file cannot be opened at all (another program holding it, for example), or a newer iRaceDeck version wrote it, iRaceDeck leaves it untouched and keeps the camera groups it sees in memory until it restarts. Your buttons keep their camera groups either way.

If you go back to an older iRaceDeck version, a button set to a standard group keeps pressing that group. A button set to a custom group presses the standard group it was set to before, or Cockpit if it never had one, since an older version knows no custom groups.

---

### Cycle Camera

Cycle through camera groups. The **Direction** setting picks whether pressing the button advances to the next group or goes back. When a subset is configured, only the selected groups are cycled.

#### Details

- **Method:** iRacing API — no key binding needed
- **Dial:** Rotation supported ([On a dial](#on-a-dial))
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — by default the button shows the camera group the next press will switch to; with **Icon Shows** set to **Current camera** it shows the group iRacing is on right now

#### Setting: Direction

- **Next** (default) — Pressing the button advances to the next camera group
- **Previous** — Pressing the button goes back to the previous camera group

#### Setting: Camera Group Subset

A checkbox grid in the Property Inspector lets you pick exactly which groups should participate in the cycle. By default Nose, Cockpit, Chase, TV1, TV2, and TV3 are enabled; every other group starts unchecked, including TV Static, TV Mixed, TV4, Spotter, and Spectator. Use **Select All** / **Clear Selection** to manage the list quickly.

After the four standard sections, a **Remembered groups** section lists every custom camera group iRaceDeck remembers (see [Custom camera files](#custom-camera-files)). The custom groups of the track you are in come first, in iRacing's order; the rest follow alphabetically and dimmed, and hovering one shows the tracks it was seen on. A custom group always starts unchecked. **Select All** checks the standard groups and this track's custom groups and leaves the other remembered groups as they are; **Clear Selection** unchecks every group. A custom group you have checked stays in the list even after you remove it from the remembered groups, so you can still uncheck it.

Not every track has every group — TV4, Spotter and Spectator in particular are only on some content, such as oval and dirt tracks, and a custom group exists only where a camera file defines it. The cycle simply skips any enabled group the session you are in doesn't have, so enabling one costs nothing on a track without it. While a session is loaded, the grid dims every group its camera file doesn't have, standard and custom alike, and hovering one says it is not on this track. You can still check a dimmed group, for the tracks that have it. If none of the enabled groups is in the session, pressing the button does nothing (the plugin log notes it).

Each button stores its own subset, so different buttons can cycle different sets. A button that has never saved a selection follows the plugin-global camera set — the one the dial's Cycle Camera mode uses — until you change its grid, which then takes precedence for that button.

#### Setting: Icon Shows

What the button's icon shows while iRacing is running. Defaults to **Next camera**.

- **Next camera** (default) — the camera group the next press will switch to, following the **Direction** setting
- **Current camera** — the camera group iRacing is on right now, the way a pit-service key shows its current value. It follows the camera however it was changed — this button, another key, a dial, or iRacing itself — and shows the group even when it isn't one of the groups this button cycles through

A custom group is shown with the shared camera-group icon and its name, as on a [Change Camera](#change-camera) button. With **Current camera**, the button is drawn greyed while it has enabled groups but none of them is in the session you are in, since a press would do nothing.

While iRacing isn't connected the button shows a grid of its enabled groups, whichever option you pick. Each button has its own setting, so one key can show where the next press goes while another shows the live camera. The setting is for keys only — on a dial the touch strip already shows the current group in the centre with its neighbours at the sides.

---

### Cycle Sub-Camera

Cycle sub-cameras within the currently active camera group (e.g., left / right / front nose variants) — the same step iRacing's own `B` / `Shift+B` keys make. The camera focus stays exactly where it is; only the shot changes, so it works the same whether a car, the pace car, or a scenic view is focused.

#### Details

- **Method:** Key binding — the one Camera Controls mode that is not an SDK command
- **Dial:** Rotation supported ([On a dial](#on-a-dial))
- **Default binding:** `B` (next) / `Shift+B` (previous) — iRacing's own defaults
- **Telemetry-aware icon:** No

#### Why this mode uses a key binding

iRacing's camera commands can change **which car** is focused and **which camera group** is active, but they have no working control over the individual camera within a group — the sim ignores that part of the command. Sub-camera stepping is only reachable through iRacing's own **Next Sub Camera** / **Previous Sub Camera** controls, so the button triggers those instead. iRacing decides which camera comes next and wraps around at the ends of the group, exactly as if you had pressed the key yourself.

Both keys are preconfigured to iRacing's defaults, so the mode works without setup — the bindings are stored the first time you open this action's Property Inspector. If you already had a Cycle Sub-Camera button before this update, open its Property Inspector once to store them (the key shows a warning icon until you do). If you have rebound these functions in iRacing, set the matching keys under **Related Key Bindings** in the Property Inspector.

#### Setting: Direction

- **Next** (default) — Pressing the button advances to the next sub-camera
- **Previous** — Pressing the button goes back to the previous sub-camera

#### Keyboard simulation

| Action | Default Key | iRacing Setting |
|--------|-------------|-----------------|
| Next sub-camera | B | Next Sub Camera |
| Previous sub-camera | Shift+B | Previous Sub Camera |

---

### Cycle Driving Camera

Cycle through the driving-style cameras (cockpit, bumper, nose, chase, etc.).

#### Details

- **Method:** iRacing API — no key binding needed
- **Dial:** Rotation supported ([On a dial](#on-a-dial))
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** No

#### Setting: Direction

- **Next** (default) — Pressing the button advances to the next driving camera
- **Previous** — Pressing the button goes back to the previous driving camera

---

### Set Camera State

Apply a predefined iRacing camera state bit flag. Useful for scripting camera setups during replays.

#### Details

- **Method:** iRacing API — no key binding needed
- **Dial:** No rotation support
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** No

#### Setting: Camera State

The numeric camera state value passed to the iRacing SDK. Integer. Defaults to `0`.

---

### Auto Group on Car Change

Let the cameras run by themselves. A press turns the automation on or off. While it is on, every time the camera moves to another car, the camera switches that car to the next camera group from the button's list, so each car you or iRacing cut to gets a fresh shot. It follows the car however it changed: a Camera Controls or Replay Control key, a dial, iRacing's own UI, iRacing's director, or a car change in a replay. The switch keeps the car and changes only the camera group.

With a Focus on Leader, Focus on Incident or Focus on Most Exciting key or dial gesture in charge, on [Replay Control](/docs/actions/view-camera/replay-control/#focus-on-leader) or on a Camera Controls key or dial still set to one, the switch changes only the camera group and iRacing keeps choosing the car, until you pick a car with a key or dial. The plugin does not see choices made on iRacing's own camera screen: a director mode turned on there ends at the first group switch, which keeps the car on screen, and a car picked there after one of these keys goes back to the director at the next switch. The plugin also lets go of the director when iRacing is closed, when the session changes, when you enter or leave a replay, and when you make a long jump with iRacing's own replay controls; after that, the next group switch keeps the car on screen until you press one of these keys again.

The automation adds no wait of its own:

- **When you pick a car with a key or dial that sends iRacing the car itself,** the car and the group change together, in a single cut. That covers the car number, position and My Car modes and the Car Selector. The exception is a pick by position while you watch a replay during a live session: away from the live edge, the group follows once iRacing shows the car, as below.
- **After any other car change,** the group follows as soon as iRacing shows the new car: Next Car, Previous Car and the Track Order dial, which press iRacing's own keys, the Focus on Leader, Incident and Most Exciting modes, and changes made in iRacing itself. In a paused replay that can take up to a fifth of a second.

A dial spun through the field, or a key held to repeat, changes the group as the cars go by, though a car on the way can be passed over: when it comes up while an earlier pick or group switch is still on its way to iRacing, or, in a paused replay, when it is shown for less than a fifth of a second.

Turning the automation on never switches the camera by itself: it waits for the next car change.

One automation runs at a time, for the whole deck. Pressing another Auto Group button, or a dial's [Auto Group on/off](#on-a-dial) gesture, takes it over with that button's or dial's own list, and only the one running it shows as on; pressing the one that runs it turns it off. Each button keeps its own list, so two buttons can hold two styles, such as a TV set and an onboard set, and a press chooses between them. Changing the list or **Pick** on the button that runs it applies at once; changing them on any other button takes effect when you press that one. It stops if you change the running button's Mode to something else.

The automation is always off when the plugin starts, so the cameras never start moving by themselves in the middle of a stream. It keeps running when you switch to another Stream Deck profile and the button leaves the screen, and it carries on into the next session if iRacing closes while it is on.

In a replay, the group switch waits for a replay jump to land like any other camera switch, and it never pushes your own camera switch aside: if a switch you made is already waiting for a jump, the automation leaves that car's group to you and skips its switch, and while a Replay Control [Jump to Fastest Lap](/docs/actions/view-camera/replay-control/#jump-to-fastest-lap) or [Jump to Race Start](/docs/actions/view-camera/replay-control/#jump-to-race-start) is under way, it waits until that has finished.

The button shows whether the automation is on with a status bar along its bottom, like the other on/off buttons: **ON** in green while this button runs it, **OFF** in red otherwise, and **N/A** in grey while the session you are in has none of the button's groups. With a [border](/docs/features/border-indicator/) enabled, the border takes the same colour. A press on an **N/A** button still turns the automation on or off.

#### Details

- **Method:** iRacing API — no key binding needed
- **Dial:** No rotation support — on a dial it is the Auto Group on/off gesture ([On a dial](#on-a-dial))
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — its status bar shows **ON**, **OFF**, or **N/A** while the session you are in has none of the button's groups

#### Setting: Pick

How the next group is chosen from the list. Defaults to **In order**.

- **In order** (default) — steps through the list in iRacing's camera-group order, from where it left off, and starts over at the end. If the camera is already in the next group, it takes the one after, so with two or more groups every car change is a new shot
- **Random** — picks any group from the list other than the one the camera is in now

With only one group available, the automation switches to it when the camera is in another group and sends nothing when the camera is already there.

#### Setting: Camera Groups

A checkbox grid of the groups the automation picks from, the same grid as [Cycle Camera](#cycle-camera)'s, with its **Remembered groups** section of custom camera groups (see [Custom camera files](#custom-camera-files)). TV1, TV2 and TV3 are ticked by default, the three groups every track has, so a new button works straight away; every other group starts unticked. Use **Select All** / **Clear Selection** to manage the list quickly.

Groups the session you are in does not have are skipped, and the grid dims them while that session is loaded; you can still tick them. If none of the ticked groups is in the session, or none is ticked, nothing is switched and the button shows **N/A** until a session that has one of them is loaded.

## On a dial

Placed on a Stream Deck+ dial or a Mirabox knob, Camera Controls becomes a camera dial for spectating and broadcasting. Turn the dial to flip through camera groups, sub-cameras or driving cameras — the dial's own **Mode** setting picks which, and the turn direction replaces the keypad cycle modes' Next / Previous setting. Each mode is a plain list, so clockwise steps to the next one. A **Reverse rotation** checkbox flips the direction of whichever mode is selected. The touch strip's top line always names the current mode; below it the main content is whatever that mode acts on — the current camera or sub-camera — flanked by what a turn in each direction would switch to, where it can be previewed. Every mode is an iRacing SDK camera command except **Cycle Sub-Camera**, which triggers iRacing's Next / Previous Sub Camera bindings (preconfigured to `B` / `Shift+B` — see the [keypad mode](#cycle-sub-camera)). The Property Inspector automatically shows the dial settings (instead of the keypad Mode) when the instance sits on a dial. See [Dials](/docs/features/dials/) for how the shared dial gestures work.

To turn from car to car, use the [Replay Control dial](/docs/actions/view-camera/replay-control/#on-a-dial): its Track Order, Cars by Number and Cars by Position modes work live and in a replay. A Camera Controls dial already set to one of its old car modes or gestures keeps working (see [Moved to Replay Control](#moved-to-replay-control)).

#### Details

- **Method:** iRacing API for every mode except Cycle Sub-Camera, which uses key bindings — the dial reuses the same dispatch as the keypad cycle modes, so both surfaces behave identically
- **Dial:** Rotating cycles the selected target one step at a time — clockwise to the next camera, counter-clockwise to the previous one — and the **Reverse rotation** setting flips the selected mode's direction. Turned one detent at a time, every detent is a step; a fast spin moves fewer steps than it turned, since the camera changes only after iRacing has shown the last one
- **Default binding:** `B` / `Shift+B` in Cycle Sub-Camera mode (iRacing's own defaults); none in the other modes
- **Telemetry-aware icon:** Yes — the touch strip is a live carousel of the current camera and, where they can be previewed, its neighbours from telemetry, falling back to a mode label when out of a session

#### Controls

- **Elgato Stream Deck+** — dial rotation, a press (short or long), and a touchscreen carousel that always shows. A touchscreen tap or long tap runs its own configured Tap Display / Long Touch gesture.
- **Mirabox knob** — turn and push, with the same carousel drawn on the screen above the knob; the Push slot only (see [Dials](/docs/features/dials/#mirabox-knobs)).

#### Setting: Mode

Which target the dial cycles. A dial you place starts on **Cycle Camera**. A dial placed before the car modes moved to Replay Control, and never set to another Mode since, keeps the Mode it started on then, **Cycle by Car #**.

- **Cycle Camera** (default) — steps through the camera groups (Nose, Cockpit, TV1, …). Only the groups you enable in the **Camera Groups** selector take part — the plugin-global camera set (keypad Cycle Camera buttons without their own per-button selection follow it too).
- **Cycle Sub-Camera** — steps through the sub-cameras within the active group, leaving the camera focus untouched. A binding-driven dial mode (see the [keypad mode](#cycle-sub-camera)); if its bindings are cleared, the touch strip shows the missing-binding warning instead of the camera carousel
- **Cycle Driving Camera** — steps through the driving-style cameras

The touch strip's small top line always names the current mode (`CAMERA`, `SUB-CAMERA` or `DRIVING CAM`). Below it, the main content is whatever that mode acts on:

- **Cycle Camera** — the current camera group's icon and name in the centre, flanked by the smaller dimmed neighbour groups from your enabled set — each side shows exactly what a turn that way would switch to.
- **Cycle Sub-Camera** — the current camera's name within the focused group, flanked by the adjacent cameras. iRacing owns the actual stepping order, so treat the side names as a guide to the group's camera list rather than a guarantee of where the next detent lands.
- **Cycle Driving Camera** — the current camera group's icon and name only. Driving cycling hands the next group to iRacing to resolve, so there is no neighbour to preview.

Everything is drawn in a per-mode accent colour you can override (border, label, value, background) in the **Dash Box Appearance** section of the dial settings. Out of a session the strip falls back to a plain mode label (`CAMERA`, `SUB-CAMERA`, `DRIVING CAM`).

#### Setting: Reverse Rotation

Flips the turn direction of the selected mode. Off by default, which gives the standard mapping: clockwise steps to the next camera in the list. Check it if you prefer the opposite on this dial. The touch-strip previews always follow the effective direction.

#### Setting: Camera Groups (Cycle Camera)

When the dial mode is **Cycle Camera**, a checkbox grid lets you pick which camera groups the dial cycles through and previews on the carousel. This is the **plugin-global camera set** — every dial shares it, and keypad Cycle Camera buttons follow it too until a button saves its own per-button selection. Use **Select All** / **Clear Selection** to manage it quickly. It lists the same groups as the keypad grid, its **Remembered groups** section of custom camera groups included (see [Custom camera files](#custom-camera-files)): TV Static, TV Mixed, TV4, Spotter, Spectator and every custom group start unchecked, and an enabled group the session doesn't have is dimmed in the grid and skipped, both when turning and in the carousel. A custom group shows on the carousel with the shared camera-group icon and its name.

#### Setting: Press Action / Long Press

What a short or long press of the dial button does, chosen from:

- **Change Camera** — switches to the next camera angle
- **Auto Group on/off** — turns [Auto Group on Car Change](#auto-group-on-car-change) on or off, with this dial's own list (see [Auto Group Camera Groups](#setting-auto-group-camera-groups--pick) below)
- **None** (default) — does nothing

Both default to **None** (blind-safe). A press is classified when you release the dial — a hold past the [Long-press threshold](/docs/features/dials/#the-long-press-threshold) fires the Long Press action. Turning the dial while pressed cycles the target (a "push + turn") and never fires the press action. On a Mirabox knob, the same choices are offered on Push. The Focus My Car, Focus on Leader, Focus on Incident and Focus on Most Exciting gestures are now on the [Replay Control dial](/docs/actions/view-camera/replay-control/#setting-press-action--long-press).

With Long Press set to **Auto Group on/off**, holding past the threshold shows `AUTO ON` or `AUTO OFF`, whichever the release will do, so you can let go on the change — see [Seeing the outcome before you let go](/docs/features/dials/#seeing-the-outcome-before-you-let-go). Change Camera shows nothing while held.

#### Setting: Tap Display / Long Touch

Optional touch-strip gestures (Stream Deck+ only), each over the same set { Change Camera, Auto Group on/off, None }. Both default to **None** for VR safety. A Long Touch shows nothing while you hold it, since the Stream Deck app reports a touch only once it has ended.

#### Setting: Auto Group Camera Groups / Pick

Shown while any of the dial's gestures is set to **Auto Group on/off**. They are the dial's own list and pick order for [Auto Group on Car Change](#auto-group-on-car-change), apart from the dial's Camera Groups for Cycle Camera and from every button's, so a dial and a button can run different styles. **Pick** defaults to **In order**, and **Auto Group Camera Groups** has TV1, TV2 and TV3 ticked by default; both work as on the [button](#setting-pick).

The automation the dial starts is the same single one a button starts: pressing the gesture again turns it off, and an Auto Group button or another dial takes it over. While this dial runs it, its touch strip (or the screen above a Mirabox knob) shows a small **A** badge in the top-right corner. Changing the dial's list or Pick applies at once while it runs, and setting every gesture on the dial to something other than Auto Group on/off turns it off.
