> **Issue:** [#2244](https://github.com/iracedeck/iracedeck/issues/2244) · **Related:** [#2243](https://github.com/iracedeck/iracedeck/issues/2243), [#2197](https://github.com/iracedeck/iracedeck/issues/2197), [#861](https://github.com/iracedeck/iracedeck/issues/861) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Use your own icons on any key (epic)

## Goal

**What users get.** One icon library for all their decks. A picture is added once, from a key's settings or the settings window, and used on any key, for each state the key can show. Every iRaceDeck icon can be picked the same way and keeps its colors.

**What we get.** One list of what every key can show and which icon it shows it with, in place of about 400 icon imports spread over 33 action folders. A complete alternative icon set can later be built on it.

Niklas decided on 2026-12-30: one library in the user files, our own icons in it too, pictures chosen per key and state in the key's own settings, upload there as well, and a setting on each key for the state bar and border, on by default.

## What we know, and how

| Fact | Source |
| --- | --- |
| The state bar and the state border are drawn inside each action's own icon | `iracing-actions/src/icons/status-bar.ts` and its seven importing actions |
| Every key image leaves through one place, which draws the disconnected look and the deprecation badge on top | `BaseAction.decorateKeyImage` |
| A Property Inspector and the settings window each open a socket to the same authorized server in the plugin. The PI router sends only the global settings frames there and everything else to the deck app | `settings-window-server.ts`, `settings-channel/router.ts` |
| Settings are stored per deck app, and learned track data is shared by all of them | `Settings\<ecosystem>`, `Track Data` |
| A store whose records can be deleted doesn't fit `shared-file-store` | Its `CLAUDE.md` |
| Five actions draw through `keyView`; the others redraw through `setRegenerateCallback` | `deck-core/src/sim-view.ts`, `base-action.ts` |
| The renderer draws a PNG embedded in an SVG on every host | `svg-platform-compatibility.md` |

**Assumed until tested:** that the settings page of a key can open a file chooser and draw to a canvas in Stream Deck, Mirabox and Ulanzi. Work Item 6 depends on it, and decision 5 says what happens where it can't.

## Work Items

| # | Concern | Kind | Changelog fragment |
| --- | --- | --- | --- |
| 1 | A stored fingerprint of every key image. Tests only | groundwork | none |
| 2 | The state bar and border as a layer, and the order for a chosen picture | groundwork | none |
| 3 | The list of looks, our icons by name, the lookup and the redraw. Tire Service on it | groundwork | none |
| 4 | The library folder | groundwork | none |
| 5 | Library requests on the settings socket, with the checks on an upload | flagged slice | none |
| 6 | The picker, and adding a picture in the page | flagged slice | none |
| 7 | Key Icon in a key's settings | flagged slice | none |
| 8 | The library page in the settings window | flagged slice | none |
| 9 | Tire keys end to end; turns the flag on and makes the feature visible | complete slice | `Features` |
| 10 | Fuel Service, Pit Crew, Pit Quick Actions | complete slice | its own |
| 11 | Car Control, Setup Brakes, Setup Traction | complete slice | its own |
| 12 | Setup Aero, Engine, Fuel and Hybrid | complete slice | its own |
| 13 | Setup Chassis | complete slice | its own |
| 14 | Camera Controls and the older camera action | complete slice | its own |
| 15 | Look Direction, View Adjustment, Force Feedback, Media Capture | complete slice | its own |
| 16 | Replay Control | complete slice | its own |
| 17 | Replay Markers and the older replay actions | complete slice | its own |
| 18 | Black Box Selector, Splits Delta Cycle | complete slice | its own |
| 19 | Toggle UI Elements, Cockpit Misc, Telemetry Control | complete slice | its own |
| 20 | Race Admin | complete slice | its own |
| 21 | Audio Controls, AI Spotter Controls, Chat, Switch Profile | complete slice | its own |
| 22 | Camera Editor | complete slice | its own |
| 23 | Keys that draw live values: Session Info, Telemetry Display, and the Key Styles with a value | complete slice | its own |

**Order.** #2243 merges first, since it brings the partly on state. Then 1, 2, 3 in turn, and beside them 4, then 5. 6 needs 3 and 5; 7 and 8 need 6 and can run side by side. 9 needs all of them. 10 to 21 follow 9 in any order and can run side by side: each touches its own action folders, its own look lists and its own fingerprint files, and the renderers several actions share (`adjust-styles.ts`, `switch-target-value.ts`) are fitted to the lookup in 3. 22 waits for #2197. 23 is last, because it alone adds a kind of picture.

**Size.** The issue's first table had seven Work Items, and three were far too big. The groundwork no longer moves every action: 10 to 22 move an action to the list and give it pictures in the same pull request, so no file is worked over twice, and none of them moves more than about 45 icons. A Work Item heading past about 1,000 changed lines, tests and generated files aside, is split further. No Work Item changes the artwork.

**The flag** is `customIcons`, a runtime development flag in `platform-features.json` like `trafficRejoin`, off on all three plugins until Work Item 9 turns it on by the steps in `platform-feature-flags.md`, the tests that hold it off included. The settings pages show their part only when it is exactly `true`. Its clean-up Work Item is due the release after. From 10 on a key whose action isn't in the list yet simply has no Key Icon section.

**The interfaces between them** are the image layers (decision 1), the list and the lookup (decision 2), the stored choice (decision 3), the library's functions (decision 4) and the requests (decision 5).

## Decision 1: a key image is made of layers

`icon-composer` gets one function that puts a key together from a background, a picture, a border, a title, a state and the key's own marks.

- **Our own icons keep today's order,** pixel for pixel: border under the artwork, then the bar, with the title where each kind of key has it now. Moving the border up would change every key whose artwork or glow meets it.
- **A chosen picture has an order of its own,** bottom to top: background color, picture, border, title, state bar. A picture that fills the key would otherwise hide its border.
- **The marks,** on a chosen picture: *missing binding* dims the picture and draws the warning over everything; *unavailable* dims the picture and the title; *busy* replaces the picture with the busy mark and wins over the other two, as today.
- **The state is an input,** not part of the artwork: a bar (its color and text, or two halves) and a border color. The bars, their colors and the bar's state names move from `iracing-actions/src/icons/status-bar.ts` to `icon-composer`. What reads the user's global colors, title and border moves to `deck-core`, and `toggleStateFromLevel`, which reads an iRacing level, stays.
- **`assembleIcon` stays** as the call for a key without a state.
- **What `BaseAction` draws over every image stays there:** the disconnected look, the deprecation badge and flags. They are on top of a user's picture with no code for it.
- **The fingerprint.** Work Item 1 commits a test that renders every action's modes and states and stores a hash of each picture, in one file per action. The hash is of the finished SVG, so it is the same on every system. Every later Work Item leaves the hashes alone for a key without a chosen picture; where only the markup changes, that pull request compares the rendered pixels before and after and says so. A pull request that moves 45 icons is then checked by a machine and not by eye.

**Rejected.** *Drawing the user's picture in `BaseAction`, over the finished image:* no action would change, but the bar, the title and the live value are inside that image by then. *Leaving the bar in each action and switching it off by a parameter:* seven copies of the same rule.

## Decision 2: one list of looks

A **look** is one thing a key can show, such as Refuel, or Zoom with direction Increase. Each action has a data module beside it that lists its looks:

- **A look has** an id, a name, its states, and what we draw for each state: one of our icons, or the action's own drawing, as for the tire styles and the ABS symbol. The id is made of the settings that choose the icon today, spelled as they are stored: `zoom/increase`. An id never changes once released.
- **States come from one set of names:** Normal for a key with no state, On, Off, Partly on, Not available. An action with others, such as Tire Service's No tires or Pit Crew's two halves, adds its own with a name.
- **The list imports no sim package,** so the settings pages and the website read it. The settings page's copy is generated at build time, never committed, and declared in `turbo.json`: a committed one would conflict in every Work Item from 10 on.
- **`deck-core` owns the format** of a look and the check, so another sim's actions use both.
- **The check** compares the list with each action's settings, so a mode without a look, or a look nothing can reach, fails the build.
- **Our icons by name.** `@iracedeck/icons` gets a generated index from `family/variant` to the SVG, the key the 2026-07-16 designer spec recorded. Actions look an icon up there instead of importing it. Icons that need a live value or a number to be drawn are in the index but not offered to a user.
- **One lookup** in `deck-core` answers which picture a key shows: its settings, the look and the state in; our artwork, the action's own drawing or a user's picture out. An action passes the answer on to the layers and never knows the library.
- **`deck-core` imports neither the icons nor the library.** It defines where pictures come from as an interface, and `plugin-runtime` hands it the index and the library at startup, as it does the renderer.
- **A new choice redraws the key** in both ways of drawing: the resolved picture, or that it is missing, becomes part of `KeyLook`, and the actions with a regenerate callback run it. When the library changes, one path in `BaseAction` does both for the keys that use it, modeled on the one for a changed global setting.
- **The rendered image cache** (`rasterizer-service.ts`) holds 512 entries keyed by the whole image text, which was fine for our small icons. Work Item 3 keys it by a hash and limits it by bytes, so pictures can't fill the memory.

**Rejected.** *Reading the looks out of each action's code:* the choice sits in switches of many shapes. *One big table:* every Work Item from 10 on would edit the same file.

## Decision 3: what a key stores

- **`keyIcons`** in the common settings: from `<look>/<state>` to a choice, which is one of our icons (`{ "own": "fuel-service/refuel" }`) or a library picture (`{ "library": "<id>", "name": "my-refuel" }`). The key stores the choice, never the picture.
- **It is kept per look.** Changing a key's mode and back brings its pictures back.
- **A picture for all states.** Each look also has the state **All states**. The lookup takes the state's own choice, then All states, then our icon. With the bar on, one picture is all most keys need, and without this it would be picked four times.
- **`stateOnTop`**, on by default: whether the bar and the state border are drawn over a **chosen** picture. Our own default icons always have theirs. The key's own Border setting still works with it off, in the user's color.
- **An action's Key Style** applies to the states that keep our default icon. A chosen picture replaces the whole drawing.
- **The title** follows its settings as today, with the action's default text. **Warnings are always drawn.**
- **An unavailable key** (`dimmed`) shows the chosen picture dimmed. It is not a state of its own.
- **An entry that can't be read** is dropped by the schema itself, and never costs the key its other settings, in any action.
- **A dial** shares these settings with keys and ignores both.
- **Copying a key** in the deck app copies the choice. A profile on another PC keeps it too, and there the picture is missing until it is added.

**How a choice is drawn.** Our icon: like the default one, with its own default colors under the user's color settings, fitted in the area the title and the bar leave free. A library picture: fitted to the whole key without cropping, with the key's background color around it and through it where it is transparent. The bar then covers its lower third. Graphic scale applies to both.

**Rejected.** *Shrinking a user's picture to the space above the bar:* a picture drawn as a whole key would sit in a frame. Niklas asked for the bar on top. *Storing the picture in the key's settings:* every key would carry a copy, and the deck app's settings aren't built for it.

## Decision 4: the library

A new sim-neutral package, `@iracedeck/icon-library`, over `persisted-file`. The folder is `%LOCALAPPDATA%\iRaceDeck\Icons`, shared by all deck apps like the track data.

- **`persisted-file` learns two things first:** to write bytes, and to rename without overwriting. It writes text only today, and no other package may rename files itself.
- **One file per picture, `<name>.<id>.png`,** and no index. The id is the first 16 hex digits of the SHA-256 of the file's bytes, so the same picture added twice is one entry, two deck apps can add at the same moment, and nothing can overwrite anything. A file whose name or content doesn't fit is left alone and not listed.
- **Every picture is a PNG of at most 288 x 288,** twice the size keys are drawn at, and at most 256 KB. The package checks the signature, the size in the header and the byte count before it writes.
- **A rename** renames the file. Keys refer to the id, so nothing else changes; the name stored on a key is only for the message when the picture is missing.
- **A picture never changes under its id,** so a plugin reads it once and keeps it. A picture that isn't there is looked for again when the key appears or its settings change, and when this plugin's library changes.
- **Missing:** the key shows our icon, and its settings say which picture is missing. Adding the same file again usually gives the same id and repairs every key, since the picture is made the same way; it is not promised across deck apps.
- **Deleting always asks.** The question says on how many of the keys now on the decks the picture is, and that keys on other pages, profiles or deck apps aren't counted. The plugin can't see those, so a list of every use, as the issue has it, would be wrong exactly when it matters.

**Rejected.** *An index file with names:* two plugins writing it, for what the file name can hold. *Random ids:* no repair after a delete or on a new PC. *Keeping the original file or an SVG:* an SVG can point at other files, and every reader would need the checks.

## Decision 5: adding a picture

- **The page makes the picture.** The user chooses a PNG, JPEG, WebP, GIF or SVG of at most 20 MB. The page loads it as an image, draws it to a canvas and sends a PNG. One that comes out over the size limit is drawn again at 144 x 144. In an image element an SVG runs no script and loads nothing from outside, and the plugin needs no decoder for five formats. An animated GIF becomes its first frame.
- **One request frame** on the settings socket, `iconLibrary`, with an id, an operation (`list`, `get`, `add`, `rename`, `remove`, `ownIcons`) and an answer to the same socket with the same id. The server hands it to an injected handler and knows no more about it, as with its commands.
- **A page never sends a path.** Names are cleaned into one safe file name part, and pictures are named by id.
- **The page checks the size before it sends.** A frame over the socket's own limit of 100 MB closes the socket, and the page would then fall back to the deck app's copy of the settings. The handler checks the picture again.
- **The PI router** sends `iconLibrary` over the loopback socket only, never to the deck app, in every state it can be in; today it passes unknown frames on. Without that socket the picker says that the library can't be reached.
- **`list` sends ids and names,** and the picker asks for a picture when it scrolls into view.
- **No file chooser in a deck app's settings page:** there the button opens the library page in the settings window, and the new picture appears in the picker when the user comes back. Which apps need that is a constant per plugin, set from the test, not guessed at run time.

**Rejected.** *An upload over HTTP:* a key's settings page has another origin, and the server never sends a CORS header. *A file dialog opened by the plugin:* it opens behind the deck app, and needs native code on each system. *Converting with our own renderer:* it reads SVG only, and would follow file references in one.

## Decision 6: what the user sees

- **Key Icon** is a section in a key's settings, below the action's own. It has a row for All states and one for each state of the current look, with a small picture, its name, Choose and Default. A key with no state has one row. Below them is **Draw the state on top**, shown only for a look with states.
- **The color section** follows the choice: the colors and defaults of the chosen icon, and only the background for a library picture. Today it shows the defaults of the action's first icon.
- **Choose** opens the picker in the same page: **Your icons** and **iRaceDeck icons**, a search field, and Add picture. A new picture is used for that row at once.
- **Icons** is a new tab in the settings window: the same grid, with Add, Rename and Delete, and our icons to look through.
- **It isn't shown for a dial.**

## Sim boundary

**Neutral:** the layers and the state bar in `icon-composer`, the lookup, the stored choice and the format of a look with its check in `deck-core`, the library in `icon-library`, the requests in `settings-window`, and the picker in `pi-components`. Another sim's plugin uses all of it unchanged and brings only its own actions' lists. **In `iracing-actions`:** each action's list, since the actions are there; it reads no sim package. Which state a key is in is decided where it is today, and moves with #714. Nothing here reads telemetry.

## What else changes

- **Usage data:** a report may say that a key has a chosen picture, never its name or id. `usage-catalog.test.ts` covers the new settings. Snapshots leave the name out too.
- **The Architecture page:** the new package, its edges, and the picture's way from upload to key.
- **`icons.md`, `key-icon-types.md`, `settings-window.md`** and the `CLAUDE.md` files of the changed packages, each with the Work Item that changes it.
- **The website:** a page on using your own icons and what size to draw, with Work Item 9. The icon gallery and `icon-defaults.json` read our icons through the new index.
- **#2197** already plans one list of modes for the camera editor. Work Item 22 makes its looks from that list and adds no second one.
- **#2145 and #714** move actions to the neutral contract. A Work Item here and one there never have the same action open at once; whichever comes second follows.

## Out of scope

- Dial screens.
- Sharing, exporting or downloading icon sets, and a complete alternative set of ours.
- Animated pictures.
- Editing or cropping a picture in iRaceDeck.
- A default picture for every key of an action. A picture is chosen per key.
- Drawing new icons of our own.

## Testing

**Before Work Item 5,** on Niklas's PC: a test page in the settings of one key, in Stream Deck, Mirabox and Ulanzi. It opens a file chooser, draws a PNG and an SVG to a canvas, and sends 350 KB over the settings socket. The result decides each plugin's constant in decision 5.

**Unit and integration**

- The fingerprint of every key, unchanged by every Work Item.
- The lookup: own choice, All states, our icon, missing picture, unreadable entry, each with and without `stateOnTop`.
- Each look list against its action's settings.
- The library: two processes adding, renaming and deleting in one folder; wrong signature, size and header; names with reserved characters; foreign files in the folder.
- The requests: without a token, over the size limit, with a path in the name, with an unknown id.
- The router: the frame never reaches the deck app, on all three bridges.

**By hand, Niklas**

- *Work Item 9:* add a picture from a tire key, use it for all states and then one state, switch the bar off, rename and delete it. The same library in a second deck app.
- *Work Items 10 to 23:* one key of each action, with one own picture and one of our icons.
