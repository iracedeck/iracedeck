> **Issue:** [#1117](https://github.com/niklam/iracedeck/issues/1117) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Race Engineer: periodic briefing on the cars ahead and behind

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **This issue takes over #944** (Niklas, 2026-12-28). A pass is one way to get a new car ahead, so there is one briefing with one trigger for a new neighbor, and decision 5's yield between two features is gone. From #944 it takes two rules. After a pass the gap is said only when it is above the gap alert threshold. A car that is in the pits, off track or crawling is not introduced.
2. **Ratings are said once per car, not every few laps.** This changes what was settled on 2026-09-04 (Niklas, 2026-12-28). The first briefing about a car gives its license, safety rating and iRating. Later ones about the same car give only the gap and its trend, and are spoken even though that is all they hold. A new driver in the car counts as new.
3. **What was said is asked of the shared record (#2110).** If the closing car call has just given that car's ratings, the briefing leaves them out, and the other way round the record shows this one's. The closing car call keeps its own rule, except as decision 10 says.
4. **The neighbors are those of the player's class,** the cars being raced for position. A car of another class is #2064's.
5. **The gap and trend come from `race-model`** (#2108, Work Item 1), and so does "a new neighbor has settled". The cadence stays in the catalog.
6. **The rating clips exist now.** #1199 shipped them as whole phrases, with groups for the safety rating and the iRating. #2110 makes them a readout any family can use. New clips are only the opening that names the side and the way into the gap; their texts are shown to Niklas first.
7. **The rating is read by the reader #1199 shipped.** Decision 3's own parsing is dropped.
8. **Settings** go in the `settings` package and the callout registry, not in `deck-core`. "Car ahead" also covers the introduction after a pass.
9. **Both lines ask again before they come back after a cut** (`readmit`), since the car may no longer be the neighbor.
10. **The closing car call does not repeat the ratings the briefing has given** (Niklas, 2026-12-29). At 4 s (#2164) that call would often follow the briefing within half a minute with the same license, safety rating and iRating. While the car is still in the approach the briefing told them in, so not more than 30 s away since, the readout is not said. The warning about a driver below 1.95 still is, since the briefing never warns. So `classNeighbor.offered` carries the car's approach, and the shared record keeps it with the license.
11. **The line starts with who and which way, then the gap** (Niklas, 2026-12-29). This replaces the wording under *What ships*. A name and a car each have sentences of their own, since "car" belongs with a number or with nobody, never with a name. The name comes first, where its recording sounds right. The voice's script branches on whether the name is recorded and on the trend.

    | | With a name | Without | Terse, with a name | Terse, without |
    | --- | --- | --- | --- | --- |
    | Ahead, closing | Chris is ahead, and we're catching. The gap is… | We're catching the car ahead. The gap is… | Chris ahead, two point four seconds. Closing. | Two point four ahead. Closing. |
    | Ahead, opening | Chris is pulling away. The gap is… | The car ahead is pulling away. The gap is… | Chris is pulling away. Two point four seconds. | Two point four ahead. Pulling away. |
    | Ahead, steady or unknown | Chris is ahead of us. The gap is… | Car ahead, the gap is… | Chris ahead, two point four seconds. | Two point four ahead. |
    | Behind, closing | Chris is catching us. The gap is… | Car behind is catching us. The gap is… | Chris is catching us. One point four seconds. | One point four behind. Closing. |
    | Behind, opening | Chris is behind, and we're pulling away. The gap is… | We're pulling away from the car behind. The gap is… | Chris behind, one point four seconds. Dropping back. | One point four behind. Dropping back. |
    | Behind, steady or unknown | Chris is behind us. The gap is… | Car behind, the gap is… | Chris behind, one point four seconds. | One point four behind. |

    The ratings follow the first time. Where the gap is left out, so is the trend: "Chris is ahead of us." or "Car ahead,".
12. **Names can be switched off** (Niklas, 2026-12-29). `raceEngineerBriefingUseNames`, on by default, is a checkbox under Briefing. Off, every driver is the car ahead or the car behind. It covers the briefing alone, the only callout that says another driver's name.

## Sim boundary

**Sim-neutral, in `race-model`:** who the neighbors are is given to it as the live race order; it decides when a new one has settled, and holds the gap and its trend. **In `audio-scenarios`:** the cadence, what was said and the wording. **iRacing-only, in `sim-events-iracing`:** the race order itself and reading license and iRating, which reach the rest as the neutral `DriverRating`.

## The problem

deanvrs asked on Discord for the engineer to talk about the cars around you, periodically: who the car in front is, the gap, their rating, whether they are a safe driver; and for the car behind whether they are catching or dropping back. Half of that shipped in 2.4.0 as the gap engine (#933): the engineer already says when a gap is closing, opening, or crossed. What he never says is *who* — and the first triage reply to the post claimed the request was mostly done, which the maintainer corrected: nothing about iRating or safety rating is spoken anywhere, and that is the part the driver acts on. A 1.5K B-licence car ahead and a 4K A-licence car ahead call for different racing, and today the driver has to read that off a black box while driving.

#944 covers one moment of this — the rating of the new car ahead, once, after a pass. This spec is the standing briefing: both neighbours, on a cadence, and whenever the neighbours change.

## What ships

In race sessions, for the car ahead and the car behind in the player's class standings, the engineer speaks one line each:

> "Car ahead: gap two point four seconds, closing. Rated one point five K, B licence, safety rating three point two."
> "Car behind: gap one point one seconds, pulling away from us. Rated two point eight K, A licence, safety rating four point nine."

Spoken every N laps (`raceEngineerBriefingLaps`, default 3) and once more when a neighbour changes. Two opt-ins, `calloutEnabledBriefingAhead` and `calloutEnabledBriefingBehind`, default on, under the Race Engineer master. A driver name is included only when a clip for it exists.

## Decisions

### 1. Both neighbours, one line each, ahead first

The post asks about both cars, and the two lines are independent: a driver with nobody behind for a lap still wants the car ahead. Each line stands alone — `Car ahead: …` / `Car behind: …` — so one can be omitted (no neighbour, opt-in off, missing clip) without the other reading oddly. Ahead first, because that is the car the driver is looking at.

### 2. Cadence plus change, never on every gap movement

The existing gap callouts are event-driven and relevance-gated; this one is the opposite — a briefing, so it is on a clock. Every N laps on `lap.completed` (the `race-status.ts` modulo shape, its own counter), default 3: often enough that a two-stint race hears it several times, rare enough that it never competes with the gap engine's own calls. A neighbour change (a pass either way, a pit stop, a retirement) re-fires it once for the side that changed, after a settle delay borrowed from #944 so a pass-and-repass does not produce two briefings. The two triggers share one cooldown so a change right after a cadence tick does not double up.

### 3. Rating and licence read from `DriverInfo`, the way #944 reads them

`DriverInfo.Drivers[].IRating` and `LicString` (e.g. `"B 3.21"`) are the sources; the translator already carries the neighbours from `getLiveRacePositions()` per `race-positions.md`, so the new payload is the same neighbour resolution plus those two fields. iRating rounds to one decimal in thousands ("one point five K"); a licence string yields the class letter and the safety rating to one decimal. The licence goes through the parser #1199 specifies (`resolveDriverRatings` in `@iracedeck/iracing-sdk`, which cross-checks `LicSubLevel`), so the two features cannot read one driver differently. That spec also cuts the rating to one decimal instead of rounding it, so a 2.49 is never spoken as "two point five". Rookie is spoken as "rookie licence". Pro/WC is spoken as "pro licence" once a capture shows what `LicString` prints for it; until then the shared parser drops the licence clause for any letter other than R, D, C, B and A. A missing or zero iRating (AI cars, a driver who has none) drops the rating clause; a missing licence drops that clause; both missing → the line is gap-only, which the gap engine already covers, so the line is skipped entirely.

### 4. Names only where a clip exists

Voices are recorded clips, so the engineer cannot say an arbitrary surname. The line takes an optional name clause using the `names` group (first names, the same clips the greetings use): when the neighbour's first name matches an entry, the line opens "Car ahead, Marco: …"; otherwise the clause is omitted and nothing is lost. #941's opt-in name collection is what grows that list; this spec does not wait for it.

### 5. Sequencing with #944 and the gap engine

Same family as the gap callouts (`gap`), `queueable: true` at `WEIGHT.NORMAL`, so it waits behind an in-flight gap or pass callout instead of talking over it. When #944 lands, its after-a-pass line and this spec's neighbour-change line say overlapping things about the same car; the neighbour-change trigger therefore yields to #944 when both fire within the settle window, and only the cadence line carries the behind side then. Implement the yield as a shared "last briefed at" timestamp per side, not as a dependency on #944's code.

### 6. Clips

- Reuse: the gap readout numbers and "closing" / "pulling away" wording from #933. For the safety rating, the groups shared with #1199: `lap-time-second` for the whole part and `safety-rating-decimal` for the tenth. The first plan, the cardinal clips in `session-start-temp-numbers`, no longer works, because #1187 deletes that group.
- Shared with #1199, created by whichever lands first: the `driver-rating` group ("Car ahead:", "Car behind:", "Rookie licence", "D licence" … "A licence", "safety rating") and `safety-rating-decimal`. New for this spec, in a `neighbour-briefing` group: "Rated", "K", and "pro licence" once its `LicString` is known. #944 plans the same rating clips and reuses these.

### 7. Settings

`calloutEnabledBriefingAhead`, `calloutEnabledBriefingBehind` (booleans, default true, the `callout<Polarity><Family><Subject>` shape) and `raceEngineerBriefingLaps` (`z.coerce.number().min(1).max(20).default(3).catch(3)`), all on the Race Engineer card of the settings window. No per-field style options: the line has one shape.

## Alternatives rejected

- **Extending #944 to the car behind and to a cadence.** An event callout with a cadence bolted on; the two triggers are different shapes and would share nothing but the clips. Kept separate, with the yield in decision 5.
- **"Safe / unsafe driver" as the requester phrased it.** A verdict word needs a threshold nobody agrees on; the safety rating number is the fact, and the driver already knows what 2.1 versus 4.9 means. The briefing stays verdict-free; #1199, the proximity readout, carries the two tiers the maintainer set (below 2.5 and below 2.0).
- **A Session Info key showing the same data.** Useful, and a different issue; this spec is the spoken half only.

## Testing

Translator tests for the payload (rating rounding, licence parsing incl. Rookie/Pro, missing fields). Scenario tests for the cadence counter, the neighbour-change re-fire with settle, the shared cooldown, the yield window, and each omitted clause. Harness shortcuts for both lines with representative ratings. Manual: a multiclass race on hardware across a pit stop and a pass.

## Affected artifacts

- `@iracedeck/event-bus` catalog (a briefing payload, or fields on the gap-neighbour snapshot), `@iracedeck/sim-events-iracing` (the `DriverInfo` read), `@iracedeck/audio-scenarios` (the scenario, family `gap`), `@iracedeck/audio-assets` (the new group, scoped dry-run first), `@iracedeck/deck-core` (three schema fields), the settings-window Race Engineer partial, the scenario harness (event name + two shortcuts).
- Website: the Race Engineer page gains a section; changelog entry.
- Rules: `race-engineer-callout-examples.md` gains the entry.

## Settled with the maintainer (2026-09-04)

- The cadence counts **laps**, not minutes: pit windows and stints are counted in laps here, and one unit keeps the setting simple.
- The briefing **stays quiet under caution**: the neighbours under yellow are not the ones you race on the restart, and the restart itself has its own callouts. The next cadence tick after the green speaks as normal.
