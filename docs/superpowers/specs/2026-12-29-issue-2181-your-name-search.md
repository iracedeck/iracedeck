# Your Name: search, arrow keys and two groups

> **Issue:** [#2181](https://github.com/iracedeck/iracedeck/issues/2181) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Takes over the grouping from part 2 of #929, whose 14 new names and clips stay there.

## What the user gets

**Your Name** still looks like a dropdown showing the current name. Click it or tab into it and the whole list opens at the current name, with that name selected in the field, so typing replaces it.

| Input | What happens |
| --- | --- |
| Typing | The list narrows to the names containing the text. The first name that starts with the text is highlighted, or the first match when none does |
| Down, Up | Moves the highlight, skipping group headings and stopping at the ends. Opens the list if it is closed |
| Page Down, Page Up | Moves it ten rows |
| Enter | Picks the highlighted name, saves it and closes the list |
| Click on a row | The same |
| Escape, Tab, or a click elsewhere | Closes the list and puts the current name back. Nothing is saved |

- **Two groups:** *Generic callouts* first, then *Names*, each alphabetical. A group with no match loses its heading.
- **Accents don't matter:** `Jürgen` finds Jurgen, `Zoltán` finds Zoltan and `Jørgen` finds Jorgen.
- **No match:** the list says *No name matches "xyz"*, and Enter does nothing.

The SimHub role finder gets the same keys, with one difference described in decision 3.

## Decisions

1. **One component, `ird-autocomplete`, extended.** It gains groups, the keyboard handling and a mode for "must be one of the list". `ird-name-select` uses it in place of its `<select>`. The SimHub role finder is the same component today, so it gets the keyboard support with no second implementation.
2. **Your Name saves only on a pick.** Every edit to the field is a search, never a value. A half-typed name must not reach the engineer, and a name outside the list has no clip to play.
3. **The SimHub finder keeps accepting free text.** A role can be typed while SimHub is closed, so it still saves what is typed. There, nothing is highlighted until an arrow key is pressed, so Enter keeps the typed text instead of replacing it with a similar role. Escape closes the list and keeps the text.
4. **The generic names are a constant, `GENERIC_DRIVER_NAMES`, in `app-constants`:** `boss`, `champ`, `driver` and `mate`. #929 adds its 14 there. #929 planned to publish them in a new setting, `_driverNamesGeneric`. A constant needs no setting, no fallback for old settings files and no change in the plugin, because the page and the plugin ship together. A name not in the constant is under *Names*, including one only a third-party pack has.
5. **What is stored doesn't change.** `driverName` keeps the same keys and `_driverNames` still decides which names exist. The rules of #1034 and #1173 stay: a missing name shows the default without overwriting the choice, a stored `adam-01` shows as Adam, and only a fresh install saves the default.
6. **The list floats above the page.** The settings window's cards cut off what sticks out of them, so today's panel, positioned inside its field, would be clipped in the Race Engineer card. It is positioned against the window instead, follows its field when the page scrolls, opens upward when there is more room there, and is up to 300 px high.
7. **One highlight, shared by mouse and keyboard.** It follows the mouse only when the mouse really moves, so a list scrolling under a still pointer doesn't steal it.
8. **A new list doesn't interrupt a search.** When a voice pack scan publishes the names again, the typed text stays, and so does the highlight if its name is still there.
9. **Screen readers** get the standard combobox roles, with the groups and the highlighted row announced.

## Size

The list is designed for 850 rows: today's names, about 500 new ones (Niklas chose on 2026-12-29 that they are selectable here), and every other spelling as a row of its own, as Geoff is today. How their clips are recorded is still open and doesn't affect the list.

## Sim boundary

None: this is settings UI in `pi-components` and a constant in `app-constants`, both sim-neutral. Nothing reads or commands a sim.

## Alternatives rejected

- **A filter field above the existing dropdown,** as #1753 decided for the camera groups. It takes two controls and two steps for one choice, and the arrow keys and Enter would not work from the field.
- **The browser's own `<datalist>`.** It has no groups, its look can't be controlled, and it accepts any text.
- **Leaving the SimHub finder alone.** It would need the new keys switched off in the shared component, to keep it worse.
- **Only names that start with the text.** It hides `Rickybobby` from someone typing `bobby`. Highlighting the best start match gives the same speed without hiding anything.
- **Tab picks the highlighted name.** Someone tabbing through the page would change their name by accident.

## Out of scope

- New names, their clips and their other spellings: #929 and the work on more driver names.
- The camera group lists. #1753 keeps its own design.
- Other dropdowns, and the scenario harness's name list.
- Typo-tolerant matching.

## Testing

- **Unit:** every row of the table above, for both modes; groups and empty groups; accents; nothing saved while typing, on Escape or on leaving; the SimHub finder saving typed text and Enter keeping it; a republished list during a search; the #1034 and #1173 cases in today's `name-select.test.ts`, kept.
- **Unit:** every generic name is recorded in each first-party voice, so a typo in the constant fails.
- **By an agent, in Chromium on the real settings page with 850 names:** the list is not cut off by its card, opens upward near the bottom, follows a scroll, and typing has no visible delay.
- **By hand (Niklas):** pick a name with the keyboard only in the settings window and hear it with **Test**; pick a SimHub role with the arrows, once in the settings window and once in an action's settings in Stream Deck.
