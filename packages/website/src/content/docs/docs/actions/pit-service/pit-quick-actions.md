---
title: Pit Quick Actions
description: Quickly clear pit checkboxes, request a tearoff, call for a fast repair, or show the pit summary.
sidebar:
  badge:
    text: "4 modes"
    variant: tip
---

Pit Quick Actions gives you one-tap access to the most common pit service shortcuts so you can manage your pit stop strategy without navigating iRacing's menus.

## Modes

Select the mode from the **Mode** dropdown in the Property Inspector.

### Clear All Checkboxes

Clear every pit service checkbox in a single press — tires, fuel, windshield, fast repair, and any other options iRacing exposes.

#### Details

- **Method:** iRacing API
- **Dial:** No rotation support
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** No

#### Settings

- No additional settings

---

### Windshield Tearoff

Toggle the windshield tearoff request. Press once to queue a tearoff, press again to cancel.

#### Details

- **Method:** iRacing API
- **Dial:** No rotation support
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — status bar shows green when a tearoff is requested and red when it is not, and the border color tracks the same on / off state

#### Settings

- No additional settings

---

### Request Fast Repair

Toggle a fast repair request. Press once to queue a fast repair, press again to cancel. When no fast repairs are available, the button falls back to a grey N/A state and does not send the command.

#### Details

- **Method:** iRacing API
- **Dial:** No rotation support
- **Default binding:** No keyboard binding
- **Telemetry-aware icon:** Yes — status bar shows green when a fast repair is queued, red when it is not, and grey N/A when the session has no fast repairs left; the border color tracks the same on / off / n/a state

#### Settings

- No additional settings

---

### Pit Summary

Show or hide iRacing's pit summary, the box with the state of your pit stop: the stop estimate, the progress of the service, your tires and fuel, and whether the pit exit is open. Press once to show it, press again to hide it. The key icon stays the same in both states, because iRacing does not report whether the summary is showing.

:::note
iRacing ships this control with no key assigned. Assign a key to **Pit Summary** in iRacing's controls, then set the same key in this mode's key binding in iRaceDeck. Until the iRaceDeck binding is set, the key shows a missing-binding warning.
:::

#### Details

- **Method:** Key binding
- **Dial:** No rotation support
- **Default binding:** No default key binding
- **Telemetry-aware icon:** No

#### Settings

- No additional settings
