> **Issue:** [#2194](https://github.com/iracedeck/iracedeck/issues/2194) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Match iRacing's controls to iRaceDeck from the settings window (epic)

## Goal

Every iRaceDeck button that presses a key or a SimHub role does what it says in iRacing, without the user setting the same control up twice. Not damaging the user's control setup comes before finishing the job: when something is not as expected, nothing is written and the window says why.

**What users get.** A list of what doesn't match and why. One click to take over the keys iRacing already has. A ready-made iRacing control profile with keys for the 128 bindings that have no default.

**What we get.** #2192 merges first, since its corrected camera keys are what this compares and writes. Wrong defaults become visible (#2192 would have shown as nine reversed pairs), and most "the button does nothing" reports answer themselves.

## What we know, and how

| Fact | Source |
| --- | --- |
| The layout of `controls.cfg`, version 20/8, below | Niklas's files, and independently [iBinds](https://github.com/IanBertolucci/ibinds) (MIT), whose author edited a profile on another PC, saved it in the sim and read it back |
| iRacing loads a file a tool generated, and saves it again | Both |
| Global and per-car control profiles came with 2026 Season 3, existing settings became a global profile called `Baseline`, and per-car setups became profiles named after the car | Search summaries of iRacing's release notes. The notes themselves could not be opened from here |
| `[ControlProfiles]` in `app.ini` has one line per car with a profile of its own (`chevyvettez06rgt3=<profile>`), and `Global` for every other car | Niklas |
| iRacing writes `app.ini` only when it closes | Niklas |
| A DirectInput instance GUID can be saved and used later, and means nothing on another PC | [Microsoft](https://learn.microsoft.com/en-us/previous-versions/windows/desktop/ee416610(v=vs.85)) |
| Two identical controllers can swap instance GUIDs when one is unplugged | Reports from [SDL](https://discourse.libsdl.org/t/patch-fix-adding-removing-directinput-joysticks/21734) and Wine developers, not Microsoft |
| A slot in SimHub's mapping file counts from 0 and is controller `n div 128 + 1`, button `n mod 128` | Niklas's mapping and binding table agree on all 326 rows |
| SimHub 9.13.15 can make several virtual controllers of 128 buttons each, named `SH ControlMapper 1`, `2` and `3`, and iRacing shows and accepts each as its own controller | Niklas, with three |
| Importing a mapping into SimHub replaces the user's own, and breaks the source controllers' settings where a role's name differs | Niklas |

**Not known**, and tested before the Work Item that needs it (*Tests in the sim*): what iRacing stores for a key on a non-US keyboard, whether iRacing also waits until it closes to save `controls.cfg`, whether a new profile folder shows up without the sim having made it, and what a fresh install looks like.

### The file

Little-endian. `GFCC`, version, length, a settings block; then `LRTC`, version, length, and records to exactly that length; then up to a few bytes of padding. The two lengths differ in kind: `GFCC`'s covers the whole rest of the file, so it is the file's size minus 12, and `LRTC`'s covers the records only. The settings block has no length of its own and ends where `LRTC` begins. A record is a name, a zero byte and 68 bytes: a flag, the accepted types, the type (0 none, 1 axis, 2 button, 4 key) and 56 bytes that depend on the type.

Three details matter beyond that:

- **One button record can hold several buttons** of one device. It is read as such and never reduced to one.
- **Buttons 128 to 159 are the directions of a hat switch**, so a number above 127 is not an error.
- **Punctuation codes run in ASCII order** (`[` 0x76, `\` 0x77, `]` 0x78). iBinds lists the brackets the other way round, but profiles iRacing saved on Niklas's PC hold `[` as 0x76 and `]` as 0x78.

## Work Items

| # | Concern | Kind | Changelog fragment |
| --- | --- | --- | --- |
| 1 | Read the profile; the table from binding to control | groundwork | none |
| 2 | The comparison and its result | groundwork | none |
| 3 | The check in the settings window; makes the feature visible | complete slice | `Features` |
| 4 | Take over iRacing's key, with undo | complete slice | its own |
| 5 | Create a profile with keys | complete slice | its own |
| 6 | SimHub: check and take over roles | complete slice | its own |
| 7 | SimHub: write virtual controller buttons | complete slice | its own |

1 and 2 run in parallel against the types below. 3 needs both, 4 needs 3, 5 needs 4 and iRacing's answer. 6 needs 4 and #1964's Work Items 1 and 3, with the additions in decision 7. 7 needs 5 and 6. No flag: 3 is useful alone, and so is every step after it.

## Decision 1: change our side first, iRacing's only where it has nothing

The first proposal wrote iRaceDeck's keys into iRacing. **A control holds one binding, so a key written there removes the wheel button that was on it.** A user who has the pit limiter on the wheel would lose it. So each control is treated by what iRacing has on it:

| iRacing has | What is offered |
| --- | --- |
| The same key | Nothing. It matches |
| Another key | Use iRacing's key in iRaceDeck (WI 4). iRacing is not touched |
| Nothing | Add a key in a new profile (WI 5) |
| A SimHub virtual button | Use the matching role in iRaceDeck (WI 6) |
| A button or axis on a real controller | Nothing. The window says the control is on that controller and that a deck key can't press it; SimHub can put both on one role |
| Something we can't read | Nothing. The window says so |

**A binding that is a SimHub role in iRaceDeck** is shown as "can't be compared yet" until WI 6, whatever iRacing has. SimHub may turn the role into a key or into a button, so neither a key nor an unbound control proves it wrong. It is never replaced by a key.

A key or a button that is already on a control is never replaced, except a key by a SimHub button in WI 7, one ticked row at a time.

Most of the value therefore arrives before anything is written to iRacing, which is why taking over iRacing's keys comes before writing.

## Decision 2: which profile

- **Documents** comes from the Windows known-folder call, never from `%USERPROFILE%`.
- **The profiles are the folders** under `Documents\iRacing\profiles\controls`, and a folder's name is the profile's name. A user has one or more. The window lists every folder that holds a `controls.cfg`, and the user can check any of them.
- **The one preselected** is `Global` in `[ControlProfiles]`, which iRacing uses for every car without a line of its own. The list shows which cars use each profile, and "all other cars" for the global one.
- **While iRacing runs, the answer can be old.** `app.ini` is written when iRacing closes, so a profile picked since then isn't in it. The check still runs, says "as iRacing last saved it", and runs again by itself when iRacing closes.
- **The name is taken as written,** spaces included (`iRaceDeck SimHub Virtual Controllers`), and matched to a folder without regard to case. It only ever picks from the folders found, so a strange value in `app.ini` can't lead anywhere else.
- **The root `controls.cfg` is never read.** It can be months old.
- **A new profile reaches only the cars it is picked for.** After a write, the window names the cars that have a line of their own, since picking the profile as the global one doesn't change them. A car is shown by the name in `app.ini`; we have no list of nicer names.

| What is found | What the user sees |
| --- | --- |
| No `iRacing` folder | "iRacing's folder wasn't found in Documents." |
| No profiles | "iRacing has no control profile yet. Start iRacing, set up your wheel and pedals, save a profile, and check again." |
| `Global` is missing, or names a folder that is | That, and the list of profiles to choose from. None is preselected |
| Another format version | "iRacing has changed its control file. iRaceDeck needs an update." Nothing is read from it |
| A damaged file | "This file can't be read safely." and which profile it is |
| The file is in OneDrive and can't be downloaded | That, and a Try again button |

`joyCalib.yaml` is never parsed. A profile without one can be checked, but not used as the source of a new one.

## Decision 3: the table from binding to control

One table, in `@iracedeck/iracing-controls`, gives every iRaceDeck binding its iRacing control, by name. It is written out, never derived from the words Increase and Decrease: for Latitude, Yaw, Pitch and FOV Zoom our "+" is iRacing's `Dec`, and for the other camera pairs it isn't. A test requires an entry for every key in `BINDING_SETTING_KEYS`, or a named reason for having none. Only that test sits in `iracing-actions`, which owns the list and takes `iracing-controls` as a development dependency; `iracing-controls` can't import `iracing-actions`.

`binding-reference.csv` gives the control names. The camera rows were checked against it for this spec: with #2192 fixed, every camera default lands on the control its entry will name.

**The table is also what may be written.** A control that is not in it can't be changed, so a control iRacing adds later is safe without anyone thinking of it. On top of that, a second list is never written even if someone adds it to the table: steering, throttle, brake, clutch, their second inputs, handbrake, every gear, and all four up- and downshifts. The same goes for any record that accepts an axis or holds one.

Four iRaceDeck bindings are for such controls (Handbrake, Second Clutch, Second Up Shift, Second Down Shift). They are checked and can be taken over from iRacing, and the window says they have to be bound in iRacing by hand. The 24 rows in the CSV for gears and second pedals stay in the SimHub mapping file, and this feature never writes them.

## Decision 4: keys on other keyboard layouts

iRaceDeck sends a physical key. iRacing seems to store the character it produces. The two agree on a US keyboard and not on a Finnish one: there the default `[` and `]` of FOV Zoom arrive as `å` and `¨` and do nothing in the sim, although the profile holds `[` and `]` (#2208).

- **Compare** by turning the physical key into a character with the user's current Windows layout, and that into iRacing's code.
- **Take over** by going the other way. A character that needs Shift or AltGr on this layout, or that no key makes, is shown as "can't be taken over on this keyboard".
- **Add** only function keys, letters and digits that the layout gives without Shift. No punctuation, ever.
- **If the layout can't be read**, everything but function and navigation keys is shown as "can't be compared", not as wrong.

**The comparison uses the key iRaceDeck really sends.** Today a default on a symbol is sent as its position on a US keyboard, so on a Finnish layout `[` is compared as `å` and shown as different, which is true. #2208 may change how a default finds its key; the comparison then asks the same code instead of working it out a second time.

If the test shows iRacing stores the physical key instead, the translation step is removed and nothing else changes.

## Decision 5: choosing free keys

128 bindings have no key, so keys have to be found for them.

- A binding that already has a key in iRaceDeck keeps it, if nothing in the profile uses it.
- Otherwise it gets one from a fixed list, in the same order every time: Ctrl+Shift and Shift+Alt with letters and digits; then Ctrl+Shift, Ctrl and Shift with F1 to F12.
- **Left out:** any combination with both Ctrl and Alt, which can lock iRacing's chat (#1508); Alt with a function key, because of Alt+F4 and graphics overlays; and iRacing's own shortcuts in `docs/keyboard-shortcuts.md`, whether or not the profile lists them.
- **A key counts as used if any record in the profile has it.** iRacing allows one key on a driving control and a camera control at once, and its defaults do that nine times among our bindings alone. A key we add never relies on it.
- **What is reserved comes from the sim's side:** the reserved keys, the modifier combinations that may not be used, and which controls are ticked one by one. The choosing itself knows no sim.
- Hotkeys of other programs can't be seen. The preview says so.

The list holds 108 combinations before the used ones are taken out, fewer than the 128 bindings without a key. That is intended: the user ticks groups, such as Brakes or Traction Control, and few drivers need them all. When the list runs out, the remaining rows say so. **Enter/Exit/Tow, Ignition and Starter are never part of a group** and are ticked one by one.

The new key is saved in iRaceDeck and written to the profile in one step. iRaceDeck's side is saved last, and only after the profile has been verified.

## Decision 6: writing a profile (WI 5)

The source is the profile that was checked, both files from the same folder.

1. **iRacing is closed.** Asked of Windows by process name at that moment. `isIRacingRunning()` is not enough: it reports what the deck host or the SDK last said, Ulanzi reports no program starts at all, and the sim saves its controls when it closes. iRacing's own launcher may stay open.
2. **Read the source again** and stop if it differs from what the preview showed.
3. **Back up** both files to `%LOCALAPPDATA%\iRaceDeck\iRacing controls\<time>`, and read them back. The last 20 backups are kept.
4. **Build** both files in a temporary folder beside `controls`, not inside it, where iRacing could list it. `joyCalib.yaml` is copied byte for byte.
5. **Verify** the built file with a separate check that shares no code with the writer beyond the parser: only the intended records differ, and in nothing but type and payload; protected records, settings block, order and padding are identical; no device appears that the source didn't have, except one WI 7 added and DirectInput lists.
6. **Move the folder into place.** Windows refuses the move if the name is taken, so two decks doing this at once can't overwrite each other.
7. **Read it back** from its final place.
8. **Save iRaceDeck's new keys,** and tell the user to pick the profile in iRacing. `app.ini` is never edited.

A failure before step 6 leaves nothing behind but the backup. OneDrive locks are retried for a few seconds, then reported.

**Name.** `iRaceDeck`, or `iRaceDeck 2` and so on if that folder exists.

**Running it again.** When the source is a profile iRaceDeck created, that profile is updated in place: starting from its present content keeps every change the user has made since. The steps are the same, with only `controls.cfg` replaced, and its bytes are compared with step 2's once more just before. A profile counts as ours when its name and creation time match the record in a small file of our own, kept through `shared-file-store` because every deck host reads and writes it. If either differs, it is treated as the user's and a new one is made.

**Restore** lists the backups and puts one back as a new profile. It never writes over one.

**Every write is shown and confirmed first**, control by control. Nothing runs by itself, at an update either.

**If the Windows addon didn't load** (Smart App Control can block it), the check and the write are both unavailable. The window says so, beside the banner the other addons already get.

## Decision 7: SimHub (WI 6 and 7)

**The link between a role and a button is measured, not read.** The first proposal read SimHub's own settings file, which is undocumented and can be saved late. Instead iRaceDeck starts the role over the API it already uses, and the controller listener (#1964) reports which device and button went down. That tests the whole path, needs no file and can't be a step behind.

- It runs only when the user asks, with iRacing closed, after a note that SimHub will press these buttons for a moment.
- One role at a time, and each is always stopped again. A role that presses nothing, or more than one button, is reported and not used.
- Only the roles on the list are pressed. The mapping file we offer for import is one way to get them; any mapping that has the roles works. **The window never asks a user to import it as a step,** because an import replaces their mapping. It links the setup page, which says to export the old one first, and otherwise works with the roles they already have.

**The device.** `controls.cfg` names a device by its DirectInput instance GUID. DirectInput also gives each device's path, the one the listener reports, so the two are joined by path and never by name. A GUID is used only when DirectInput lists it at that moment. If a device with the same vendor, product and path has another GUID in the file, we have misunderstood something: stop, and say so.

**Virtual controllers** are found by being pressed, so their product ids are not a list in our code, a third one needs nothing, and vJoy works the same way. If none answers, the window says to start SimHub and, in Control Mapper, to set Output mode to Virtual controllers and check that each one says Connected. Too few controllers for the mapping looks the same as a role that presses nothing, so that message names the number of controllers too.

**GUIDs** are never sent, logged, put in the Telemetry Snapshot or stored in settings. They are read each time.

**What #1964 has to add first,** as an amendment to its spec:

- The DirectInput instance GUID of a device, looked up by its path.
- A measuring session that pauses every binding while it runs, so a pressed role can't also run a command. Today only its own bind screen does that.
- A listener that several users can hold at once, so one ending doesn't stop the other.

**Numbering.** `controls.cfg` and SimHub count buttons from 0 and #1964 from 1. The types below count from 1, and iRacing's package converts.

**Rejected: `EnumDevices` in `iracing-native`.** A controller belongs to no sim. It goes in #1964's `controller-native`.

## Interfaces

The sim's side knows its files. `control-match` runs the steps, so a second sim gets the backup, the checks and the order for free.

```typescript
/** A physical key and its modifiers: `code` is KeyboardEvent.code, as our bindings store it. */
interface PhysicalChord {
  code: string;
  modifiers: readonly ("ctrl" | "shift" | "alt")[];
}

/** What a sim has on one control. Buttons count from 1. */
type SimBinding =
  | { kind: "none" }
  | { kind: "key"; chord: PhysicalChord }
  | { kind: "key-unreadable"; text: string } // no such key on this keyboard layout
  | { kind: "button"; device: DeviceHandle; buttons: readonly number[] } // the handle lasts one run
  | { kind: "axis" }
  | { kind: "unknown" };

interface SimControl {
  setting: string; // iRaceDeck's binding key
  label: string; // the sim's name for the control
  binding: SimBinding;
  access: "writable" | "confirm-singly" | "protected";
}

interface SimControlProfile {
  name: string;
  controls: readonly SimControl[];
  usedChords: readonly PhysicalChord[]; // by any control, also ones we have no binding for
  unreadableKeys: number; // used keys this layout can't express; a key we add is never one of them
}

type Verdict =
  | { status: "match" }
  | { status: "take-over"; value: BindingValue } // a key or a SimHub role, as settings store it
  | { status: "add"; chord: PhysicalChord | null } // null: no free key left
  | { status: "on-controller"; deviceName: string }
  | { status: "bind-by-hand" }
  | { status: "cannot-compare"; reason: CompareReason };

type ControlChange =
  | { setting: string; to: { kind: "key"; chord: PhysicalChord } }
  | { setting: string; to: { kind: "button"; device: DeviceHandle; button: number } };

/** The sim's side: where its files are and what is in them. No order, no backup, no settings. */
interface SimControlFormat {
  processNames: readonly string[]; // must not run during a write
  reserved: { chords: readonly PhysicalChord[]; modifiers: readonly (readonly string[])[] };
  locate(documents: string): Promise<{ profiles: readonly ProfileRef[]; defaultProfile: string | null; perCar: ReadonlyMap<string, string> } | ReadFailure>;
  parse(files: ProfileFiles, keys: KeyboardLayout): SimControlProfile | ReadFailure;
  build(source: ProfileFiles, changes: readonly ControlChange[], keys: KeyboardLayout): ProfileFiles | BuildFailure;
  verify(source: ProfileFiles, built: ProfileFiles, changes: readonly ControlChange[]): readonly string[]; // [] is fine
}

/** control-match's service: one per plugin. It holds the last result, so the page only names rows. */
interface ControlMatch {
  check(profile?: string): Promise<CheckResult>; // a verdict per setting, or a ReadFailure
  takeOver(settings: readonly string[]): Promise<void>;
  undoTakeOver(): Promise<void>;
  preview(settings: readonly string[]): PreviewResult; // the changes, with an id
  write(previewId: string): Promise<WriteResult>; // refused if anything changed since the preview
  backups(): Promise<readonly BackupRef[]>;
  restore(backupId: string): Promise<WriteResult>;
}
```

`ProfileFiles` is the bytes of each file by name. `ReadFailure`, `BuildFailure`, `CompareReason` and the failures in `WriteResult` are closed lists of names. The window has one sentence for each, and never shows an error's own text.

The service is handed the format, file access, the Windows calls and a function that saves bindings. For WI 6 it is also handed the listener and SimHub.

## In the settings window

A button, **Compare with iRacing**, on the Key Bindings tab opens the result there: a count, then the rows that differ by group, each with iRaceDeck's key, iRacing's key and what can be done. Rows that match are folded away. "Use iRacing's key" can be pressed per row or for all, and the last run can be undone until the window closes.

The plugin does the reading and the writing. The page sends which rows or which preview, never a path, a key code or a file. Progress and results reach it as one run-scoped settings key, the way #1964 sends its live state, and nothing of it is stored. All three deck hosts use the same window, so they behave the same.

## Sim boundary

**Neutral:**

- `@iracedeck/control-match`, new: the types and the service above: the comparison, the choice of free keys, taking over, and every step of decision 6. It depends on `settings` for the shape of a binding, and on `persisted-file` and `shared-file-store`.
- `@iracedeck/windows-native`, new: the Documents folder, the keyboard layout and whether a process runs. None of them is about a sim, and `iracing-native` is where they would otherwise pile up. Mocked off Windows, signed with the others (#1886), and its load status is reported beside theirs.
- `persisted-file` gains an atomic write of bytes, since `writeFileAtomic` takes text only, and moving a finished folder into place, which `voice-packs` does with an exemption of its own today. It moves to the shared one, and the exemption goes.

**iRacing only**, in `@iracedeck/iracing-controls`, new: the `controls.cfg` format, `app.ini`, the profile folders, the table, the protected list and the reserved keys. It implements `SimControlFormat` and decides nothing about when or whether to write.

`plugin-runtime` builds the service with iRacing's format and gives the settings window's command handler one small function per command.

## Alternatives rejected

- **Write iRaceDeck's keys over iRacing's.** Decision 1.
- **Edit the active profile.** Simpler for the user, but a mistake would reach the pedals they race with.
- **Always create a new profile, also on a second run.** Safest, but leaves a row of old profiles and makes the user pick again each time.
- **Point users to iBinds.** It can't write keys with Shift, Ctrl or Alt, and knows nothing about iRaceDeck's bindings.
- **Ship a ready-made `controls.cfg`.** It would carry someone else's steering, pedals and device GUIDs.

## Asking iRacing

I found no rule that names this file. I could not open the current terms of use from here, so they are unread. The question to iRacing is whether a tool may create a new control profile, at the user's request and with the sim closed. WI 1 to 4 only read, and don't wait for the answer. WI 5 and 7 do.

## Out of scope

- Steering, pedals, shifters, gears, handbrake, calibration and force feedback.
- Selecting the profile in iRacing.
- Removing a wheel button from a control.
- Changing SimHub's mapping.
- Quick chat texts and other iRacing settings.
- Format versions other than 20/8. A new one is added when we have files to test with.

## Testing

**Tests in the sim**, on copies, by Niklas or with his go:

| Before | Test |
| --- | --- |
| WI 2 | On a Finnish layout, bind the key right of P, a letter and Shift with a digit in iRacing, and read the codes. |
| WI 1 | Give a profile a name with å, ä or ö, select it, close iRacing and read `app.ini`, for the file's encoding |
| WI 1 | Change a key in iRacing without closing it, and see if `controls.cfg` has changed |
| WI 5 | A copied folder with a new name: does iRacing list it, with and without its launcher open? |
| WI 5 | Rename the profiles folder, start iRacing, and see what a fresh install makes. Then put it back |
| WI 6 | Compare DirectInput's GUIDs and paths with `controls.cfg` for every device, before and after a restart, another USB port and a SimHub reinstall. Also on a second PC |

**Unit.**

- An unedited file comes out byte for byte the same.
- Whatever is planned, protected records never change. Checked with generated plans, not picked examples.
- A file cut at any byte, or with any length or version changed, is refused and nothing is written.
- Every binding has a control or a reason, and the corrected camera defaults compare as matching.
- Each step of a write fails in turn: the source is untouched, and no half-made profile is left.
- A folder taken between the check and the move is not written over.

**Fixtures** are real files with every GUID replaced and the profile names changed, checked by a test that refuses any GUID outside the made-up ones. The 2024 file with version 7 must be refused.

**By hand (Niklas).** WI 3 and 4: the list agrees with iRacing's Controls page, and a taken-over key works. WI 5: in the created profile, steering, pedals and shifters first, then one control of each kind; then a second run and a restore. WI 7: the same, with SimHub.
