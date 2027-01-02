> **Issue:** [#2309](https://github.com/iracedeck/iracedeck/issues/2309) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Tire keys that don't need the text chat

Toggle Tires and Change All Tires type iRacing's pit macros into the text chat. With the chat hidden the text is lost, iRacing reports nothing, and in "Select configured tires" the clear before it has already gone out through the API. This spec decides how the two modes ask for tires instead, and how the plugin knows that it worked.

## What is known, and what is not

- iRacing's API has a command for each tire (`LF`, `RF`, `LR`, `RR`), where a pressure of 0 keeps the existing one, and one that clears all tires. None of them clears a single tire.
- `PitSvFlags` says which tires the next stop changes, so the result of a press can be read back.
- The tire keys used the API until 2026-02-25 (`9f2158e8d`). The commit gives no reason for leaving it. Niklas remembers it as unreliable for some combinations (2027-01-02). His likely explanation: on a car that changes all four tires together, each tire command flips all four, so `LF` and then `RF` puts them back as they were. The first version sent all four commands for "all tires", an even number of flips. The test in iRacing confirms it.
- iRacing's SDK header says pit commands work only with the driver in the car. The macros were reported to work out of the car.
- iRacing says nowhere whether its chat is shown.

So the API is used first and never trusted: the design holds even where the API turns out to fall short.

## Decisions

### 1. One intent: the exact set of tires

`sim-contract` gets `pit.setTires`, whose value is the list of corners the next stop changes, and only those. An empty list means none. The corner type is defined beside it, and the action's settings use it; the stored values (`lf`, `rf`, `lr`, `rr`) stay. A set says the same thing however often it is sent, where a flip sent twice undoes itself, and that is what makes a second try safe.

`pit.clearTires` stays: it is what the Clear Tires mode asks for.

### 2. The action decides the set, from the state

- **Change All Tires:** all four.
- **Toggle Tires, "Select configured tires":** the configured tires, or none when they are already the only ones selected.
- **Toggle Tires, "Toggle configured tires":** the selected tires with each configured one flipped.

The configured tires are first expanded to what the car can change, as today (#954). What each press does is unchanged.

A second press before iRacing has reported the first reads the same state and asks for the same set again. It is lost rather than wrong.

### 3. iRacing's sender asks, checks, and falls back

In `deck-iracing`, one owner carries everything that changes the tire selection: `pit.setTires`, `pit.clearTires` and `pit.clearAll`. It is made by `createIracingCommander`, as the camera senders are. For `pit.setTires` it does this:

1. **API, one command for each group the car changes together.** `pit.tireChangeGranularity` says what a group is: a single tire, a side, or all four. A group that is already selected gets no command, and no group gets two, so a command that flips its group and one that selects it come to the same. When a selected tire has to go, it clears all tires first and then sends one command for each group in the set. With an unknown granularity each tire counts as a group of its own.
2. **Check.** It waits until iRacing reports exactly the set, for at most 500 ms.
3. **Chat.** If that time passes, it clears again when a tire has to go, and types the macro that selects: `#t`, `#l`, `#r`, or the corners one by one. Never the `!` forms, which flip. An empty set has no macro and skips this step.
4. **Check again**, for at most 500 ms after the macro was sent.

It reads the tires from the neutral state (`pit.*TireRequested`), so `PitSvFlags` keeps its one interpretation. An unknown value never counts as a match, and iRacing closing ends the request with no fallback.

**A newer request ends the one before it**, from any key. Without that, Clear Tires pressed during a check would be undone by the fallback. One that arrives while a macro is being typed waits for the typing to finish, because that can't be called back. A request that was replaced reports nothing: it did not fail.

There is no special case for being out of the car. If the API does nothing there, the check fails and the macro goes out, half a second later than today.

The 500 ms is an assumption. The test in iRacing measures how long the report takes, and the number follows it.

### 4. A failure goes through the progress that exists

`send` answers `sent` once the request is out, as it does now, and `SendOutcome` gets no new value. When the last check fails, the sender reports it through the commander's progress (`hasFailed`), which already means that what the driver asked for did not happen.

The key shows the deck's alert then, and also on `not-sent`. Race Admin has such an alert of its own; it moves to `ConnectionStateAwareAction` as something an action opts into, and both use it. It is not on for every action, because replay keys already draw a failure.

The sender writes the log line that names a hidden text chat as a likely cause. The action doesn't know that chat was tried.

### 5. The modes count as API

Both modes' method becomes `api`, in `action-comms.json`, the Property Inspector's status line and the website. The fallback is described on the website's Tire Service page. The action has then left iRacing's chat, so it moves to `LEFT` in `scripts/lib/sim-use-list.mjs`, and the Architecture page's table and counts follow.

## Rejected

- **Show the chat, send, hide it again.** The only control is a key with no default binding, and iRacing doesn't report whether the chat is shown, so the key could hide a chat that was open.
- **Only a warning.** The key would still not work, and the driver would find out in the car.
- **One command for each tire on every car.** Where the tires go together, the second command can undo the first.
- **API with no fallback.** It trusts what was once left as unreliable, and may lose use out of the car.
- **Keep chat first, API as the fallback.** Every press with a hidden chat would wait about a second, and the clipboard and the window focus stay involved for everyone.
- **A new send outcome, `not-taken`.** The progress already says it, and every sim and action would have two ways to hear of a failure.
- **A flip intent.** Two sends of it undo each other, so nothing could be tried again.

## Sim boundary

- **Sim-neutral:** the intent and the corner type in `sim-contract`, and the alert in `deck-core`. Which set a press asks for is in the action, from neutral state alone.
- **iRacing only, in `deck-iracing`:** the four tire commands, the macros, the check, the fallback and the log line that names the chat. They work round iRacing's own API and chat. Another sim sends the set its own way.

## Out of scope

- Send Message and Race Admin. They exist to write in the chat, and there is nothing to read back. Their website pages say that the text chat must be shown.
- How chat macros, Open Chat and Reply behave with the chat hidden.
- Tire pressures (#266) and the new look of the tire keys (#2243).

## Testing

**In iRacing, before the code**, with the chat shown and hidden:

- On a car that changes single tires: one tire, a side, the fronts, the rears, a diagonal and all four, each from nothing selected and right after a clear. Note what iRacing selects and how long the report takes.
- On Super Formula Lights (all four) and ARCA (a side at a time): one tire command from nothing selected, the same command again, and two different ones in a row. That shows whether a command flips its group or selects it. Then the sets the design sends, as above.
- The same out of the car.
- That tire pressures stay as they were.

A combination the API gets wrong changes nothing in the design, since the fallback covers it. If the API drops a tire command sent right after the clear, the sender waits for the clear to be reported first.

**Unit tests:** the set for every combination of selected and configured tires, in both operations and at each granularity; never two commands for one group, and none for a selected one, with an API that flips and with one that selects; the sender with an API that takes everything, part of it and nothing; a newer request and a clear during a check, and during a macro; iRacing closing during a check; no macro for an empty set; the alert on a reported failure and on `not-sent`, and Race Admin's alert unchanged.

**By hand, by Niklas:** each operation with the chat hidden and shown, in and out of the car.
