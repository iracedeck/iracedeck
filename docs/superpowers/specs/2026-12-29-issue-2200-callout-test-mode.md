# Race Engineer test mode: every call on, your choices untouched

> **Issue:** [#2200](https://github.com/iracedeck/iracedeck/issues/2200) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## What the user gets

A **Test mode** checkbox as the first item of the Race Engineer Callouts card in the Settings window, off by default:

> **Test mode**: Play every call
> Every call plays, whatever is ticked below. Your own choices come back when you turn this off.

While it is on, a notice stands above the sections: *"Test mode is on: every call plays."* The checkboxes and the "N of M on" counts keep showing the user's own choices and can still be changed. A change counts once test mode is off.

## Decisions

1. **An overlay, not a copy.** The user's switches are never written. One new setting, `raceEngineerCalloutTestMode` (boolean, default `false`), makes the lookup answer "on" for every callout. There is no saved copy that a crash, a second plugin or an old Settings window could restore wrongly.
2. **Applied in one place.** `isCalloutEnabled(key)` in `@iracedeck/settings` is what the pit crew catalog, the opponent flag option and the acknowledgments ask before they speak. It answers `true` while test mode is on. It is read live, so the change applies from the next event, and a call already playing finishes.
3. **A second lookup for the user's own choice.** `isCalloutChosen(key)` returns the stored value. The Corner Names key needs it: it shows a state and flips it. With `isCalloutEnabled` a press would always switch the calls off. In test mode that key therefore shows and changes the user's choice, while the calls play either way.
4. **It stays on until it is turned off,** also after a restart, because a test runs over several sessions. The notice in the window keeps it from being forgotten. The plugin also writes one log line when it changes and at startup, so a tester's log says that it was on.
5. **What it does not override:** the Race Engineer's own on/off, volumes, thresholds and intervals, the chosen voice, and each call's own conditions, such as the session kind it belongs to. The four switches that choose session kinds for the fuel countdown are callout switches, so test mode turns them on too.
6. **Unreleased calls stay silent.** The rejoin warnings have their own check of the build's feature flag beside the switch, and that check stays.
7. **On every deck,** since the Settings window and the wiring are shared.
8. **Usage data** (opt-in) reports the new setting like every other on/off setting, so the callout counts of a tester can be told apart. The switches it reports are still the user's own.

## Alternatives rejected

- **All on and All off buttons.** They overwrite the user's choices. Turning the Race Engineer off already silences everything.
- **Saving the choices, switching all on, and restoring them.** The result is the same, but it needs a stored copy, a rule for changes made meanwhile, and a recovery after a crash.
- **Switching itself off at a restart or after a time.** A tester would have to notice it and turn it on again in the middle of a test.
- **A key on the deck.** Nobody asked for it, and it could be pressed by accident in a race. It can be added later on the same setting.

## Sim boundary

None. The setting and the lookup are in `@iracedeck/settings` and the checkbox in `@iracedeck/pi-components`, both sim-neutral, and nothing reads or commands a sim. A second sim's calls ask the same lookup and get test mode with no code of their own.

## Out of scope

- Playing a call on demand without its event. That is the hear-an-example work (#1701) and the scenario harness.
- Presets of callout choices.
- Radar, and the volumes.

## Testing

**Unit tests**

- `isCalloutEnabled` with test mode on and off, for a call that is on, off, and off by default. `isCalloutChosen` never changes with test mode.
- Turning test mode on and off leaves every stored switch as it was, and a switch changed meanwhile keeps its new value.
- The Corner Names key flips the stored choice in both directions while test mode is on, for corners, sectors and both.
- The rejoin warnings stay silent in a build without their flag.
- The partial renders the checkbox unticked by default, and the counts ignore test mode.

**By hand**

- Untick a few calls, turn test mode on, and hear one of them in the scenario harness. Restart the plugin and hear it again. Turn test mode off: it is silent, and the ticks are as they were.
- The notice appears and goes away with the checkbox, also when it is changed in a second Settings window.
