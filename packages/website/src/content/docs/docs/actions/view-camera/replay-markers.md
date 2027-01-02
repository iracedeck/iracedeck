---
title: Replay Markers
description: Mark a moment while you drive or watch, and jump back to it in the replay.
sidebar:
  badge:
    text: "5 modes"
    variant: tip
---

Replay Markers lets you bookmark moments of a session and come back to them in the replay. Press **Add Marker** from the car the moment something happens — a close call, a pass, a mistake you want to review — and later, in the replay, press **Previous Marker** or **Next Marker** to jump straight there. Adding and deleting work the same while driving and while watching a replay, including the replay of the session you are in right now; the jumps work in the replay only, because iRacing accepts replay commands only when you are out of the car.

A marker is a position in iRacing's replay recording. Jumping to one uses iRacing's own replay commands, so it needs no key binding.

On a Stream Deck+ dial or a Mirabox knob, Replay Markers becomes a marker dial: turn it to step through the markers and press it to add one — see [On a dial](#on-a-dial).

## Where markers are kept

iRaceDeck saves each session's markers to its own file, so they are still there when you open the saved replay days later:

```text
%LOCALAPPDATA%\iRaceDeck\Replay\<ecosystem>\session_<SubSessionID>.json
```

`<ecosystem>` is `Stream Deck`, `Mirabox` or `Ulanzi`, depending on which app runs the plugin, and `<SubSessionID>` is iRacing's id for the session. A saved replay file reports the same id as the live session it was recorded from, which is how its markers are found again. Each file names the track, series and session start, so you can tell the files apart when browsing the folder.

Each deck app keeps its own file, so markers set from one app are not seen by another: a marker added from the Stream Deck app does not show up in Ulanzi Studio, and the other way round. That is deliberate — with two deck apps running at the same time, a shared file would have each overwrite the other's markers.

A marker set live lands about one second earlier than its moment when you watch the saved replay file. That is deliberate: every jump arrives a little before the moment, never after it.

:::note
Offline sessions (test drives and AI races) have no session id, so their markers are kept in memory only. They work for that session and its in-session replay, but they are gone once you leave the session, and no file is written.
:::

## Markers at your own incidents

iRaceDeck can add a marker by itself whenever you get an incident while you drive. It is off by default: pick a level under **Incident markers** in the [Settings window](/docs/getting-started/settings/#general), on the **General** tab.

- **Off** — no automatic markers.
- **1x and up** — every incident gets a marker.
- **2x and up** — skips off-tracks.
- **4x and up** — heavy contact only.

Incident points you gain within ten seconds of the first one count as one incident, so an off-track that ends in a spin is one 2x incident with one marker, not two. The marker lands five seconds before the incident began, so a jump to it shows the lead-up. It is added as soon as the incident reaches your level, and keeps the count it had then: at **1x and up**, that off-track's marker reads `1x`. If a marker is already within one second of that spot, the moment is marked already: no second one is added, and the existing marker keeps its own kind.

An automatic marker is an ordinary marker: **Next Marker**, **Previous Marker**, **Delete Marker** and the dial treat it like one you added yourself, and one you delete stays deleted. Only your own incidents are marked, never another car's, and a change of level applies from the next incident. Change it within ten seconds of an incident, and that incident can miss its marker, or get back one you deleted, if it grows further. No Replay Markers key is needed on the deck for the markers to be added.

## The marker's car and camera

Every marker remembers whose moment it is. A jump can bring that car back on screen, so you can go from one car's pass to another car's mistake with a single key. It is off by default: pick an option under **Marker jump camera** in the [Settings window](/docs/getting-started/settings/#general), on the **General** tab.

- **Keep current** — a jump leaves the camera alone.
- **Marker's car** — a jump shows the marker's car, in the camera on screen.
- **Marker's car and camera** — a jump shows the marker's car in the camera the marker was added in, such as TV1 or Chase.

What a marker remembers depends on where you add it:

| Where you add it | Car | Camera |
| --- | --- | --- |
| While you drive | Your own | None |
| In a replay | The car on camera | The camera on screen |
| In the garage, or watching live | The car on camera | None |
| By itself, at [your own incident](#markers-at-your-own-incidents) | Your own | None |

A marker without a camera keeps the one on screen, and so does one whose camera the session doesn't have. Markers from before version 3.14 remember neither, so a jump to them leaves the camera alone, as does one to a car that is no longer in the session's list. All later markers remember both whatever the setting says, so you can change your mind and it works for the markers you already have.

The camera changes once the replay has arrived, before it starts playing again. A car or camera you pick while the jump is still on its way comes after it, so your pick stays. One you pick while the press still waits for a search to land does not. With Camera Controls' **Auto Group on Car Change** on, **Marker's car** brings the next camera of your list along, and **Marker's car and camera** uses the marker's own.

To change what a marker remembers, delete it and add it again.

## Manual or incident

Each key shows what kind of marker its press acts on, as a coloured band across the marker: red with the incident count, such as `4x`, for one added at an incident, and blue with a pressing hand for one somebody added with a button. Markers saved before iRaceDeck recorded where they came from count as added by hand.

- **Next Marker** and **Previous Marker** show the marker a press would jump to. With no marker in that direction the key is grey and has no band.
- **Delete Marker** shows the marker a press would delete, in the replay and from the car. With none in reach the key is grey and has no band.
- **Add Marker** always shows the hand.
- **Add / Delete Marker** follows whichever of the two it shows.

**The dial** shows the marker you are watching instead, on a small line under the count: `INCIDENT 2x` or `MANUAL`, from the marker's own moment until ten seconds past it.

The band is the key's **Graphic 2** colour. Set your own, for one key or for all keys, and it replaces both the red and the blue; the count or the hand still tells the two apart, and turns dark on a light colour. See [Icon colors](/docs/features/icon-colors/).

## What a pressed key shows

A Next Marker or Previous Marker key you pressed shows what became of the jump, the same way as the [Replay Control](/docs/actions/view-camera/replay-control/#what-a-pressed-key-shows) keys: a ring of dots going round while the replay is on its way to the marker, three still dots while the press waits for another jump or search to land (pressing again while it waits steps on once more from where it lands), and a red cross for a second when the jump did not land. A jump to a nearby marker lands at once, so the dots only flash; a marker hours away in a long replay keeps them turning until the replay arrives. On the marker dial, the same marks appear at the left end of the dial screen's bottom line.

## Modes

Select the mode from the **Mode** dropdown in the Property Inspector.

### Add Marker

Adds a marker a few seconds before the current moment — by default 5 seconds back, so pressing it right after something happens still catches the lead-up. From the car the current moment is the live end of the recording; in a replay it is the frame on screen.

A marker within one second of an existing one is not added twice. When a marker is added, the key briefly shows **MARKER ADDED**; a press that adds nothing shows nothing.

#### Details

- **Method:** Stored by iRaceDeck — no iRacing command
- **Dial:** No rotation support
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** No

#### Setting: Seconds Back

How many seconds before the current moment the marker is placed. Defaults to **5**, range **0–60** whole seconds. The marker never goes before the start of the recording.

:::tip
The setting is per key, so one deck can carry both kinds: a key with a longer value (say 15 seconds) for marking a moment you just survived in a race, and a key set to 0 for marking exactly the frame on screen while reviewing a replay.
:::

---

### Delete Marker

Removes the marker nearest the current moment, if one is within the key's **Delete Window** of it — 10 seconds by default — or within that window of where you pressed **Add Marker** for it. From the car that reaches a marker you added moments ago, however far back it was set; in a replay it reaches the marker you just jumped to while its moment is playing. There is no confirmation step — the Delete Window already limits what a press can reach.

When a marker is deleted, the key briefly shows **MARKER DELETED**; a press with no marker in reach shows nothing.

The key turns grey whenever a press would delete nothing — no marker within its Delete Window, iRacing not running, or no replay position — the same look as [Next Marker](#next-marker) and [Previous Marker](#previous-marker), your colour and title overrides kept, only faded. Unlike those two it works from the car as well: right after you press an Add Marker key, the Delete key lights up for the length of its window and then greys again. In a replay it lights up as a marker comes within the window and greys once the replay has played on past it.

#### Details

- **Method:** Stored by iRaceDeck — no iRacing command
- **Dial:** No rotation support
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — greyed out while there is no marker within its Delete Window, and shows whether the marker it would delete is [manual or from an incident](#manual-or-incident)

#### Setting: Delete Window

How far from the current moment, in seconds, a press reaches for a marker — measured to the marker itself and to the moment its Add Marker key was pressed, whichever is nearer. Defaults to **10**, range **1–60** whole seconds; a value outside the range is brought into it, and a cleared field uses the default. A smaller window guards better against deleting the wrong marker when you mark moments close together; a larger one reaches a marker you passed a while ago.

---

### Add / Delete Marker

One key for both: it shows and does **Delete Marker** while a marker is within its **Delete Window**, and **Add Marker** otherwise. The icon and title switch as the replay plays or you drive, so the key always says what a press will do, using the same artwork and titles as the Add Marker and Delete Marker keys. A press does what the key shows at that moment.

While you drive, a marker added [at an incident](#markers-at-your-own-incidents) never turns this key to Delete, so pressing it after a crash never removes the automatic marker. When the key shows Add, the press adds your own marker, unless that would land within one second of the automatic one: then the moment is marked already, and the key shows nothing. When it shows Delete, that is for a marker you added yourself, and the press deletes that one. A Delete Marker key does reach it, and in the replay this key does too.

Right after you add a marker with it, that new marker is within the window, so the key shows **Delete** — an undo for a mistaken press — until the window has passed, and then goes back to **Add**. To mark two moments close together, wait for the key to read Add again, use a separate Add Marker key, or set a shorter Delete Window. Pressing twice quickly from Add never adds and then deletes: the second press adds too, and at normal speed it lands within a second of the first marker and is refused, so you get one marker — in a replay playing faster than normal, the two presses can be far enough apart in the recording to add two.

The key briefly shows **MARKER ADDED** or **MARKER DELETED**, the same as the single-purpose keys; a press that changes nothing shows nothing. It never turns grey: without iRacing it shows the plain Add look.

:::note
With **Seconds Back** equal to or larger than **Delete Window**, a press on the Add look can place the new marker within one second of a marker that is outside the window. That press is refused as a duplicate and shows nothing, exactly as an Add Marker key's duplicate press does. Keep Seconds Back below Delete Window to avoid it.
:::

#### Details

- **Method:** Stored by iRaceDeck — no iRacing command
- **Dial:** No rotation support
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — switches between the Add and Delete looks as a marker comes within or leaves its Delete Window, and the Delete look shows whether the marker it would delete is [manual or from an incident](#manual-or-incident)

#### Setting: Seconds Back

How many seconds before the current moment a marker added by this key is placed. Defaults to **5**, range **0–60** whole seconds, as on the [Add Marker](#add-marker) key.

#### Setting: Delete Window

How far from the current moment, in seconds, the key reaches for a marker to delete — measured to the marker itself and to the moment it was added, whichever is nearer — and so how long the key shows Delete. Defaults to **10**, range **1–60** whole seconds, as on the [Delete Marker](#delete-marker) key.

---

### Next Marker

Jumps the replay to the next marker after the current moment. A marker less than one second ahead is skipped, so pressing again moves on to the one after instead of landing on the marker you just reached. With no marker ahead, nothing happens. It works in the replay: from the car, open the replay first.

What the replay does once it has arrived is set by **Replay jump playback** in the [Settings window](/docs/getting-started/settings/#general), on the **General** tab. With the default, **Remember state**, it carries on exactly as it was before the press: a paused replay stays paused on the marker, and a replay that was playing, in slow motion, fast-forwarding or rewinding continues at the same speed from there. **Play** always plays from the marker at normal speed, and **Stopped** always pauses on it. A replay that is moving is paused for the jump, and the setting is applied only once it has arrived. The jump is waited for as long as iRacing is still getting there, however far away the marker is; if the replay stops short of it and stays there for three seconds (or four times **Fastest Lap Search Delay**, if that is longer), it is left paused where it stopped, whatever the setting says. A Replay Control or Camera Controls key press or dial input made while the jump is still landing acts once it has landed: a Frame Jog turn steps from the marker and leaves the replay paused there, Play / Pause plays or pauses there, and a camera switch, from either action or from a Car Selector car key, goes out once the replay is on the marker. A second marker jump takes over instead, and remembers the state from before the first. A Previous or Next press made while a Replay Control Lap, Session or Incident search is still running waits for the search to land and moves on from where it landed.

The key turns grey whenever a press would do nothing — no marker ahead, not in a replay, or iRacing not running — and comes back as the replay plays or a marker is added. The grey look keeps your colour and title overrides, only faded.

#### Details

- **Method:** iRacing API
- **Dial:** Turning the dial clockwise jumps to the next marker — see [On a dial](#on-a-dial) below
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — greyed out while there is no marker to jump to, and shows whether that marker is [manual or from an incident](#manual-or-incident)

#### Settings

- No additional settings

---

### Previous Marker

Jumps the replay to the previous marker before the current moment. Pressed within two seconds of reaching a marker, while its moment is still playing, it goes to the marker before that one, the way a media player's previous-track button does, so markers set close together are each reached in turn. With no marker behind, nothing happens. It works in the replay: from the car, open the replay first — iRacing accepts replay commands only when you are out of the car, so a press from the car sends nothing.

After the jump the replay carries on as **Replay jump playback** says, exactly as described for [Next Marker](#next-marker): by default as it was before the press, so a paused replay stays paused on the marker.

Like **Next Marker**, the key turns grey whenever a press would do nothing: no marker behind, not in a replay, or iRacing not running.

#### Details

- **Method:** iRacing API
- **Dial:** Turning the dial counter-clockwise jumps to the previous marker — see [On a dial](#on-a-dial) below
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — greyed out while there is no marker to jump to, and shows whether that marker is [manual or from an incident](#manual-or-incident)

#### Settings

- No additional settings

## On a dial

Placed on a Stream Deck+ dial or a Mirabox knob, Replay Markers becomes a marker dial. Turning the dial steps through the session's markers in the replay — clockwise to the next marker, counter-clockwise to the previous one — and a press adds a marker, from the car or in the replay. It needs no key binding. Rotation always steps through the markers, so there is no dial **Mode** dropdown; the Property Inspector automatically shows the dial settings below (instead of the keypad Mode and Seconds Back) when the instance sits on a dial. See [Dials](/docs/features/dials/) for how the shared dial gestures work.

Each detent is one marker. A turn lands on the same marker the **Next Marker** and **Previous Marker** keys would from the same moment: a marker less than one second ahead is skipped, and turning back within two seconds of reaching a marker goes to the one before it. A fast spin walks as many markers as the dial reports detents, with no limit, and stops at the first or last marker rather than wrapping around to the other end of the list. However fast you spin, the replay gets a single jump, to the last marker reached, and a quick second turn carries on from the marker you just jumped to even before the replay has caught up there. After a turn the replay carries on as **Replay jump playback** says, the same as after a key press — see [Next Marker](#next-marker). Turns in quick succession remember the state from before the first one, so turning quickly through several markers while the replay plays ends with it playing at the last marker. Turning the dial also stops a running [Jump to Fastest Lap](/docs/actions/view-camera/replay-control/#jump-to-fastest-lap) search, so your jump stands.

Turning only works in the replay. iRacing accepts replay commands only when you are out of the car, so from the car a turn sends nothing — open the replay first. With no marker in the direction you turn, nothing happens either.

#### Details

- **Method:** iRacing API for the jumps; Add Marker and Delete Marker are stored by iRaceDeck — no iRacing command
- **Dial:** Rotating jumps to the next marker (clockwise) or the previous marker (counter-clockwise), one marker per detent with no cap on a fast spin, stopping at the ends of the list; works in the replay only
- **Default binding:** No keyboard binding
- **Telemetry-aware:** Yes — the display shows the marker count, which marker is playing, whether it is manual or from an incident, and which way a turn can jump

#### Controls

- **Elgato Stream Deck+** — dial rotation, a press (short or long), and a touchscreen that shows the marker count. Pushing and turning at the same time steps through the markers like a plain turn, and the release then fires nothing. A touchscreen tap or long tap runs its own configured Tap Display / Long Touch action.
- **Mirabox knob** — turn and push, with the same display drawn on the screen above the knob; the Push slot only, so to delete markers from a knob set **Press Action** to **Delete Marker** (see [Dials](/docs/features/dials/#mirabox-knobs)).

#### Touch strip

The touch strip (and the screen above a Mirabox knob) shows a "dash box" labelled `MARKERS`:

- **`k / N`** — in the replay, while the moment of marker *k* of *N* is playing: at the marker or up to two seconds past it.
- **`N`** — the number of markers in the session, anywhere else.
- **`NONE`** — the session has no markers yet.
- **Arrows** — the left and right arrows beside the label light up when a counter-clockwise or clockwise turn would jump, and stay dimmed when it would do nothing. From the car both stay dimmed, because no turn can jump from there.
- **Caption** — from the car, when **Press Action** is **Add Marker**, a small line under the count reads `ADD −5 s` (with your **Seconds Back**), so you can see what a press will do while driving. In the replay the same line reads `INCIDENT 2x` or `MANUAL` for the marker you are watching — see [Manual or incident](#manual-or-incident).

After a press, the value briefly shows `ADDED k / N` or `DELETED` for one second; a press that adds or deletes nothing shows nothing. The whole box dims while iRacing is not running or reports no replay position. You can override the border, label, value, and background colors in the **Dash Box Appearance** section of the dial settings.

#### Setting: Seconds Back

How many seconds before the current moment a marker added from the dial is placed. Defaults to **5**, range **0–60** whole seconds — the dial's own value, separate from any key's. From the car the current moment is the live end of the recording; in a replay it is the frame on screen.

#### Setting: Delete Window

How far from the current moment, in seconds, a Delete Marker run from the dial reaches — by any gesture set to Delete Marker, and in the `DELETE k / N` preview while you hold the dial. Measured to the marker itself and to the moment its Add was pressed, whichever is nearer. Defaults to **10**, range **1–60** whole seconds — the dial's own value, separate from any key's. It shows on a Mirabox knob too, whose **Press Action** can be Delete Marker.

#### Setting: Press Action / Long Press

What a short or long press of the dial button does, chosen from:

- **Add Marker** (default for **Press Action**) — adds a marker **Seconds Back** before the current moment, exactly like the [Add Marker](#add-marker) key. It works from the car as well as in the replay, which is why it is the press default.
- **Delete Marker** (default for **Long Press**) — removes the nearest marker within the dial's **Delete Window** of the current moment, exactly like the [Delete Marker](#delete-marker) key.
- **None** — does nothing.

A press is classified when you release the dial — a hold past the [Long-press threshold](/docs/features/dials/#the-long-press-threshold) fires the Long Press action. Hold past the threshold and the strip previews what letting go will do: `DELETE k / N` for the marker that would go, or `ADD −5 s` when Long Press is set to Add Marker. When the release would do nothing — no marker within the dial's **Delete Window**, a marker that would duplicate one already there, or no data from iRacing — the strip stays as it is. See [Seeing the outcome before you let go](/docs/features/dials/#seeing-the-outcome-before-you-let-go). Long Press is Stream Deck+ only.

#### Setting: Tap Display / Long Touch

Optional touch-strip gestures (Stream Deck+ only), each over { Add Marker, Delete Marker, None }. Both default to **None** for VR safety.
