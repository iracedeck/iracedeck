> **Issue:** [#1970](https://github.com/iracedeck/iracedeck/issues/1970) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Pit Quick Actions: Pit Summary

## Problem

iRacing has a control that shows and hides the pit summary, a box with the state of the pit stop: the stop estimate, the progress of the service, the tires, the fuel and whether the pit exit is open. The driver who asked for it uses it to judge damage and repairs. iRaceDeck has no key for it.

## Decision

A new **Pit Summary** mode in **Pit Quick Actions**, the maintainer's choice after seeing the box: everything in it is about the pit stop, and that action holds the other pit stop keys.

- **Mode** `pit-summary`, listed last.
- **A key binding, not the SDK.** The iRacing SDK has no command for it. This is the first mode of Pit Quick Actions that needs a binding; the other three keep using the SDK. The action gets its own `pitQuickActions` group in `key-bindings.json` with one entry, `pitQuickActionsPitSummary`, and its Property Inspector passes that group to the key bindings section it already includes, shown for this mode.
- **An empty default binding**, because iRacing ships none for this control. The driver sets the same key in iRacing and in iRaceDeck, and an unset key shows the existing missing-binding warning. The three SDK modes never show it.
- **One press, one tap.** The control is a toggle in iRacing.
- **No on/off look.** No telemetry says whether the summary is showing, so the key does not pretend to know.
- **The label follows iRacing.** The mode and the binding use the control's name exactly as iRacing's options list it. "Pit Summary" is the working name; the mode id and the setting key stay as above whatever the label becomes.
- **The icon** is a new key icon in the Pit Quick Actions style, approved by the maintainer before it is committed.

## Alternatives rejected

- **Cockpit Misc.** The first choice, dropped once the box was seen: that action is wipers, latency and dash pages.
- **Toggle UI Elements.** It fits by what the control does, but a driver looks for a pit stop key among the pit stop keys.
- **A default binding of our own.** A key iRacing does not have bound does nothing until the driver sets it there, so a default would hide the missing step.

## Out of scope

- A dial mode: there is nothing to turn.
- Showing or speaking what the box says.

## Testing

- Suite: the mode taps its own binding and sends no SDK command; the other three modes are unchanged and show no warning; the missing-binding warning shows while the key is unset; the icon and title for the mode; the existing guards on bindings, comms catalog, icon previews and feature counts.
- By hand: bind a key in iRacing and in iRaceDeck, sit in the car, and see one press show the summary and the next hide it.
