# Resetting a key binding to its default, or clearing it

> **Issue:** [#967](https://github.com/iracedeck/iracedeck/issues/967) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## What the user gets

Two small icon buttons at the right end of every key binding field, in the Property Inspector and in the settings window's Key Bindings table. Both are always there, and one that would do nothing is disabled:

| Button | Disabled when | What it does |
| --- | --- | --- |
| Default (a circular arrow) | The binding is already at its default, or has no default | Restores the default key. The tooltip names it: *Default: F1*, or *No default* |
| Clear (×) | The binding is already empty | Leaves the binding empty. It stays empty |

- Both save at once, like recording a key. Neither asks for confirmation.
- Default also turns a SimHub role back into the default key, and the field back to Keyboard.
- A cleared binding is *not set* everywhere: the field says *Not set*, the status line under Mode says so, and the key shows the missing-binding warning.

About half of the bindings (128 of 245) have no default. On those Default is always disabled, and Clear is what empties them (Niklas, 2026-12-29).

## Decisions

### 1. An empty string is the cleared value

The field today saves the default whenever it finds nothing usable, so a cleared binding comes back the next time a panel opens. The two cases can already be told apart: a binding that was never stored arrives as `undefined`, and one that was cleared as `""`.

- **Never stored:** the default is saved, as today. Fuel Service and Setup Chassis depend on it.
- **`""`:** the field shows *Not set* and saves nothing.

Every reader already treats `""` as not set (the binding dispatcher, the status line, the black box caveat, the usage data), and `seedBindingDefaultsIfAbsent` already leaves it alone as the user's choice. So there is no new stored form, no migration and no change outside `pi-components`.

The issue proposed an explicit empty keyboard binding, `{"type":"keyboard","key":"","modifiers":[]}`. Rejected: the settings schema refuses an empty key, so each press would log the value as corrupt.

An `""` stored before this ships, from clearing a SimHub role, now stays empty instead of turning into the default key. That is what the user asked for when they cleared it.

### 2. What counts as the default

A keyboard binding equals its default when the physical key (`code`) and the set of modifiers match. `displayKey` is ignored: a recorded F1 carries one and a default does not. When the binding has a default, a SimHub role always differs from it, and so do a cleared binding and a field switched to SimHub with no role chosen yet.

A default is stored as a value, as today. If a later release changes a default, a stored binding keeps its old key and Default is enabled.

### 3. The Keyboard/SimHub dropdown stops resetting by accident

Choosing Keyboard restores the default today, even when the field is already on Keyboard. Now that Default exists:

- Choosing the current mode does nothing.
- Going to SimHub and back without choosing a role brings the stored key back.
- Going back to Keyboard after a role was saved restores the default, as today. The earlier key is no longer stored anywhere.

### 4. The buttons

- They are real `<button>`s with a tooltip and an accessible name, reachable with Tab.
- They are disabled, never hidden, so every row looks the same and the field keeps its width.
- In SimHub mode the row's Clear replaces the × inside the role field, so there are never two. It empties the role and the field stays on SimHub. The role finder gets an option to leave its own × out.
- While a key is being recorded they are disabled and every key goes to the recording, so neither can be triggered by accident. No key clears a binding, because Delete and Backspace can be bound.
- After a click the focus goes to the field without starting a recording, since the clicked button has just become disabled.

Entries in the Keyboard/SimHub dropdown were rejected: they would be hidden behind an icon that is about something else, and could not show at a glance whether a binding differs from its default.

### 5. The same binding shown in two places

A value that arrives from elsewhere, such as the settings window while a panel is open, updates the field in every case, `""` included. Today an empty value for a binding without a default is ignored and the old key stays on screen. An arriving `""` does not change the field's mode, so clearing a role does not move the user out of SimHub mode.

## Sim boundary

Neutral throughout. Everything is in `pi-components`' `ird-key-binding`, which knows only a setting name and a default. No iRacing package changes; the defaults stay in `iracing-actions`' `key-bindings.json`.

## Out of scope

- Resetting all bindings, or all settings, at once (#996).
- Undo for a cleared or reset key.
- Marking changed bindings in the settings window's table, or filtering by them.
- Changing any default.

## Order

After #2181, which rewrites the role finder that sits in the same row.

## Testing

Unit tests on the component:

- `undefined` saves the default; `""` saves nothing and shows *Not set*, also after mounting again.
- Default from another key, from a cleared binding and from a SimHub role saves exactly the value the field saves on first use. Clear saves `""`, from a key and from a role.
- Which buttons are enabled, for each of: default, other key, same key recorded by hand, cleared, SimHub role, and a binding without a default that is empty, has a key or has a role.
- Choosing the current mode saves nothing. SimHub and back without a role keeps the stored key.
- Neither button works while recording, and Delete and Backspace can still be recorded.
- An arriving `""` updates an open field and keeps its mode.

By hand, by Niklas:

- In a Property Inspector: record another key, press Default, press Clear, then close and reopen the panel. It is still *Not set* and the key on the deck shows the warning.
- The same in the settings window, with the Property Inspector open beside it.
- A binding with no default, and one bound to a SimHub role.

## Documentation

The website's Key Bindings page explains Default and Clear, and a changelog fragment announces them. The binding notes in `keyboard-shortcuts.md` and the comments in `global-settings-migrations.ts` and `settings-change-filter.ts` that describe the old save-over-empty behavior are updated.
