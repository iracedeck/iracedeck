---
title: Key Bindings
description: How keyboard shortcuts and SimHub Control Mapper roles work in iRaceDeck.
---

Many iRaceDeck actions use keyboard shortcuts to control iRacing. These shortcuts are fully customizable to match your iRacing configuration. As an alternative, bindings can also trigger [SimHub Control Mapper](https://github.com/SHWotever/SimHub/wiki/Control-Mapper-plugin) roles.

## Global Key Bindings

Key bindings in iRaceDeck are **global** — they are shared across all instances of an action type. If you change a key binding on one Black Box Selector button, that change applies to every Black Box Selector on your device.

This means you only need to configure your key bindings once, not per button.

## Customizing Key Bindings

Each action that uses keyboard shortcuts has a **Related Key Bindings** section in the Property Inspector (the settings panel on the right side of the software). Open the collapsible section to see all configurable key bindings for that action type.

The defaults match iRacing's default key configuration. If you've changed your iRacing key bindings, update the matching iRaceDeck bindings to keep them in sync.

## Binding Modes: Keyboard vs SimHub

Each key binding has a small icon dropdown on the left side that lets you switch between two modes:

- **Keyboard** (default) — sends a keyboard shortcut to iRacing
- **SimHub** — triggers a SimHub Control Mapper role instead

### When to use SimHub mode

SimHub Control Mapper lets you map physical controller inputs (buttons, switches) to virtual controls. This is especially useful when you:

- **Have multiple wheels** — Control Mapper handles wheel hot-swapping so you don't need to rebind controls in iRacing when switching between wheels
- **Want the same action on your wheel and your deck** — map a button on your wheel and a button on your Stream Deck/Mirabox to the same SimHub role, so either one triggers the same action
- **Already use SimHub for input mapping** — if you've set up roles for your hardware, you can reuse them directly from your deck without duplicating key bindings

### Setting up SimHub Control Mapper

SimHub's own virtual controllers are the recommended way to do this. We no longer recommend vJoy: SimHub added its own after vJoy problems that included Windows blue screens.

1. Install [SimHub](https://www.simhubdash.com/) 9.13.15 or later. In 9.13.14 the virtual controllers disappeared when Windows restarted
2. Enable the **Control Mapper** plugin in SimHub (Add/remove features)
3. If you already use Control Mapper, export your output mapping now, before you change anything, so you have a backup
4. If you have vJoy installed, uninstall it, unless another program needs it
5. In **Control mapper**, set **Output mode** to **Virtual controllers** and **Controllers** to **3**. *SH ControlMapper 1*, *2* and *3* should all say *Connected*:

   ![SimHub's Control mapper page, with the output mode set to Virtual controllers and three controllers connected](../../../../assets/simhub/control-mapper.png)

6. Download the <a href="/downloads/simhub/iRaceDeck-universal.shomapping" download>iRaceDeck output mapping</a> and import it. It has a role for 326 iRacing controls
7. In iRacing's options, bind the controls you want to use. iRacing shows the three as separate controllers and accepts buttons from all of them. SimHub's **mapping assistant**, on the same page, presses a role's virtual button for you while iRacing waits for one
8. In iRaceDeck, switch a key binding to SimHub mode and pick the role: type to narrow the list, then click a role or use the arrow keys and Enter. A role that isn't listed can be typed in full

:::caution[Importing replaces your output mapping]
The import replaces the output mapping you have now. If you already use Control Mapper, check these afterwards:

- **Wheel and button box buttons** set up under **Source Controllers** stop working where their role has a different name in our mapping. Point them at the new role.
- **iRaceDeck keys** set to a role that our mapping doesn't have stop working. Pick the new role.
- **Controls in iRacing** that you have bound to a virtual button may now answer to another role. Bind them again.

To go back, import your backup from step 3. If it was made for vJoy, you also need vJoy installed and set as the **Output mode**.
:::

The import doesn't bind anything in iRacing or iRaceDeck by itself, so do steps 7 and 8 for each control you use. Role names can differ from iRaceDeck's: *Set Active Reset Point* is the role *Quick Reset: Save Point*, for example. [SimHub Mapping](/docs/reference/simhub-mapping/) lists every role with its controller, button and iRacing control.

You can also skip step 6 and make your own roles. SimHub's [Control Mapper wiki](https://github.com/SHWotever/SimHub/wiki/Control-Mapper-plugin) explains how.

#### Moving from vJoy

Bind your buttons in iRacing again after you switch, because iRacing sees SimHub's virtual controllers as different controllers.

#### Using an Arduino instead

An **Arduino Pro Micro** or **Arduino Leonardo** still works as the output, with **Output mode** set to **Bridge**. Our mapping needs all three virtual controllers.

### SimHub connection settings

iRaceDeck connects to SimHub's HTTP API to fetch available roles and trigger them. The default connection is `127.0.0.1:8888` (SimHub's default). If your SimHub instance runs on a different host or port, update them in the [Settings window](/docs/getting-started/settings/#simhub), on the **SimHub** tab.

A key bound to a SimHub role needs both SimHub and iRacing running. Its look does not change while SimHub is unreachable. While iRacing isn't running it is dimmed like any other key that needs iRacing, if you have turned on [Disconnected Keys](/docs/getting-started/settings/#disconnected-keys).

## SDK vs Keyboard Actions

Not all actions use keyboard shortcuts. Many actions communicate directly with iRacing through the SDK, which is more reliable and doesn't depend on key bindings at all. These include:

- **Pit service** actions (fuel, tires, fast repair)
- **Chat** actions (macros, reply, whisper)
- **Replay** transport and navigation
- **Camera** switching and focus
- **Telemetry** recording controls

Actions that use the SDK work regardless of your iRacing key configuration. See the [Keyboard Shortcuts](/docs/reference/keyboard-shortcuts/) reference for which actions use the SDK.
