# Every Session Info item speaks on a press

> **Issue:** [#2210](https://github.com/iracedeck/iracedeck/issues/2210) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## The problem

#466 put **Speak value on press** on every Session Info item and gave speech to four. The switch is on by default, so the other items look as if they speak and answer a press with nothing, not even a log line. In a race on 2026-12-29 that read as a bug.

## What ships

A press on any item has the Race Engineer say what the key shows. The full voice is **Shawn**, the short one **Shawn (Short callouts)**.

| Item | Shawn | Short |
| --- | --- | --- |
| Position | "P five." | same |
| … Show Total on | "P five of twenty four." | same |
| … in a multi-class field | "P five of twelve, in class." / "P nine, overall." | "P five of twelve, class." |
| Time / Laps Remaining, clock | "Twenty three minutes left." / "Two hours, ten minutes left." / "Four and a half minutes left." | same |
| … under a minute, at zero | "Less than a minute left." / "Time's up." | "Under a minute." / "Time's up." |
| … laps | "Twelve laps left." / "This is the last lap." | "Twelve laps left." / "Last lap." |
| … no limit | "There's no limit on this session." | "No limit." |
| … limit not known yet | "No reading on that yet." | "No reading yet." |
| Laps | "Lap twelve of thirty." / "Lap twelve." with no lap limit | same |
| Incidents | "Four incident points." / "No incident points." | "Four points." / "No points." |
| Flags | "The yellow is out." … / "No flags out." | "Yellow." … / "No flags." |
| Gaps | "Gap ahead, two point four seconds, closing. Gap behind, one point one seconds, opening." | "Ahead, two point four seconds, closing. Behind, …" |
| … a lap or more | "Gap ahead, two laps." | "Ahead, two laps." |
| … nothing to tell | "No gap ahead." / "No gap behind." | same |
| Fuel, Current level | "Fuel in the tank, forty one point two liters." / "Fuel in the tank, forty percent." | "Fuel, …" |
| Laps to Empty | "Fuel for twelve point four laps." | "Twelve point four laps." |
| iRating Gain/Loss | "As it stands, iRating up thirty one." / "… down fifteen." / "… no change." | "iRating up thirty one." |
| Track Wetness | "The track is lightly wet." | "Lightly wet." |
| Wind, relative to car | "Headwind, twelve kilometers per hour." / "Wind from the front left, …" | same / "Front left, …" |
| Wind, compass | "Wind from the north east, twelve kilometers per hour." | "North east, …" |
| … calm | "No wind to speak of." | "No wind." |
| Tire Temperatures, all | "Tires at the last stop. Left front, eighty five degrees. Right front, …" | "Tires. Left front, …" |
| … one tire | "Tires at the last stop. Left front. Outside, eighty degrees. Middle, … Inside, …" | "Left front. Outside, …" |
| … before a stop | "No tire temperatures until the first stop." | "No tire temps yet." |
| Any other item with no value | "No reading on that yet." | "No reading yet." |

The four existing readouts keep their words and their contract ids. Their "No clean lap on the books yet." also answers Laps to Empty while there is no average; with no tank level it is "No reading on that yet." Track and Air Temperature with no reading, silent until now, say the last line of the table.

The flags are named, never explained: red, black, repair ("The meatball is out."), yellow, blue, white, checkered and green. What a flag asks of the driver is the flag callouts' line.

## Decisions

### 1. The voice says what the key shows, at the precision an ear can use

The key's own settings choose the content: class or overall, total or not, which gap rows, amount or percent, the wind's direction mode and unit, which tire, the averaging window and the way zones are summarized. One resolver per item turns `SimState` and the settings into the request; the key formats that request and a press publishes it, as the four speaking items already do through `resolveReadoutFigure`. So no choice is made twice, and only the rounding differs:

- **Time is rounded down**: to a whole minute from ten minutes up, to half a minute below. The driver never hears more time than is left. Seconds are not spoken; they are gone before the sentence ends.
- **Laps to Empty is rounded down** to a tenth, for the same reason. The key shows hundredths.
- **Wind speed** is a whole number in every unit, and a speed that rounds to zero is calm. That is decided in `audio-scenarios`: the key's own calm check works at its one decimal in m/s. A direction is one of eight sectors relative to the car, or the 16 compass points the key uses.
- Fuel, gaps and temperatures round as the readouts and gap calls already do.

"In class" and "overall" are said only when more than one class is entered, where the bare number is ambiguous.

iRating says "as it stands", because the figure is an estimate that moves with every place.

"No gap ahead" covers both no car there and no gap to tell yet: the key shows the same dash for both, and before the green flag "no car ahead" would be false.

### 2. The request becomes a union on `kind`

`telemetryReadout.requested` replaces its one flat shape with this:

```typescript
type ReadoutGap = { seconds: number | null; laps: number; trend: "closing" | "opening" | "steady" | null };
type ReadoutWindUnit = "kmh" | "mph" | "ms";

type TelemetryReadoutRequest =
  // #466, unchanged except that a temperature may now be null
  | { kind: "fuel-last-lap" | "fuel-average"; value: number | null; unit: "liters" | "gallons"; laps: number | null }
  | { kind: "track-temp" | "air-temp"; value: number | null; unit: "celsius" | "fahrenheit"; laps: null }
  | { kind: "position"; position: number | null; of: number | null; scope: "class" | "overall" | null }
  | { kind: "time-left"; seconds: number | null }
  | { kind: "laps-left"; laps: number | null }
  | { kind: "no-session-limit" }
  | { kind: "lap"; lap: number | null; of: number | null }
  | { kind: "incidents"; count: number | null }
  | { kind: "flag"; flag: "red" | "black" | "repair" | "yellow" | "blue" | "white" | "checkered" | "green" | null }
  | { kind: "gaps"; ahead: ReadoutGap | "none" | "off"; behind: ReadoutGap | "none" | "off" }
  | { kind: "fuel-level"; value: number | null; unit: "liters" | "gallons" | "percent" }
  | { kind: "laps-to-empty"; laps: number }
  | { kind: "laps-to-empty"; laps: null; missing: "average" | "level" }
  | { kind: "rating-change"; change: number | null }
  | { kind: "track-wetness"; level: ReadoutWetness | null } // the seven levels of sim-contract's TrackWetnessLevel
  | { kind: "wind-relative"; speed: number | null; unit: ReadoutWindUnit; from: ReadoutWindSector | null }
  | { kind: "wind-compass"; speed: number | null; unit: ReadoutWindUnit; from: ReadoutCompassPoint | null }
  | {
      kind: "tire-temps";
      unit: "celsius" | "fahrenheit";
      /** One tire's zones when `tire` is set, otherwise one figure per tire. `null` before the first stop. */
      figures: { tire: null; byTire: Record<TireCorner, number> } | { tire: TireCorner; byZone: Record<TireZone, number> } | null;
    };
```

- A `null` figure means "no reading" and is published so that it can be said. With no sim nothing is published, as today.
- A gap row the key has switched off is `"off"`; `"none"` is a row that shows a dash.
- Time / Laps Remaining is three kinds, because what ends the session decides what is said. With the limit unknown it publishes `time-left` with `null`.
- Position reads the state's `standing*` fields, which the key shows, not `position*`.
- Values are in the driver's units. The types name racing things, never a sim's: `rating-change`, not iRating.
- The catalog imports nothing, so the shared words are written out there as string unions, reusing its own `TireCorner` and `TireZone`. A two-way type test in `iracing-actions`, which depends on all sides, pins each to its source (`RaceFlag`, `CompassPoint`, `WindSpeedUnit`, `TrackWetnessLevel`, `GapToCar`). The bus's `TrackWetness` enum is not used: its numbers are iRacing's.

Rejected: one event per item. The queueing, the supersede group and the gate are the same for all, and a newer press must replace a waiting one whatever its item.

### 3. The request is built from the neutral state

The resolvers read `SimState`, which #2142 moves Session Info onto, so **#2142 merges first**. The state has everything but one distinction: `session.endsOn` is `null` both for a session with no limit and while the limit isn't known. On a key `UNLIM` passes; said aloud it would be a claim. So `endsOn` becomes `"laps" | "time" | "none" | null`, filled in `sim-events-iracing`, and the key shows `--:--` for `null`. It goes in before #714 makes the field names public in templates.

The rules a second reader would repeat go in neutral packages, not in the action: the wind sector beside `relativeWindAngle` in `app-constants` (that angle is where the wind goes, so the sector it comes from is turned by 180°), and the tank over the average beside `averageFuelUse` in `track-data`. Rounding for speech stays in `audio-scenarios`, as #466 has it.

### 4. One contract per kind, scheduled as today

Each new kind gets a `pit-crew.readout-<kind>` contract in `telemetry-readout.ts`, and `pit-crew.readout-no-reading` speaks the last line of the table. Weight, queueing, the `readout` supersede group, playing while paused and the Race Engineer master gate come from the existing `readoutContract`, unchanged. The contracts are built from a record over the kinds, so a kind without one doesn't compile. There is no new setting. The file splits by subject (race, session, fuel, weather, tires) behind the same exports, since it would otherwise triple.

Third-party voice packs without the new entries stay silent on the new items, as with any new callout.

### 5. Whole takes where the range is small, one join above a hundred

A figure is one take with its words up to 99 ("twelve laps left.", "iRating up thirty one."). From 100, a prefix take leads into a number take: "two hundred and" + "twelve laps left.". Exact hundreds are takes of their own. That covers 999 laps with about 120 clips rather than 1,000.

| New clips, per voice | About |
| --- | --- |
| Lap, laps left, totals ("of thirty.") and the number tails they share | 450 |
| iRating up and down, to 399 | 215 |
| Wind: speeds to 60 km/h, 40 mph and 20 m/s, 8 sectors, 16 compass points | 145 |
| Higher degrees for tires, 177 to 300, and the tire words | 130 |
| Time left | 120 |
| Incident points, 0 to 99 and "over ninety nine" | 100 |
| Whole liters 121 to 200, tenths of a lap, the fuel intros | 90 |
| Gaps, flags, wetness and the no-reading lines | 50 |

About 1,300 per voice, 2,600 in all, on top of some 5,300 per voice today. Reused as they are: `position-number`, `numbers-fuel`, `numbers-fuel-decimal`, `numbers-percent`, `numbers-degrees`, `lap-time-minute`, `lap-time-second`, `lap-time-decimal` and the corner names of `tire-wear`.

A figure with no clip makes the readout silent (#836) and is logged. The ranges are chosen so that a real race stays inside them.

The texts are approved with this spec. A sample of whole sentences, a few per item in both voices, is approved on a review page before the rest is generated. Both packs get a version bump.

### 6. A press is never silent in the log

At debug, every press that ends without speech says why: the setting is off, no sim, nothing to read (both gap rows off), the Race Engineer is off, no clip for the figure, or the voice has no line for it. The first three come from the action. The last two are what the engine already logs. For the Race Engineer being off, a readout's gate checks the kind first and the master switch second, an option in `where-gate.ts`; the other way round, one press would log a line for every readout contract. The shared engine isn't changed. The next report of a silent key is then answered by its log.

## Sim boundary

- **Neutral:** the request type (`event-bus`), the state it is read from (`sim-contract`, with `endsOn` gaining `"none"`), the wind sector (`app-constants`), the fuel division (`track-data`), and the contracts and rounding (`audio-scenarios`).
- **In `iracing-actions`:** which item asks for which kind, from the key's settings. Session Info itself lives there until actions move out (#714).
- **iRacing-only:** telling "no limit" from "not known yet" (`sim-events-iracing`), and the word "iRating", in the voice's clips and nowhere in the types.

## Artifacts beyond the code

- The help text under **Speak value on press** loses its list of items.
- Scenario harness: a shortcut per kind, with the edges (last lap, under a minute, 212 of 267 laps, a missing reading).
- Website: the Session Info page (each item's setting text and the Speak value on press section) and the Pit Crew page; a changelog fragment.
- The `CLAUDE.md` files of `event-bus`, `sim-contract` and `audio-scenarios`, the `iracedeck-actions` skill, and an entry in the `callout` skill's examples.

## Out of scope

- The Lap Time item (#1267). It adds its own kinds to the union; its spec is amended to match.
- Readouts on a timer or a sim event, and a separate switch or volume.
- Driver names in the gap readout; the gap calls name the car, and a readout answers with the figure.
- Session Info on a dial.

## Testing

**Suite.** The request per item and setting, including every missing reading and both unit systems. Rounding edges: 59 and 60 seconds, 9:59 and 10:00, 12.49 laps of fuel, 99, 100, 101 and 200 laps. The sequence of each kind in both voices. A clip exists for every figure in each stated range. One log line per refusal reason. The existing coverage and pack-record tests pick up the new contracts and groups.

**By hand, before the PR.** In a race: Position, Time / Laps Remaining, Laps, Incidents, Flags, Gaps, Fuel, Laps to Empty and iRating each speak what the key shows. Tire Temperatures before and after a stop. Wind in both direction modes. A press during another call waits for it, and with the Race Engineer off nothing is said.
