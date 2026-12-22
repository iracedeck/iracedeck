> **Issue:** [#1970](https://github.com/iracedeck/iracedeck/issues/1970) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Cockpit Misc: Pit Summary

## Problem

iRacing has a control that shows and hides the pit summary, where the driver reads how much damage the car has and which repairs are required or optional. iRaceDeck has no key for it.

## Decision

A new **Pit Summary** mode in **Cockpit Misc**, the maintainer's choice of action.

- **Mode** `pit-summary`, without a direction, listed after Report Latency.
- **A key binding, not the SDK.** The iRacing SDK has no command for it. The binding is `cockpitMiscPitSummary` in the `cockpitMisc` group of `key-bindings.json`, with an **empty default**, because iRacing ships none for this control. The driver sets the same key in iRacing and in iRaceDeck, as for the Dash Page modes, and an unset key shows the existing missing-binding warning.
- **One press, one tap.** The control is a toggle in iRacing.
- **No on/off look.** No telemetry says whether the summary is showing, so the key does not pretend to know.
- **The label follows iRacing.** The mode and the binding use the control's name exactly as iRacing's options list it. "Pit Summary" is the working name; the mode id and the setting key stay as above whatever the label becomes.
- **The icon** is a new key icon in the Cockpit Misc style, approved by the maintainer before it is committed.

## Alternatives rejected

- **Toggle UI Elements.** It fits by what the control does, but the maintainer placed it in Cockpit Misc.
- **A default binding of our own.** A key iRacing does not have bound does nothing until the driver sets it there, so a default would hide the missing step.

## Out of scope

- A dial mode: there is nothing to turn.
- Reading or speaking the damage itself.

## Testing

- Suite: the mode taps its own binding; the missing-binding warning shows while it is unset; the icon and title for the mode; the existing guards on bindings, comms catalog, icon previews and feature counts.
- By hand: bind a key in iRacing and in iRaceDeck, sit in the car, and see one press show the summary and the next hide it.
