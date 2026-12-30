> **Issue:** [#2243](https://github.com/iracedeck/iracedeck/issues/2243) · **Related:** [#2244](https://github.com/iracedeck/iracedeck/issues/2244), [#1822](https://github.com/iracedeck/iracedeck/issues/1822), [#2145](https://github.com/iracedeck/iracedeck/issues/2145) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Tire keys show at a glance whether the tires will be changed

A Tire Service key in Toggle Tires or Change All Tires gets a **Key Style**: Car (the default), Tires or Text. All three show the same five states. The key's press stays as it is.

## Decision 1: what a key shows

**Its tires.** Toggle Tires is about the tires ticked on the key, expanded to what the car can change (`coerceTireRequest`, #954). Change All Tires is always about all four.

**Its state** compares those tires with what the crew will do now:

| State | When | Color | Words |
| --- | --- | --- | --- |
| On | every one of the key's tires will be changed | green | `ON` |
| Off | none of them will | red | `OFF` |
| Partly on | some of them will | amber, dark text | `1 OF 2`, `2 OF 4` |
| Not available | iRacing isn't reporting the tires | gray | `N/A` |
| No tires | no tire is ticked on the key | gray | `NO TIRES` |

- **Other tires don't count.** With all four on, a key for the left tires says ON, because its tires will be changed. A press in Select configured tires would then leave only the left ones on. The key says what will happen in the pits, not what a press would do.
- **Not available** is no telemetry, or telemetry without `PitSvFlags`. Today both look like four tires off, which is a guess. No tires wins over Not available, since it is the key's own setup that is missing.
- **Color is never alone.** A tire that will be changed is filled and one that won't is hollow; one that isn't the key's is a faint dashed outline; and the words say the state.

**Rejected.** *Showing whether the pit order matches the key exactly:* a left key would say OFF while the left tires are about to be changed.

## Decision 2: the three styles

| Style | Drawing | Words |
| --- | --- | --- |
| **Car** | the car between four tires, larger than today | the state in the bar |
| **Tires** | four larger tires, no car | the name and the state in the bar: `LEFTS ON`, `FRONTS 1/2`, `LF OFF` |
| **Text** | the name as large as it fits on a background in the state's color | the state below the name |

- **Names.** `LF`, `RF`, `LR`, `RR` for one tire. For two on a side or an axle and for all four: `LEFTS`, `RIGHTS`, `FRONTS`, `REARS`, `ALL` in Tires, and `LEFT`, `RIGHT`, `FRONT`, `REAR`, `ALL` in Text, where a letter less means larger letters.
- **No name.** Two tires across from each other, three tires and no tires have none. Tires then shows only the state in the bar (`1 OF 3`), and Text draws the key exactly as Tires does.
- **Text sizes** are a fixed table per name, not fitted at run time, so a key never changes size with its state. A test holds each name against the key's width with the bundled font's metrics.
- **Text's green and red are darker** than the bar's, for contrast with white letters. The amber is the same, with dark letters.

The samples Niklas saw on 2026-12-30 are the reference for layout: five states, every combination, and a row at real key size. The final artwork is approved on a review page before it is committed.

**Rejected.** *A word above small tires,* and *the whole key lit without words:* drawn, and neither read better than these three. *One style for everyone:* the people who asked chose different ones.

## Decision 3: the setting

- **`keyStyle`**, `car` | `tires` | `text`, on the key. The label is Key Style, as on the paired adjust keys, shown only for Toggle Tires and Change All Tires, below Mode.
- **Unset is Car,** read that way and never written, so every existing key changes with the update and nothing migrates. An unknown value reads as Car and never resets the key's other settings.
- **No Legacy option.** The old look is the reported problem.
- **Not in the global defaults.** It is a choice about one action's keys.

## Decision 4: the key's other look settings

The new keys follow the shared status bar's rules (`icons.md`, tri-state toggles):

| Setting | Car and Tires | Text |
| --- | --- | --- |
| Background color | used | ignored: the background is the state |
| Text color, icon color | ignored, as the bar and the car's gray are fixed today | ignored |
| Border | the state's color. Whether it is drawn, its width and its glow follow the user's settings, and it is **on by default** here | off by default; drawn in the state's color when switched on |
| Title | locked off (`showTitle: false`, `position: top`) | the same |
| Graphic scale | the tires and the car, never the bar | ignored |

- **Border on by default** is new for a status bar key. It comes from the icon's own `<desc>` default, so a user's global or per-key choice still wins.
- **A title typed on a key** is kept in its settings and not drawn while Show Title is Inherit. With Show Title on it is drawn, as on every key with a status bar until #1822 makes the lock bind there too. The changelog says that tire keys no longer show the title by default.

## Decision 5: where the code goes

`tire-service.ts` is near 1,000 lines, so nothing is added to it but the calls:

- **`tire-key-state.ts`:** the key's tires and the four readings in, the state, count and name out. `coerceTireRequest` and the corner type move here from `tire-service.ts`, with a granularity type of its own, so that nothing imports back into the action. No sim import.
- **`tire-key-render.ts`:** a style and that result in, the image out. No sim import, so the website's icon gallery can draw its samples through it (`TEMPLATE_SAMPLES`).
- **`icons/status-bar.ts`** gets `statusBarPartly(text)` and an optional text for the other three. `ToggleState` is left alone, so no other toggle has to answer for a state it doesn't have; the bar's own state type is `ToggleState` plus `partly`. #2244 makes this bar a layer, and uses the state names here.
- **Reading the tires** stays one function in the action, `PitSvFlags` in and four booleans or `null` out. #2145 replaces it with the neutral state.
- **Change All Tires redraws on telemetry.** Its state key is only its mode today, so it would never change. The state key of both modes becomes the drawn result: style, tires, state and count, plus the look settings it already has.
- **`change-all-tires.svg`** is no longer drawn on a key. It stays the picture in the action list and the gallery only if something still imports it; otherwise it goes, with its entry in `icon-defaults.json`.

## Decision 6: one pull request

About five states times three styles of drawing, one setting and their tests. If the implementation passes some 1,000 changed lines without tests, it is split: Car with the states on both modes first, then Tires, Text and the setting. Each part is useful alone.

## Sim boundary

**Neutral in kind, still in `iracing-actions`:** the state, the count, the names and the drawing. They import no sim package, but the action hasn't moved to the neutral contract (#2145), and nothing else uses them yet. **iRacing-only:** reading `PitSvFlags` and the car's tire-change granularity, both in the functions that do it today. No new logic reads telemetry.

## Out of scope

- What a press does, in either mode. #279 asked for Change All Tires to toggle; Toggle Tires with four tires ticked does that.
- Clear Tires and Change Compound.
- Dials, whose Tire Service press draws no screen.
- The user's own pictures (#2244).
- Moving pit service to the neutral contract (#2145).

## Testing

**Unit**

- `tire-key-state`: all 16 sets of ticked tires against all 16 readings, on each of the three granularities and unknown; `null` readings; an empty set.
- `tire-key-render`: every style with every state; the fallback of Text for a set with no name; every name inside the key's width; each row of decision 4's table.
- The setting: unset, unknown and each value; other settings survive an unknown one.
- The action: Change All Tires redraws when a flag changes and doesn't when nothing it shows has; a lost connection gives N/A.

**By hand, Niklas, in a test session**

- A row of keys in each style: tick and untick tires in iRacing's own black box, and see each key follow.
- A car that changes one side at a time, and one that changes only all four.
- iRacing closed: N/A on every key.
