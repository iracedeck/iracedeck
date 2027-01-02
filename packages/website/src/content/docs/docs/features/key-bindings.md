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

## Default and Clear

Every key binding has two buttons at its right end:

- **Default** (the circular arrow) restores the default key. Hover over it to see which key that is. It also replaces a SimHub role with the default key
- **Clear** (the ×) leaves the binding empty, and it stays empty until you set it again

A button that would do nothing is disabled. About half of the bindings have no default, so their Default button is always disabled.

A cleared binding shows *Not set*. A key that needs it shows a ⚠ warning and does nothing when pressed, see [Communication Methods](/docs/features/communication-methods/).

## Binding Modes: Keyboard vs SimHub

Each key binding has a small icon dropdown on the left side that lets you switch between two modes:

- **Keyboard** (default) — sends a keyboard shortcut to iRacing
- **SimHub** — triggers a SimHub Control Mapper role instead

Nothing changes until you pick a role, so you can switch to SimHub and back and keep your key. Once a role is saved, switching back to Keyboard restores the default key.

### When to use SimHub mode

SimHub Control Mapper lets you map physical controller inputs (buttons, switches) to virtual controls. This is especially useful when you:

- **Have multiple wheels** — Control Mapper handles wheel hot-swapping so you don't need to rebind controls in iRacing when switching between wheels
- **Want the same action on your wheel and your deck** — map a button on your wheel and a button on your Stream Deck/Mirabox to the same SimHub role, so either one triggers the same action
- **Already use SimHub for input mapping** — if you've set up roles for your hardware, you can reuse them directly from your deck without duplicating key bindings

### Setting up SimHub Control Mapper

Control Mapper presses its roles on a virtual controller, and iRacing sees that like any other controller. We recommend SimHub's built-in virtual controllers, because they need nothing else installed. We've switched to them from vJoy ourselves, but that's a personal choice: if you already use vJoy or an Arduino board, both keep working fine with iRacing and iRaceDeck.

1. Install [SimHub](https://www.simhubdash.com/) if you haven't already. The built-in virtual controllers need version 9.13.15 or later
2. Enable the **Control Mapper** plugin in SimHub (Add/remove features)
3. In **Control mapper**, choose your **Output mode**. For the built-in ones, pick **Virtual controllers** and set how many you want under **Controllers**. Each has 128 buttons, and our roles below use all three. They should all say *Connected*:

   ![SimHub's Control mapper page, with the output mode set to Virtual controllers and three controllers connected](../../../../assets/simhub/control-mapper.png)

4. Set up your roles: [import ours](#importing-our-roles-optional), or make your own as the [Control Mapper wiki](https://github.com/SHWotever/SimHub/wiki/Control-Mapper-plugin) explains
5. In iRacing's options, bind the controls you want to use to the virtual buttons. iRacing shows each virtual controller separately and accepts buttons from all of them. SimHub's **mapping assistant**, on the same page, presses a role's virtual button for you while iRacing waits for one
6. In iRaceDeck, switch a key binding to SimHub mode and pick the role: type to narrow the list, then click a role or use the arrow keys and Enter. A role that isn't listed can be typed in full

If you switch from vJoy or an Arduino board to the built-in virtual controllers, bind your buttons in iRacing again, because iRacing sees them as different controllers.

### Importing our roles (optional)

If you don't have roles yet, our output mapping is a good starting point. It has roles for 326 iRacing controls, and their names are universal, so they should fit many other racing simulators too. [SimHub Mapping](/docs/reference/simhub-mapping/) lists them all.

1. If you already have an output mapping in SimHub, export it first, so you have a backup. The export doesn't include your bindings in iRacing or the roles picked in iRaceDeck, so note down the ones you are going to change
2. Download the <a href="/downloads/simhub/iRaceDeck-universal.shomapping" download>iRaceDeck output mapping</a> and import it in Control Mapper
3. Bind the controls you use in iRacing and pick their roles in iRaceDeck, as in steps 5 and 6 above. The import does neither for you

The mapping works with SimHub's built-in virtual controllers and with vJoy, as long as there is room for all the buttons. The last role is on button 348, so all of them take three controllers of 128 buttons. With one vJoy controller of 128 buttons, only the roles on buttons 1 to 128 work.

Role names can differ from iRaceDeck's: *Set Active Reset Point* is the role *Quick Reset: Save Point*, for example.

:::caution[Importing replaces your output mapping]
If you already have roles of your own, check these after the import:

- **Wheel and button box buttons** set up under **Source Controllers** stop working where their role has a different name in our mapping. Point them at the new role.
- **iRaceDeck keys** set to a role that our mapping doesn't have stop working. Pick the new role.
- **Controls in iRacing** that you have bound to a virtual button may now answer to another role. Bind them again.

To go back, import your backup. It restores only the output mapping, so change back anything you have changed since in iRacing, in iRaceDeck or under Source Controllers too.
:::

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
