---
title: Deprecated Actions and Modes
description: Keys for actions and modes that are being replaced show a small badge, keep working as before, and say in their Property Inspector what to use instead.
---

Some older iRaceDeck actions and modes are being replaced by newer ones that do the same job. A key you set up with one of them keeps working, but it is marked, so you can move it to the replacement whenever it suits you.

## What You See

- **On the key** — a small badge in the top-right corner. The top-left corner is the [disconnected badge](/docs/getting-started/settings/#disconnected-keys), so a key can show both at once.
- **In the Property Inspector** — a banner at the top naming the action and the Mode that replace it, and the steps to swap the key. The banner always shows, even when you hide the badges.

A deprecated key works exactly as it did before: no popup, no confirmation and no extra press. It will be removed in a future release, which is why the badge is there. The old actions are no longer offered in your deck software's actions list, so the keys you already have are the only place you will meet them.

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

Replay Control has no key that only plays: its Play / Pause key toggles, pausing a replay that is moving and playing one that is paused. Replay Control's Stop pauses, exactly as the old Pause key did.

Replay Navigation's **Set Play Position**, **Search Session Time** and **Erase Tape** have no Replay Control Mode, so keys set to them show no badge and keep working as they are.

### Camera Cycle (Legacy)

The whole action is replaced by [Camera Controls](/docs/actions/view-camera/camera-focus/), which has the same Modes and settings. Set the new key up the same way as the old one.

## Swapping a Key

1. Add the replacement action, named in the banner and the table above, to your deck in place of the old key.
2. Set its **Mode** to the one the banner names. For Camera Cycle (Legacy), give it the same Mode and settings the old key had.
3. Copy over anything else you changed on the old key, such as its title or colours.
4. Remove the old key.

Once no key on your deck uses a deprecated action or Mode, no badge shows. Moving an existing key to a Mode that is not being replaced clears its badge and banner too.

## Hiding the Badges

The badges are on by default. To hide them on every key, open the [Settings window](/docs/getting-started/settings/), go to the **Appearance** tab, open **Deprecated Keys** and turn off **Show deprecation badges**. The keys still work, and their Property Inspector still shows the banner.
