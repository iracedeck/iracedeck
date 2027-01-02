# @iracedeck/sim-contract

What the deck and a sim agree on (#714): a button says what the driver wants and shows what the sim reports, and knows neither how it is sent nor where it was read. Design and the order the rest moves in: `docs/superpowers/specs/2026-12-28-issue-714-neutral-deck-contract.md`. No IO, and one runtime dependency, `@iracedeck/app-constants`, for the words both sides share (`RaceFlag`, `UnitSystem`) and the text of a value.

What is here:

- **The state** (`state.ts`): `SimState`, in groups: `race`, `session`, `display`, `fuel`, `pit`, `car`, `replay` and `camera`. A whole state of `null` is "no sim". The variable that holds it is called `ird` everywhere.
- **What each single value is** (`state-fields.ts`): `STATE_FIELDS`, its kind, unit, decimals and one line of description.
- **How a value reads** (`state-text.ts`): `stateValueText`, what a template shows for it, by its kind and in the driver's units (#2147), and `unitsOfField`, for whoever documents that.
- **Where the state comes from** (`state-source.ts`): the `SimStateSource` every reader holds and `createSimStateSource`, the one implementation. A group is captured when the state is asked for, read when someone reads it, kept until the next change and frozen with every list and object in it, so a group nobody reads costs nothing. A state answers for its own moment however late it is read, except that what comes from the replay record is looked up at the read, and one asked for inside an event's handler is the tick under way's.
- **What a driver can ask for** (`intents.ts`): `SIM_INTENTS`, one closed list of names, and `IntentValues`, the value each intent that has one goes with, such as a playback speed. `send` asks for a value exactly there. `SteppedIntent` names the ones that can take several steps at once, as a turned dial asks for, and `ReplayIntent` the ones that are carried out even when their key has left the screen; `SendOptionsFor` lets a caller pass `steps` and `isStillWanted` only where every sim acts on them.
- **How a sim carries it out** (`commander.ts`): `SimRouteTable`, an answer (`api`, `binding`, `fixed-key`, `chat` or `none`) for every intent, and `SimCommander`, whose `send` says what came of it and never rejects. `CommandOrigin` says who asked: a key or a dial (`isDial`), and whether it goes on from the press before (`isRepeat`). A command that takes a while, such as a jump, also has a **progress** per key or dial (`progressOf`, `onProgress`): one waiting, one under way, one given up or turned away. A sim whose `send` answers `waiting` for a key also shows it there; a dial's camera turn that waits is not shown, since the next turn takes its place. The busy mark draws from that, never from `send`'s answer, which is there before the jump has landed.
- **What a mode asks for** (`mode-commands.ts`): `one`, `all`, `any` or `bySetting` over intents.
- **Test support** (`testing.ts`, the `./testing` entry): the checks every sim must pass, and `createFakeStateSource`, `createFakeCommander`, `simState` and a factory per group (`carState`, `raceState`, …) for a test that plays the sim.

The two ends are elsewhere. `deck-core` holds the installed source and commander and draws from them (*Neutral state and commands* in its `CLAUDE.md`). iRacing's side is `sim-events-iracing`'s `state-groups.ts` (how a field is read) and `state-source.ts` (`createIracingStateSource`, the groups put together), `replay-engine`'s `replay-state-group.ts` (the `replay` group), `deck-iracing`'s `camera-state-group.ts` (the `camera` group), and its `intent-routes.ts` and `iracing-commander.ts` (how an intent is sent). `iracing-runtime` makes both and `plugin-runtime`'s `initSim` installs them.

## Rules

- **A field says its unit, its meaning and when it is not available.** Units are fixed: m/s, metres, litres, °C, seconds, rpm, shares as 0 to 1, and bearings in degrees clockwise from north; a setting without a unit is the number the car shows. Not available is `null`, never 0 or a sentinel.
- **A field holds the final answer.** Which of the sim's sources counts in which phase is decided where the field is filled, never by a reader.
- **A place in the order has two names** (decision 9). `race.positionOverall` / `positionClass` is the live order, for everything that compares the driver with another car. `race.standingOverall` / `standingClass` is what to show the driver: the grid before their first lap, the live order until their finish, then the result. A callout that reads the standing would compare a grid slot with a live rank.
- **Every single value is a template name** (#2147): `{{ird.<group>.<field>}}` shows it by itself, with nothing to register, and the website lists it. So a name is public once it has shipped: never rename or remove one, and never change what it means.
- **One field at a time, when a reader needs it.** No field without a reader, a template that needs one included, and never a sim's telemetry list under new names.
- **No iRacing name**, enum or bit field, in a field or an intent. An intent names what the driver wants, never how it is done. The lint rule over `SIM_NEUTRAL_PACKAGES` refuses an iRacing package.
- **No two field paths differ only in case** (`state-fields.test.ts`).

## Adding a field

1. The field in `state.ts`, documented, and its entry in `STATE_FIELDS`. A group comes with its first field.
2. `null` for it in its group's factory in `testing.ts` (`carState()`, `raceState()` and so on).
3. `pnpm generate:template-variables`, which adds it to the website's table. A new group needs its heading in `scripts/lib/template-variables-table.mjs`.
4. How iRacing fills it, in `sim-events-iracing`'s `state-groups.ts`, with a test for a value and for a missing one. A new group also needs its provider there, or in the package that owns the reading, handed to `createIracingStateSource`. Its `capture` only keeps references to values that are replaced and never changed, such as a tick's telemetry; the work goes in what it returns. A group that needs a value the tick works out needs that value replaced, not changed, and must be right for a handler that reads it in the middle of the tick.

The build fails until 1, 2 and 4 agree, and a test until 3 is done.

A group whose value can change with no update from the sim, as a replay's speed does at a press on a paused replay, brings a signal of its own. A program without the group's subject hands over an empty one (`NO_REPLAY`).

## Adding an intent

1. The name in `SIM_INTENTS`, and its value in `IntentValues` when it has one.
2. iRacing's answer in `deck-iracing`'s `IRACING_ROUTES`. A `binding` is a stored setting key that `key-bindings.json` offers: never rename one. A `fixed-key` is one of the sim's own keys that the user can't change, such as Escape; it needs a sender like an `api` route. An `api` or `chat` route also needs its sender in `createIracingCommander`; one that starts a hold answers with how to end it. A binding that must not be pressed in the middle of something under way gets a guard there, which decides when.

The build fails until every sim has answered.

## Moving an action

Setup Traction (`packages/iracing-actions/src/actions/setup-traction/`, on the setup actions' shared base) is the example; Replay Control's keys show an intent with a value, a mode whose intent a second setting picks (`bySetting`) and a second key image from progress, and its dial an intent with a count of steps, gestures in a table and a screen that works live and in a replay. Every action has moved but for what only iRacing has (#2146), so a new one is written this way from the start.

1. **Record the images first**, with the action as it is: a replay test over `LiveDeck` and its golden, committed before the change (`setup-traction.replay.test.ts`). Afterwards the same images must come out; a difference is listed in the pull request or it is a defect.
2. **Declare what each mode asks for** in a module that imports no icon (`setup-traction-modes.ts`), the key and the dial apart. The action's entry in `action-commands.ts` lists it, and `action-comms.json` must stay the same byte for byte.
3. **Extend `ConnectionStateAwareAction`** and give it a `keyView`, and a `dialView` for a dial:
   - `readSettings` parses the stored settings, and `needs` names the mode's commands, for the missing-binding warning, or a descriptor of its own (`keybind…` in `deck-core`) for a mode only this sim has. A need that depends on the car is read from what the key shows, its second argument.
   - `view(ird, settings, local)` returns the few plain values the image depends on, as they are shown: whole km/h, not the speed. Pure and synchronous, and it can't keep `ird`.
   - `draw(shown, settings, look)` makes the image from these and the plugin-wide settings.
   - `texts(settings)`, optional and for keys, names the texts of the user's own the image shows, beside the title. `draw` gets them as its fourth argument with their templates filled in, and a value in one that changes draws the key again.
   - `onState`, optional, runs on every update that changes a value it read, for something that shows only for a moment.
4. **Send with `sendIntent(intent, { origin: { contextId } })`**, `isRepeat` for a held key.
5. **Take the state from the event's `ird`** (`WithSimState`), or from `simState()` in a timer or after an `await`. What the action remembers for a key, such as a preview, goes through `setViewLocal`; new settings clear it. Something that goes on without the key, such as a press still being worked on, is also the view's `startingLocal`, so the first image shows it. That image is drawn inside `super.onWillAppear`, before anything the action does after it.
6. **Delete what the base class does now**: the telemetry subscription, `setKeyImage` and `setRegenerateCallback`, the dial's `setDialImage`, the throttle, the last value drawn and `isBindingMissing`. Stored settings and binding keys don't change.
7. **Move its files from `EXISTING` to `LEFT`** in `scripts/lib/sim-use-list.mjs`, or say there what of them only this sim has.

## Tests

- **Every sim passes** `routeTableProblems` (each intent answered, each binding known), `stateProblems` (whole, frozen, no `undefined` or `NaN`) and `goneSourceProblems` (`null` with the sim gone). Each returns what is wrong; a test expects `[]`. iRacing's run in `iracing-commander.test.ts`, `action-commands.test.ts` and `state-source.test.ts`.
- **An action whose old tests assert the sim's own commands keeps them** over `CommandingActionBase` (`commanding-action.test-support.ts` in the same `shared/`), which sends through iRacing's real commander.
- **An action's own tests use `NeutralDeck`** (`packages/iracing-actions/src/shared/neutral-deck.test-support.ts`) and mock no module: the test sets the car, binds keys and reads what was tapped.
- **`LiveDeck`** (`live-deck.test-support.ts` beside it) runs keys and dials over the recorded race with everything real between the telemetry and the image. The recording lacks the car's settings, so the values and the bindings another action needs are added there, as `tractionControlAt` does.

## Not built yet

Each comes with the first thing that needs it, and before anything works round it:

- **A mode whose intent is `none`**: left out of `action-comms.json` today, but a stored one draws as usual, the settings page still offers it, and `describeCommands` refuses a mode whose two directions go different ways. iRacing has no such route.
