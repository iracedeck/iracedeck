# Epic: one neutral contract between the deck and the sim

> **Issue:** [#714](https://github.com/iracedeck/iracedeck/issues/714) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Goal

A button says what the driver wants and shows what the sim reports, without knowing how either is done. Each value is interpreted once, so a key and a callout can't disagree. A user's keys, bindings and templates keep working as they are.

It does not wait for a second sim. #714 did, so as not to guess at a sim we don't have. This contract holds only values a button or callout already uses, so there is nothing to guess.

## Decisions

### The contract

1. **A new sim-neutral package, `@iracedeck/sim-contract`.** It holds the state types, the intent names, the types of a sim's route table and the two interfaces of decision 2. No dependencies except `app-constants`, no IO, no iRacing name.
2. **Two seams beside `SimConnection`, not on it.** `SimStateSource` (`current()`, `subscribe`) and `SimCommander` (`send`). `deck-core` only holds the installed ones, which `plugin-runtime`'s `initSim` puts there once. `SimConnection` exists before the translator does, so it can't carry a state the translator fills.

### State in

3. **State is split into groups**: `race`, `session`, `display`, `replay`, `camera`, `fuel`, `pit` and `car`. A group is built the first time it is read after its provider says something changed, kept until the next change, and frozen. Updates then cost only what the visible keys read. A key that appears between updates draws from `current()`.
4. **`initSim` puts the source together from one provider per group.** The deck and the Race Engineer read the same source: the deck through `deck-core`, the engineer through a member on `SimRuntime`.
   - The translator (`sim-events-iracing`) provides every group but `replay` and `camera`. It owns the race order, the finish result and the tick's order of steps. Its change signal is `onTranslatorTick`, so a read inside a listener sees this tick. `unitSystemOf` moves down to `iracing-sdk` so that it can fill `display`.
   - `replay-engine` provides `replay`, with its own change signal. The speed on screen is the one the engine just sent or holds, and a paused replay may deliver no tick at all.
   - `deck-iracing` provides `camera`: the car on camera, the camera group and camera in use, and what a step either way leads to, in a replay and live alike.
5. **A field holds the final answer.** Which source counts in which phase is decided where the field is filled, never by a reader.
6. **`null` means not available**, either now or on this car. A whole state of `null` means no sim. A reader never sees 0 or a sentinel in place of a missing value.
7. **Units are fixed:** m/s, metres, litres, °C and seconds, and shares as 0 to 1. Converting for display stays with `app-constants`, driven by `display.unitSystem`. A setting without a unit, such as traction control 5, is the number the car shows.
8. **A field is added when a reader moves to it**, with its unit, its meaning and when it is `null`, in its catalog entry (decision 17). No field without a reader. A user's template is a reader too: Work Item 8 adds the fields people put on keys that no button reads yet.

### Position, the first field that changes something

9. **There are two facts, with two names**, because one number can't serve both uses:
   - `race.positionOverall` and `race.positionClass` are the canonical live order, as `getLivePosition()` gives it today. Every callout and every comparison with another car reads these.
   - `race.standingOverall` and `race.standingClass` are where the driver stands, for showing. They are built from the first pair, by phase:

   | Phase | Standing |
   | --- | --- |
   | Race, until the player starts lap 1 | The starting grid |
   | Race, on track or on pit road | `position` |
   | Race, after the player's own finish | The official result |
   | Any other session | The official standings |

   While racing they are the same number. If callouts read the standing, the player's grid slot or result would be compared with another car's live rank, which is the mixed order #710 fixed.

   The order stays `race-positions.md`'s; this ranks nothing. Two things change on the Session Info key, both already asked for by that rule: on pit road it shows the live position instead of iRacing's official counter, and a car the order doesn't rank is blank instead of showing that counter.

### Commands out

10. **An intent is a name**, such as `tractionControl.slot1.increase` or `replay.playPause`, in one closed list. A few carry a value, such as a playback speed or the camera groups to choose among. The name says what the driver wants, never how.
11. **A sim answers for every intent.** Its route table is a `Record` over the whole list, so adding an intent fails the build until each sim has said `api`, `binding`, `fixed-key`, `chat` or `none`. `fixed-key` is a key of the sim's own that the user can't change, such as Escape, so there is nothing to bind and nothing to warn about. iRacing's is in two parts in `deck-iracing`. One is plain data (method and binding keys) that the generator can load. The other holds the functions that send. `deck-iracing` gains a dependency on `replay-engine`, so replay intents go through the engine's gate and never round it. The engine is configured after `initSim`, so the table reaches it at each use.
12. **`send(intent, options)` is asynchronous and says what happened**: `sent`, `waiting` or `not-sent`. A press turned away is `not-sent`, since no button treats it differently. `options` holds:
    - a tap, or a hold that is released by a second call for the same key;
    - a number of steps, which the API may send as one command and a binding as that many taps. Only an intent that every sim can step takes one;
    - where the press came from: the key or dial, and whether it is a new press or a repeat;
    - a check that the command is still wanted, for one that has to wait. A replay command takes none: once asked for, it is carried out even if its key has left the screen.

    **How far a command has come is told per key, apart from the answer**: whether one waits, when the one under way began, and whether one failed (`progressOf`, `onProgress`). The busy mark is drawn from it, because a jump goes on long after `send` has answered.

    **A hold always ends.** It ends when the key or dial is let go, when it leaves the screen and when the sim goes away, whichever comes first. `BaseAction` sees to all three, so no action has to remember it. Look Left and Right, push-to-talk and the starter are such holds. A hold can also have a set length, for the keys that hold something on after a tap: letting go doesn't end that one. The next press or the end of its time does, and so do leaving the screen and losing the sim.

    The caps on taps and the repeat timer stay in the actions.
13. **An action declares, per mode, one of two things**, in a module that imports no icon:
    - its intents and how they combine: one, all, any of them, or chosen by another setting;
    - or a named descriptor of its own, for a mode that only this sim has or that sends nothing to the sim.

    `action-comms.json` is generated from these joined with the sim's table, so the settings page, the missing-binding warning and the docs keep their file and its format. Usage data's catalog reads the same declarations. `comms-catalog.ts` goes when the last action has moved.
14. **A mode whose intent is `none` is not offered** on the settings page. A stored one shows the existing unavailable look and sends nothing.

### Settings

15. **Stored settings don't change.** Mode values, setting names and binding keys such as `setupTractionTcSlot1Increase` stay, and nothing is migrated. The table names the binding keys, so another sim has its own.
16. **A new option only one sim has goes under a root named after that sim** in the key's settings, as `dial` is a root today. Existing iRacing options stay where they are.

### Templates

17. **Every single value in the state is a template variable, under `ird` and its own name**: `{{ird.race.positionClass}}`, `{{ird.car.speed}}`. After `ird.` the group and the field are the contract's, as they are. Upper and lower case don't matter anywhere in such a name, so `{{IRD.Race.positionclass}}` works too; the docs write it as the contract does. No two paths in the catalog may differ only in case, which a test holds. Every other name keeps today's exact match. Templates can't address a list or an object, so those are left out. A field catalog in `sim-contract`, a `Record` over the path of every single value, gives its kind, its unit, its decimals and a one-line description. A field without an entry fails the build. The template display and the website's table are made from it, so the documented list can't drift from the real one.
18. **A plain placeholder is ready to read; an expression gets the field's own value.** The kind decides how a plain placeholder looks, with one neutral formatter per kind in `app-constants`: speed, volume and temperature in the driver's display units, a lap time or a clock as `1:32.345` or `M:SS`, a share as a percentage number, a flag as `Yes` or `No`, and a gear as `R`, `N` or its number. No unit text is added. An expression gets decision 7's fixed units whatever the units setting, so a stored calculation never changes meaning: `{{ird.fuel.level}}` is gallons for a driver on US units, and `{{= round(ird.fuel.level, 1) + ' L' }}` is always litres. `null` is a missing variable, so `empty()` works and a plain placeholder is blank. This ends the documented rule that `{{x}}` and `{{= x }}` look the same, for the `ird` names only. The page says so, and every example names its unit.
19. **`deck-core` registers `ird` as one namespace with one change signal**, fed by the installed `SimStateSource`. An update then refreshes templated keys once and not once per group, and a paused replay still refreshes `replay.*`. The namespace is marked as the sim's: with the sim closed, a key that reads it looks as it does today with `telemetry.*`, `---` on Telemetry Display included. The text Chat and Race Admin send resolves against it too, not only what a key shows.
20. **The prefix keeps old and new names apart.** `{{session.type}}` and its three siblings stay exactly as they are, `{{ird.session.…}}` is the contract's, and a group or field added later can't take a name that a sim or an older template already uses.
21. **The neutral names are the ones we recommend.** On the Template Variables page they come first, together with the driver namespaces (`self`, `track_ahead`, `track_behind`, `race_ahead`, `race_behind`, `focused`) and `track`, which stay as they are. What only iRacing has follows under a heading that says so: `telemetry.*`, `sessionInfo.*`, `session.sof`, and the driver fields for iRating and license. A row with a neutral equivalent names it, the older `session` names included. The hints on the settings pages and every example in the docs use a neutral name where one exists. Nothing is deprecated, and no stored template is rewritten or shows anything else. *Amended 2027-01-01 (#2274): the driver namespaces, `track` and `session.sof` get `ird` names too, in `2027-01-01-issue-2274-ird-driver-and-track-names.md`. The older names still stay as they are.*
22. **A field name is public once Work Item 8 has shipped.** After that it is not renamed or given another meaning or unit, since a user's template holds it.

### In the actions

The names here (`view`, `draw`, `look`, `onState`, `shouldUpdate`) are working names. What they do is decided, the names are not.

23. **Every action gets the state, named `ird`, without asking for it.** It comes with every event, appearing included, and with every redraw. A wrapper around each action in `register-actions.ts`, innermost of those there, puts it on the event, so the three adapters and their event types don't change and a press that waited for the sim's window still gets the current state. With no sim it is `null`. An action doesn't subscribe and doesn't keep `ird`. Code that runs later, in a timer or after an `await`, asks `BaseAction` for the current one.
24. **What a key shows is split from how it is drawn.**
    - `view(ird, settings, local)` returns the few plain values the image depends on, such as `{ label: "P3", color: "green" }`. It is synchronous and pure: no clock, no other source.
    - `draw(view, settings, look)` makes the image. `look` is what `BaseAction` knows about every key: the resolved title, colours, borders and whether a binding is missing.
    - `local` is what the action itself remembers, such as a flash that is on. Changing it asks for a redraw.
    - `onState(ird, previous, settings)` is optional. It runs on every update in which a value it read has changed, without the limit below, and may change `local`. A flag that shows for a moment, or a new incident, starts its flash there.

    A dial's strip works the same way.
25. **One check in `BaseAction` (`shouldUpdate`) decides for every key and dial**, in this order:
    - The values `view` read from `ird` last time are noted. If all of them are the same after an update, nothing runs. No action declares what it reads, and a group that no visible key reads is never built.
    - If one has changed, `view` runs, at most 10 times a second for a key, on the newest state. The last change always gets its turn.
    - If `view` and `look` are the same as last time, nothing is drawn. Speed changes on every update, but a key that shows whole km/h is drawn only when that number changes.

    New settings, a global setting and a key that has just appeared always draw. A change in `local` skips the first step, and on a key the limit too. On a dial it keeps to the limit, since a fast spin changes it more often than a dial's screen may be sent an image.
26. **Noting works on single values.** `view` and `onState` get a reading copy of `ird` that notes each value, a list's length and items, which keys were listed, and whether `ird` was `null`. It stops working when the function returns. Events get the plain, frozen `ird`.
27. **`BaseAction` resolves templated text**, not only key titles but Telemetry Display's value and Chat's text on the key too, and hands over the result. `ird` names in it are noted like any other read. A text with an older name is resolved again up to 10 times a second, as today. This comes with Work Item 8, since the `ird` names do.
28. **An action moves by getting a `view`.** One without it works exactly as today. One with it leaves the old title watcher, the old limit and the state key it builds by hand, which 14 actions do for their keys today and most dials do for their strips. The flag overlay, the disconnected look and the deprecation badge stay where they are, on the finished image.

**What this asks of #1736**, whose spec is approved and not built. It is amended with these before it is:

- A namespace may be marked as the sim's. A marked one counts as the sim for `hasSource` and for the disconnected look, in #1730's rule as well.
- A namespace may be registered to match in any case, its own name included. Its name is then also refused if it differs from another's only in case. Every name still has exactly one owner.
- Chat's and Race Admin's sends resolve through the combined context, with the context built at the press as its sim part. #1730 planned this parameter; it moves here.

## Work Items

| # | Work Item | Kind |
| --- | --- | --- |
| 1 | The cost baseline, the package with the field catalog and its case test, both seams, iRacing's table and state source, and Setup Traction on both, key and dial. Decisions 23 to 26 and 28. The drawing helpers all seven setup actions share (`setup-view.ts`, `adjust-styles.ts`) take neutral input. The rule change | Groundwork |
| 2 | Replay Control's key modes through the engine, and the `replay` group | Groundwork, tested by an agent against iRacing |
| 3 | Position, laps and session state: Session Info, and the callouts that read the same values | Complete slice |
| 4 | Display units in every action, and Replay Control's dial | Groundwork, tested by an agent against iRacing |
| 5 | The other six setup actions | Groundwork |
| 6 | Fuel, tires and pit service | Groundwork |
| 7 | The remaining actions' commands, the keys and dial strips that still decide for themselves when to redraw, and `comms-catalog.ts` removed | Groundwork |
| 8 | Neutral template names (decisions 17 to 22 and 27): the `ird` namespace, the formatters, the fields people put on keys (speed, gear, engine speed, lap times, temperatures), the Template Variables page with its generated table and that generator's `turbo.json` inputs, the hints and the examples | Complete slice |

1 merges first, then 2. After those the design is judged: if Replay Control needed anything beside the contract, this spec is amended before any other starts. 3 to 6 can then run beside each other, and 7 is the last move. 8 needs #1736 and 3. It can run beside 4 to 7, but a field that one of those adds after 8 is a template variable at once, so that Work Item then documents it, writes a changelog fragment and has its new names tried by hand.

Only 3 and 8 change what a user sees, new template names from a later Work Item aside. 8 adds names and changes no existing one. 3 brings the two changes in decision 9, and any other place where two readers disagreed. Each such place is listed in its pull request and in the changelog fragment.

Progress is the list in `scripts/lib/sim-use-list.mjs`. A file that no longer uses iRacing directly moves to `LEFT`. In 7 every file still listed gets a reason, and the ones that existed before the list are held to it like new ones.

## Sim boundary

Neutral, in `sim-contract` and `deck-core`: the fields, the intents and the two seams. iRacing's, in `sim-events-iracing`, `replay-engine` and `deck-iracing`: how a field is worked out and how an intent is sent. Template names follow the same line: the `ird` names, their catalog and their formatters are neutral. `telemetry.*`, `sessionInfo.*`, iRating, license and Strength of Field are iRacing's own. The driver namespaces have neutral names and keep being built in `iracing-sdk`; another sim fills the same names itself.

Black boxes, pit macros, chat texts and the camera editor stay in iRacing's actions and need no intent; they use the second form in decision 13. The replay engine stays iRacing's. Replay markers are iRaceDeck's own, so stepping to one, adding one and deleting one are intents, although the last two send the sim nothing.

## Rejected

- **Moving every action at once.** About two thirds of the modes already press a key, so most of the risk would buy nothing.
- **A state object that lives on and is updated in place.** A reader could see half a tick. A frozen group per tick cannot be changed under anyone.
- **iRacing's telemetry list under new names.** It would keep every quirk, and every reader would still interpret it.
- **Each action subscribes and fetches for itself.** Every action would repeat the code that decides when to redraw, and that is where they differ today.
- **An action declares the groups it needs.** A forgotten one is a missing value, and every new use is a change in two places.
- **Drawing every key at a fixed rate** and sending only changed images. It can't miss a change, but it draws all the time for nothing.
- **State and commands on `SimConnection`.** Decision 2.
- **One position field that also holds the grid and the result.** Decision 9.
- **Commands as bus events.** An event has no answer, and a key needs to know whether its command went out.
- **snake_case template names beside the camelCase fields.** They would match `self.class_position`, but every field would then have two names and a mapping to keep.
- **The groups as namespaces without a prefix**, as in `{{race.positionClass}}`. Shorter, but `session` is taken already, and it would need a name with two owners.
- **Any case for the older names too.** iRacing's names are looked up in its own data on every use, and a stored misspelling that is blank today would start to show something.
- **Unit text in a plain placeholder.** It could not be left out on a small key.
- **An intent with free parameters instead of a closed list.** The build could no longer check that a sim answers for all of them.

## Out of scope

- The per-car data behind radar and spotter, which waits for a second sim, and the callouts' own payload types (#643).
- The template engine's move out of `iracing-sdk` (#1736), which has its own spec. Work Item 8 waits for it.
- Neutral names for all of iRacing's telemetry. A field is added when someone needs it.
- Any new mode, key or setting.

## Testing

- Work Item 1 adds one contract test that every sim's table and state source must pass: every intent answered, every binding key known, groups frozen, `null` for a missing value, and no throw when the sim is gone.
- Each moved action's existing tests pass with the same key taps and API calls. Before and after, the images each key draws from recorded telemetry are compared; a difference is listed or it is a defect.
- `action-comms.json` is byte-identical before and after each move. Today's test compares parsed values, so Work Item 1 adds a comparison of the bytes.
- Position and standing are tested on recorded ticks for each phase in decision 9, and are equal on every tick between the start of lap 1 and the finish.
- Work Item 1 adds a benchmark: 32 visible keys, some with templated titles and some showing speed, over recorded ticks, measured before the change and after it. It must not cost more, and an update that changes nothing a key shows draws nothing.
- The check in decision 25: a noted value that changes, one that doesn't, a `view` that reads other fields after a branch changes, a list, the sim going and coming back, a change inside the limit that is still drawn, a new colour with an equal `view`, a flag shown for one update, and a `view` that keeps its `ird`, which fails.
- For every moved action a test replays recorded ticks twice, with the check and with every update drawn. The image is the same each time the limit has passed.
- Work Items 2 and 4: an agent runs every replay mode against a saved replay in iRacing on Niklas's PC, playing and paused, with his go.
- Work Item 8: every variable documented today renders the same before and after. An `ird` name resolves in any case, in a placeholder and in an expression. Every catalog field resolves in a key title, Telemetry Display, Chat and Race Admin, in metric and in US units, and with no sim shows what a `telemetry.*` name shows there today. `null` is blank. One update refreshes each templated key once.
- By hand: Work Items 3 and 8. For 8, Niklas puts a few neutral names on keys and sends one in a chat message. For 3, Niklas drives a race with a pit stop and watches the position key on the grid, on pit road and after the finish.
