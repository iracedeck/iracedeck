> **Issue:** [#2026](https://github.com/iracedeck/iracedeck/issues/2026) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Tire wear report: say equal tires together

The report after a pit stop (#1108) reads four figures however many of them are the same. This makes tires with the same figure share one, and makes the opening say that the figure is tread left. It changes decision 1 of the #1108 spec ("one fixed shape") and its opening line; the rest of that spec stands.

## Sim boundary

Neutral, all of it: the pattern is worked out in `audio-scenarios` from the tread percentages the event already carries, and the words are the voices' own. Reading the tread from the car stays where it is, in `sim-events-iracing`, and does not change. (Section added 2026-12-31. The decisions were checked against master the same day and stand as they are.)

## Decisions

### 1. Equal means the same spoken whole percent

Two tires match when `resolveCornerTread` gives the same number for both: the lowest of the tire's three zones, rounded. What is compared is exactly what would be spoken, so a shared figure is never wrong for a tire it covers.

A tolerance ("within a point") was rejected. It would speak a figure one of the tires does not have, and it is not transitive: 94, 95 and 96 match in pairs but not as three. The cost of the exact rule is that 98.4 and 98.6 are read as 98 and 99. That is what the driver hears today.

### 2. Fifteen patterns, one case

Four figures can match in fifteen ways. A new case, `tireWear.pattern`, names them, and the voice's script says what each sounds like. The opening is "Remaining tread at the pit stop:" and `…` is a figure.

| Key | Default voice, after the opening |
| --- | --- |
| `all` | All around: … |
| `fronts-and-rears` | Fronts: … Rears: … |
| `lefts-and-rights` | Left side: … Right side: … |
| `diagonals` | Left front and right rear: … Right front and left rear: … |
| `all-but-lf` | Left front: … The other three: … |
| `all-but-rf` | Right front: … The other three: … |
| `all-but-lr` | Left rear: … The other three: … |
| `all-but-rr` | Right rear: … The other three: … |
| `fronts` | Fronts: … Left rear: … Right rear: … |
| `rears` | Left front: … Right front: … Rears: … |
| `lefts` | Left side: … Right front: … Right rear: … |
| `rights` | Left front: … Right side: … Left rear: … |
| `lf-rr` | Left front and right rear: … Right front: … Left rear: … |
| `rf-lr` | Left front: … Right front and left rear: … Right rear: … |
| `none` | Left front: … Right front: … Left rear: … Right rear: … |

A group is read where its first tire comes in today's order, front to rear and left before right. The exception is three equal, where the different tire goes first: it is the news, and "the other three" needs it to have been named.

The figures come from the four existing `tireWear.<corner>Tread` vars, each group reading the var of its first tire. No new var is needed.

The case is computed in `tire-wear.ts` from the fire's own event, like the rest of the `tireWear.*` names, and gives `null` when the fire carries no report. The event does not change: which figures sound the same is a matter of speech, not of telemetry.

### 3. `default` reads the four tires

Both bundled scripts map fourteen keys and put the four single tires under `default`, which covers `none` and `null`. A `null` then reaches the tread vars, which abort the whole callout as they do now. Without a `default`, a fire with no report would play the opening on its own.

### 4. The opening says what the figure is

The figures are tread left, but "Tire wear at the pit stop: … ninety-five percent" can be heard as 95 % worn, and a single figure for all four tires makes that easier to mishear. The clip `tire-wear/intro` keeps its name and is recorded again:

- Default: "Remaining tread at the pit stop:"
- Shawn: "Tread remaining."

"Tread left" was rejected because "Tread left. Left front:" sounds like a direction. Speaking the worn share instead ("five percent worn") was rejected because iRacing's own screen shows tread remaining, and the two should agree.

### 5. The closing sentence stays

"Wear is heaviest on the left front, inside shoulder." follows every pattern, `all` included, and `tireWear.hasWear` still leaves it out when every tire reads one hundred. After "All around: ninety-five percent." it names a tire that is lower only by a fraction, which is true of the readings, and the shoulder it names is the useful part for camber and pressures. Dropping it for `all` was rejected for that reason.

### 6. Clips

Nine per voice. The number clips, the four single-tire headings and the twelve closing sentences are reused.

| Clip in `tire-wear/` | Default | Shawn |
| --- | --- | --- |
| `intro` (new text) | Remaining tread at the pit stop: | Tread remaining. |
| `all` | All around: | All around: |
| `fronts` | Fronts: | Fronts: |
| `rears` | Rears: | Rears: |
| `lefts` | Left side: | Left side: |
| `rights` | Right side: | Right side: |
| `lf-rr` | Left front and right rear: | Left front and right rear: |
| `rf-lr` | Right front and left rear: | Right front and left rear: |
| `other-three` | The other three: | The other three: |

Whole sentences with the figure in them were rejected: 101 figures times every heading. The heading and figure split is how the report already sounds.

### 7. Voice packs

- **Other packs keep working.** No existing name changes, and a script that does not use the new case reads four tires as before.
- **Our two packs need the new plugin.** An older plugin does not know `tireWear.pattern` and would skip the whole report, so both catalog entries get a new version and `minPluginVersion` set to the release that ships this, 3.14.0.

### 8. No setting

`calloutEnabledTireWearReport` still switches the report. A choice between the combined and the four-figure form was rejected: the combined form carries the same information in less time.

## Out of scope

- When the report plays, what it waits behind, and which stops it follows
- The `tireWear.reported` event and how the telemetry is read
- Comparing tires within a tolerance
- The tire temperature display (#254) and the wording of the pit service readback

## Testing

**By suite**

- The pattern for all fifteen keys, from treads that round to the same or to different figures, plus `null` for a fire with no report.
- Both bundled scripts, every key: the clips that play, in order, and that a fire with no report plays nothing.
- The existing completeness tests hold the new clips and the case keys to the vocabulary.

**By hand**

- Niklas approves the eighteen clips on a review page.
- Scenario harness, Tire Wear: one button for each kind of pattern (all, two pairs, three equal, one pair, none). The stop replayed from a capture reads 98, 99, 99, 99, so it now says "Left front: ninety-eight percent. The other three: ninety-nine percent." and its description changes to match.
- In the sim: one stop that was driven into, listening for the report after the exit readback.
