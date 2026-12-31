# Choosing the black box an adjustment opens

> **Issue:** [#2134](https://github.com/iracedeck/iracedeck/issues/2134) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Extends the Show black box option of Fuel Service (#818) and Setup Chassis (#953). Their mechanism stays: iRacing does not report which box is open and a box hotkey toggles, so a different box is pressed first and then the wanted one.

## Amended 2026-12-31: two issues, after #714

Where this section and the text below differ, this one holds.

1. **#2134 builds the shared part** and brings it to Fuel Service and Setup Chassis, which have the old checkbox: decisions 1 and 3 to 8 for those two, the Black Box Selector's presses through the queue, the migration, and the sim test of closing, which comes first.
2. **#2262 brings the dropdown to the other ten actions** in decision 2: Setup Aero, Brakes, Engine, Fuel, Hybrid and Traction, Tire Service, Force Feedback, Cockpit Misc and Pit Quick Actions. It adds nothing to the shared part. If an action needs something the shared part lacks, that is an amendment here first.
3. **Both are built after #714's last Work Item, #2146.** By then the value changes go out through the neutral contract. The box doesn't: black boxes stay iRacing's own there, so the box is asked for through #2134's shared part and the change is sent after it, as decision 3 says.

The tests below are split the same way. Of the tests by hand, brake bias on a key and a dial belongs to #2262, and #2134 does the same with fuel.

## Decisions

### 1. One dropdown, and the driver picks the box

The setting is a dropdown labelled **Black box**, not a checkbox (Niklas, 2026-12-28):

| Option | On a value change |
| --- | --- |
| Don't change (default) | Nothing, as today |
| Close black box | No box is open afterwards |
| Lap Timing … Weather | That box is open afterwards |

The eleven boxes are those of the Black Box Selector, in its order and with its names. The help text names the box that usually shows this action's values.

A checkbox that opens "the matching box" was rejected. The plugin would need to know the box for every mode, and for some values, such as the wings, it depends on the car. A driver may also want another box, for example Relative back on screen after a change.

The setting is stored as `displayOnChange`: `keep`, `close` or the id of a display, which for iRacing is a `BlackBoxId`. The name is neutral because another sim would store the same choice (decision 7); only the label says Black box. An invalid value falls back to `keep` without affecting the other settings.

### 2. Which actions get it

Setup Aero, Brakes, Chassis, Engine, Fuel, Hybrid and Traction, Fuel Service, Tire Service, Force Feedback, Cockpit Misc and Pit Quick Actions. It applies to every mode that sends something, toggles included. It is hidden where a press changes nothing (a View key with dual press off) and on Pit Summary, which opens a display of its own.

### 3. Keys and dials

- **Keys:** the box is handled before the value changes, once per press and never on a hold-to-repeat step. A View key does it when its dual press sends the change.
- **Dials:** the same dropdown, stored under `dial`, applied by every dial input that changes a value: a turn, and a press or touch such as Toggle TC. Tire Service and Pit Quick Actions have no dial. Decision 5 keeps a long turn from switching the box on every click. It is worth having although a dial has a screen: the screen can't be seen in VR, and some values, such as boost level, show no number on it.
- Setup Chassis keeps its Show Pit Stop Black Box dial gesture. It is an explicit request, so it always sends and never uses the memory; what it opened is then remembered.

### 4. Closing

iRacing has no "close" control. The sequence is one box, then a second box twice (Niklas, 2026-12-28): whatever was open, the second box is open after its first press and closed after its second.

It needs two boxes with a binding, and any two will do. With keys, all three presses leave in one batch, so nothing should be visible. With a SimHub role involved they go out one after another, and a box may flash.

**To confirm in the sim before the rest is built:** iRacing has only been seen to accept two different keys in one batch. If it drops the second press of the same key, the last press goes out as a batch of its own.

### 5. Remembering the box

The plugin remembers the last result it produced (a box, or closed) and when it was last asked for. A value change that asks for the same result within **5 seconds** of the previous request sends nothing and restarts the 5 seconds. So a run of changes switches the box once, at its start.

The memory is one for the whole plugin, so two keys that want the same box share it. It is read when a request's turn comes in the existing queue, not when the key is pressed, so quick presses can't both miss it.

It is cleared when:

- the Black Box Selector presses a box or cycle key, on a key or a dial. Those presses now go through the same queue, so one can't land inside a sequence and the sequence can't record a box that the press has already changed. What the keys send stays the same. Toggle Size and the Selected Control presses leave the open box as it is and don't clear it.
- a press failed or a sequence did not go out completely.

**Why it expires.** A box opened or closed from the wheel or the keyboard is invisible to us. A memory without an end would then be wrong until something cleared it, and the chosen box would stay away on every later change. With the limit, the first change after a 5 second pause always puts the box right. The cost is one extra switch per run of changes, which is one key batch. The limit also covers a sim that is closed and started again, so there is no separate rule for that.

### 6. Existing keys

`showBlackBox: true` becomes the box that key opens today: `fuel` on Fuel Service; `pit-stop` or `in-car` on Setup Chassis, by its mode. `false` becomes `keep`, and where the setting is absent nothing is written. A stored `displayOnChange` always wins.

- Fuel Service has no stored-settings migration today, only a conversion while parsing, so it gets one.
- Setup Chassis renames its old spring modes first and picks the box after, or an old `left-spring` key would get In-Car.
- Both also convert while parsing, because a key press reads the settings the event carries.

One thing changes for these users: a Setup Chassis key switched from a differential to a spring no longer changes box by itself.

### 7. A neutral part and an iRacing part

Niklas asked for this to be sim-agnostic (2026-12-28). Another sim can have the same idea under another name and with other controls, for example one display whose pages are stepped through in order, with no key that opens a given page. What is common is a list of displays, a request to have one open, and not repeating it. How a display is opened is the sim's own.

**Neutral, in `deck-core` (`sim-display.ts`):**

- the choice (`keep`, `close` or a display id) and its settings field, given the sim's list of ids
- the queue and the memory of decision 5
- the entry points: apply a choice before a value change, always show a display, and run a press that may change the display and then forget

It is given a switcher by the sim's package: `show(id)` and `close()`, each answering whether everything went out. It knows no box, no key and no toggle. A sim without a close leaves `close` out, and its template then leaves out the option.

**iRacing, in `iracing-actions/src/shared/black-box.ts`:** the box ids and their keys, and the switcher: the priming sequences for open and close, SimHub included. The queue moves out of this file. One factory builds the switcher from the binding dispatcher, instead of the wiring each action copies today, and each dial surface's host gets a single callback for its action's choice.

**In `pi-components`:** one partial with the dropdown, help text and binding warning. The label, the list and the texts come from the action's template.

The interface holds only what iRacing needs. Nothing is added for a second sim yet: one that reports its open page, or can only step through pages, is designed for when it is built.

### 8. Bindings in the settings

The eleven black box bindings appear once per page, in the existing Related Key Bindings section, on every action that has the dropdown. Showing a binding is what stores its default key, so without them a chosen box would have no key to press. The section stays visible while the choice is anything but Don't change, also on the actions that hide it in some modes. The warning follows the chosen option; Close needs any two boxes bound.

## Sim boundary

- **Neutral, in `deck-core`:** the choice, the memory with its 5 seconds, and the queue. `pi-components`' partial names no box.
- **iRacing only, in `iracing-actions`:** the eleven boxes, their hotkeys, and the sequences that work around a toggle that reports nothing. `black-box.ts` imports no iRacing package.
- `SimConnection` and `IDeckPlatformAdapter` are not touched.

## Out of scope

- Closing the box again after a while, or going back to the box that was open before, which iRacing doesn't report.
- A plugin-wide default for the setting.
- Changing what the Black Box Selector's own keys do.
- Actions whose values are in no black box, such as View Adjustment and Audio Controls.
- A setting for the 5 seconds.

## Testing

Unit tests:

- Close ends with no box open from every starting state (none, the first box, the second, another), run against a small model of a toggling box; the same for opening.
- The neutral part, against a made-up sim's switcher: skipped within 5 seconds, sent after; restarted by a skipped request; cleared by each case in decision 5; two queued requests send one sequence; an explicit show is never skipped; a Selector press waits for a running sequence.
- Close with fewer than two bound boxes sends nothing, and the value still changes.
- The migration of both old settings, for every Setup Chassis mode and the old spring names, and that a stored new value wins.
- Each action: the box comes before the value, once per press, not on repeats, and nothing is sent on `keep`.
- Dials: several turn events in a row send one sequence.

By hand, by Niklas in the sim:

- First, on its own: Close from each starting state, with keys.
- Brake bias on a key and on a dial, with In-Car chosen: the box opens, a long turn doesn't flicker, and after opening another box from the wheel and waiting 5 seconds the next change brings In-Car back.
- An existing Fuel Service and Setup Chassis key with the old checkbox ticked still opens its box.
