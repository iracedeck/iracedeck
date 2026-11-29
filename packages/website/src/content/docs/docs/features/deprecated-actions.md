---
title: Deprecated Actions and Modes
description: Keys and dials for actions and modes that are being replaced show a small badge, keep working as before, and say in their Property Inspector what to use instead.
---

Some older iRaceDeck actions and modes are being replaced by newer ones that do the same job. A key you set up with one of them keeps working, but it is marked, so you can move it to the replacement whenever it suits you.

## What You See

- **On the key** — a small badge in the top-right corner. The top-left corner is the [disconnected badge](/docs/getting-started/settings/#disconnected-keys), so a key can show both at once.
- **On a dial** — the same badge in the top-right corner of the dial's screen, on a Stream Deck + touch strip and on a Stream Dock knob's screen.
- **In the Property Inspector** — a banner at the top naming the action and the Mode that replace it, and the steps to swap the key. The banner always shows, even when you hide the badges.

A deprecated key or dial works exactly as it did before: no popup, no confirmation and no extra press. It will be removed in a future release, which is why the badge is there. The old actions are no longer offered in your deck software's actions list, so the keys you already have are the only place you will meet them.

## What Is Being Replaced

### Replay Transport, Replay Speed and Replay Navigation

All three are replaced by [Replay Control](/docs/actions/view-camera/replay-control/), which does transport, speed and navigation in one action. Pick the Mode from this table:

| Old action | Old Mode | Replay Control Mode |
|------------|----------|---------------------|
| Replay Transport | Play | [Play / Pause](/docs/actions/view-camera/replay-control/#play--pause) (toggles: it also pauses a moving replay) |
| Replay Transport | Pause | [Stop](/docs/actions/view-camera/replay-control/#stop) |
| Replay Transport | Stop | [Stop](/docs/actions/view-camera/replay-control/#stop) |
| Replay Transport | Fast Forward | [Fast Forward](/docs/actions/view-camera/replay-control/#fast-forward) |
| Replay Transport | Rewind | [Rewind](/docs/actions/view-camera/replay-control/#rewind) |
| Replay Transport | Slow Motion | [Slow Motion](/docs/actions/view-camera/replay-control/#slow-motion) |
| Replay Transport | Frame Forward | [Frame Forward](/docs/actions/view-camera/replay-control/#frame-forward) |
| Replay Transport | Frame Backward | [Frame Backward](/docs/actions/view-camera/replay-control/#frame-backward) |
| Replay Speed | Increase Speed | [Increase Speed (Slow-Mo)](/docs/actions/view-camera/replay-control/#increase-speed) |
| Replay Speed | Decrease Speed | [Decrease Speed (Slow-Mo)](/docs/actions/view-camera/replay-control/#decrease-speed) |
| Replay Navigation | Next Session | [Next Session](/docs/actions/view-camera/replay-control/#next-session) |
| Replay Navigation | Previous Session | [Previous Session](/docs/actions/view-camera/replay-control/#previous-session) |
| Replay Navigation | Next Lap | [Next Lap](/docs/actions/view-camera/replay-control/#next-lap) |
| Replay Navigation | Previous Lap | [Previous Lap](/docs/actions/view-camera/replay-control/#previous-lap) |
| Replay Navigation | Next Incident | [Next Incident](/docs/actions/view-camera/replay-control/#next-incident) |
| Replay Navigation | Previous Incident | [Previous Incident](/docs/actions/view-camera/replay-control/#previous-incident) |
| Replay Navigation | Jump to Start | [Jump to Beginning](/docs/actions/view-camera/replay-control/#jump-to-beginning) |
| Replay Navigation | Jump to End | [Jump to Live](/docs/actions/view-camera/replay-control/#jump-to-live) |

Replay Control's Play / Pause key toggles, pausing a replay that is moving and playing one that is paused; for a key that only plays, use Set Speed at 1x. Replay Control's Stop pauses, exactly as the old Pause key did.

Replay Navigation's **Set Play Position**, **Search Session Time** and **Erase Tape** have no Replay Control Mode, so keys set to them show no badge and keep working as they are.

### Camera Controls

Choosing which car the camera watches has moved from [Camera Controls](/docs/actions/view-camera/camera-focus/) to [Replay Control](/docs/actions/view-camera/replay-control/), which does it live and in a replay. A Camera Controls key or dial already set to one of these keeps working, and shows the badge; every other Camera Controls Mode stays where it is.

On a key, pick the Replay Control Mode from this table. Cycle Car and Cycle by Track Order become two Modes each, one per **Direction**:

| Camera Controls Mode | Direction | Replay Control Mode |
|----------------------|-----------|---------------------|
| Cycle Car | Next | [Next Car (Number Order)](/docs/actions/view-camera/replay-control/#next-car-number-order) |
| Cycle Car | Previous | [Previous Car (Number Order)](/docs/actions/view-camera/replay-control/#previous-car-number-order) |
| Cycle by Track Order | Next | [Next Car](/docs/actions/view-camera/replay-control/#next-car) |
| Cycle by Track Order | Previous | [Previous Car](/docs/actions/view-camera/replay-control/#previous-car) |
| Focus Your Car | | [Jump to My Car](/docs/actions/view-camera/replay-control/#jump-to-my-car) |
| Focus on Leader | | [Focus on Leader](/docs/actions/view-camera/replay-control/#focus-on-leader) |
| Focus on Incident | | [Focus on Incident](/docs/actions/view-camera/replay-control/#focus-on-incident) |
| Focus on Most Exciting | | [Focus on Most Exciting](/docs/actions/view-camera/replay-control/#focus-on-most-exciting) |
| Switch by Position | | [Switch by Position](/docs/actions/view-camera/replay-control/#switch-by-position) |
| Switch by Car Number | | [Switch by Car Number](/docs/actions/view-camera/replay-control/#switch-by-car-number) |
| Focus Car (pick from grid) | | [Focus Car (pick from grid)](/docs/actions/view-camera/replay-control/#focus-car-pick-from-grid) |

A Camera Cycle (Legacy) key set to one of these Modes points at Replay Control too, rather than at Camera Controls.

On a dial, use a [Replay Control dial](/docs/actions/view-camera/replay-control/#on-a-dial):

| Camera Controls dial | Replay Control dial |
|----------------------|---------------------|
| Mode: Cycle by Car # | Mode: [Cars by Number](/docs/actions/view-camera/replay-control/#cars-by-number-and-cars-by-position) |
| Mode: Cycle by Race Position | Mode: [Cars by Position](/docs/actions/view-camera/replay-control/#cars-by-number-and-cars-by-position) |
| Mode: Cycle by Track Order | Mode: [Track Order](/docs/actions/view-camera/replay-control/#track-order) |
| Gesture: Focus My Car | Gesture: [Jump to My Car](/docs/actions/view-camera/replay-control/#setting-press-action--long-press) |
| Gesture: Focus on Leader | Gesture: [Focus on Leader](/docs/actions/view-camera/replay-control/#setting-press-action--long-press) |
| Gesture: Focus on Incident | Gesture: [Focus on Incident](/docs/actions/view-camera/replay-control/#setting-press-action--long-press) |
| Gesture: Focus on Most Exciting | Gesture: [Focus on Most Exciting](/docs/actions/view-camera/replay-control/#setting-press-action--long-press) |

A gesture is any of Push, Long Press, Tap Display and Long Touch: the badge shows when any of them is set to a moved gesture, and the new dial takes the Replay Control gesture in the same place.

A Camera Controls dial on Cycle Camera, Cycle Sub-Camera or Cycle Driving Camera keeps that Mode: only a moved gesture on it is being replaced. Keep the dial, put the gesture on a Replay Control dial, and set the old slot to None.

### Camera Cycle (Legacy)

The whole action is replaced by [Camera Controls](/docs/actions/view-camera/camera-focus/), which has the same Modes and settings. Set the new key up the same way as the old one. If the key is set to one of the car Modes that moved to Replay Control, its banner names Replay Control instead; see the table above.

## Swapping a Key

1. Add the replacement action, named in the banner and the tables above, to your deck in place of the old key or dial.
2. Set what the banner names, the **Mode** or on a dial a gesture slot (Press Action, Long Press, Tap Display or Long Touch), to the value it names; a moved gesture goes in the same slot it held. For Camera Cycle (Legacy) on a Mode that stays in Camera Controls, give it the same Mode and settings the old key had; on a car Mode that moved to Replay Control, use the Mode the banner names.
3. Copy over anything else you changed on the old key or dial, such as its title or colours, and on a dial every gesture it uses, not only the one the banner names. Auto Group on/off and Change Camera have no Replay Control gesture: keep them on a Camera Controls dial set to Cycle Camera, Cycle Sub-Camera or Cycle Driving Camera.
4. Remove the old key or dial.

If only a dial's gesture moved, keep the dial: put the gesture on a Replay Control dial and set the old slot to None, rather than removing the dial.

Once no key or dial on your deck uses a deprecated action, Mode or gesture, no badge shows. Moving an existing key or dial off every deprecated Mode and gesture it uses clears its badge and banner too; a Camera Cycle (Legacy) key keeps them whatever its Mode, until you replace it.

## Hiding the Badges

The badges are on by default. To hide them on every key and dial, open the [Settings window](/docs/getting-started/settings/), go to the **Appearance** tab, open **Deprecated Keys** and turn off **Show deprecation badges**. The keys and dials still work, and their Property Inspector still shows the banner.
