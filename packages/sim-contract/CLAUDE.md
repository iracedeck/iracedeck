# @iracedeck/sim-contract

What the deck and a sim agree on (#714): a button says what the driver wants and shows what the sim reports, and knows neither how it is sent nor where it was read. Design and the order the rest moves in: `docs/superpowers/specs/2026-12-28-issue-714-neutral-deck-contract.md`. No runtime dependencies and no IO.

What is here:

- **The state** (`state.ts`): `SimState`, in groups, `car` so far. A whole state of `null` is "no sim". The variable that holds it is called `ird` everywhere.
- **What each single value is** (`state-fields.ts`): `STATE_FIELDS`, its kind, unit, decimals and one line of description.
- **Where the state comes from** (`state-source.ts`): the `SimStateSource` every reader holds and `createSimStateSource`, the one implementation. A group is captured when the state is asked for, read when someone reads it, kept until the next change and frozen with every list and object in it, so a group nobody reads costs nothing. A state answers for its own moment however late it is read, and one asked for inside an event's handler is the tick under way's.
- **What a driver can ask for** (`intents.ts`): `SIM_INTENTS`, one closed list of names.
- **How a sim carries it out** (`commander.ts`): `SimRouteTable`, an answer (`api`, `binding`, `chat` or `none`) for every intent, and `SimCommander`, whose `send` says what came of it and never rejects.
- **What a mode asks for** (`mode-commands.ts`): `one`, `all`, `any` or `bySetting` over intents.
- **Test support** (`testing.ts`, the `./testing` entry): the checks every sim must pass, and `createFakeStateSource` and `carState` for a test that plays the sim.

The two ends are elsewhere. `deck-core` holds the installed source and commander and draws from them (*Neutral state and commands* in its `CLAUDE.md`). iRacing's side is `sim-events-iracing`'s `state-groups.ts` (how a field is read) and `state-source.ts` (`createIracingStateSource`, the groups put together) and `deck-iracing`'s `intent-routes.ts` and `iracing-commander.ts` (how an intent is sent). `plugin-runtime`'s `initSim` installs both.

## Rules

- **A field says its unit, its meaning and when it is not available.** Units are fixed: m/s, metres, litres, °C, seconds, shares as 0 to 1; a setting without a unit is the number the car shows. Not available is `null`, never 0 or a sentinel.
- **A field holds the final answer.** Which of the sim's sources counts in which phase is decided where the field is filled, never by a reader.
- **One field at a time, when a reader needs it.** No field without a reader, and never a sim's telemetry list under new names.
- **No iRacing name**, enum or bit field, in a field or an intent. An intent names what the driver wants, never how it is done. The lint rule over `SIM_NEUTRAL_PACKAGES` refuses an iRacing package.
- **No two field paths differ only in case** (`state-fields.test.ts`).

## Adding a field

1. The field in `state.ts`, documented, and its entry in `STATE_FIELDS`. A group comes with its first field.
2. `null` for it in `carState()` in `testing.ts`.
3. How iRacing fills it, in `sim-events-iracing`'s `state-groups.ts`, with a test for a value and for a missing one. A new group also needs its provider there, or in the package that owns the reading, handed to `createIracingStateSource`. Its `capture` only keeps references to values that are replaced and never changed, such as a tick's telemetry; the work goes in what it returns. A group that needs a value the tick works out needs that value replaced, not changed, and must be right for a handler that reads it in the middle of the tick.

The build fails until 1 to 3 agree.

## Adding an intent

1. The name in `SIM_INTENTS`.
2. iRacing's answer in `deck-iracing`'s `IRACING_ROUTES`. A `binding` is a stored setting key that `key-bindings.json` offers: never rename one. An `api` or `chat` route also needs its sender in `createIracingCommander`; one that starts a hold answers with how to end it.

The build fails until every sim has answered.

## Moving an action

Setup Traction (`packages/iracing-actions/src/actions/setup-traction/`) is the example. An action that has not moved works exactly as before; a new one is written this way from the start.

1. **Record the images first**, with the action as it is: a replay test over `LiveDeck` and its golden, committed before the change (`setup-traction.replay.test.ts`). Afterwards the same images must come out; a difference is listed in the pull request or it is a defect.
2. **Declare what each mode asks for** in a module that imports no icon (`setup-traction-slots.ts`), the key and the dial apart. The action's entry in `comms-catalog.ts` becomes `describeModes(<commands>, IRACING_ROUTES)`, and `action-comms.json` must stay the same byte for byte.
3. **Extend `ConnectionStateAwareAction`** and give it a `keyView`, and a `dialView` for a dial:
   - `readSettings` parses the stored settings, and `needs` names the mode's commands, for the missing-binding warning, or a descriptor of its own (`keybind…` in `deck-core`) for a mode only this sim has. A need that depends on the car is read from what the key shows, its second argument.
   - `view(ird, settings, local)` returns the few plain values the image depends on, as they are shown: whole km/h, not the speed. Pure and synchronous, and it can't keep `ird`.
   - `draw(shown, settings, look)` makes the image from these and the plugin-wide settings.
   - `onState`, optional, runs on every update that changes a value it read, for something that shows only for a moment.
4. **Send with `sendIntent(intent, { origin: { contextId } })`**, `isRepeat` for a held key.
5. **Take the state from the event's `ird`** (`WithSimState`), or from `simState()` in a timer or after an `await`. What the action remembers for a key, such as a preview, goes through `setViewLocal`; new settings clear it.
6. **Delete what the base class does now**: the telemetry subscription, `setKeyImage` and `setRegenerateCallback`, the dial's `setDialImage`, the throttle, the last value drawn and `isBindingMissing`. Stored settings and binding keys don't change.
7. **Move its files from `EXISTING` to `LEFT`** in `scripts/lib/sim-use-list.mjs`.

## Tests

- **Every sim passes** `routeTableProblems` (each intent answered, each binding known), `stateProblems` (whole, frozen, no `undefined` or `NaN`) and `goneSourceProblems` (`null` with the sim gone). Each returns what is wrong; a test expects `[]`. iRacing's run in `iracing-commander.test.ts`, `comms-catalog.test.ts` and `state-source.test.ts`.
- **An action's own tests use `NeutralDeck`** (`packages/iracing-actions/src/shared/neutral-deck.test-support.ts`) and mock no module: the test sets the car, binds keys and reads what was tapped.
- **`LiveDeck`** (`live-deck.test-support.ts` beside it) runs keys and dials over the recorded race with everything real between the telemetry and the image. The recording lacks the car's settings, so the values and the bindings another action needs are added there, as `tractionControlAt` does.

## Not built yet

Each comes with the first thing that needs it, and before anything works round it:

- **An intent's value**, such as a playback speed: a type map from intent to value, so that `send` asks for one exactly where it is due. Not an optional number on every intent.
- **A mode whose intent is `none`**: left out of `action-comms.json` today, but a stored one draws as usual, the settings page still offers it, and `describeCommands` refuses a mode whose two directions go different ways. iRacing has no such route.
