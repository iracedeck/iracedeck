# Driver names in the gap, sector and fastest lap calls

> **Issue:** [#2230](https://github.com/iracedeck/iracedeck/issues/2230), with [#2240](https://github.com/iracedeck/iracedeck/issues/2240) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Measured at `3f9220d44`, with #2248 merged. It changes two earlier decisions: the car number at the end of every gap line (`2026-09-19-issue-1172-gap-calls-name-the-car.md`) gets a wording with the name first beside it, and the threshold call loses its gap readout.

## Decisions

### 1. Name, else number, else today's plain line

| Call other drivers by | Name recorded | Not recorded | Not recorded, number not readable |
| --- | --- | --- | --- |
| First name | the name | the car number | as today: a gap call says "the car ahead" or "the car behind", a sector or fastest lap call is not said |
| Car number | the car number | the car number | the same |

The briefing falls back from the name to "car ahead" instead (#2248). These calls say the number today, so losing it for a driver without a recorded name would be a step back.

A name matches as in the briefing: the driver's own spelling, a name that sounds the same, then a close one.

### 2. The wording: for Niklas's approval before any clip is made

Names are recorded to open a sentence ("Brad,"), so the name always comes first. A number line that ends on the number therefore can't take the name in its place, and gets a second wording. **New** marks the six new recordings; everything else exists.

| Call | With the name, Shawn | With the name, Shawn (Short callouts) |
| --- | --- | --- |
| Gaining on the car ahead | "Brad is ahead, and we're catching. Gap is two point four seconds." | "Brad ahead, two point four seconds. Closing." |
| The car ahead pulls away | "Brad is pulling away. Gap is …" | "Brad is pulling away. Two point four seconds." |
| The car behind gains | "Brad is catching us. Gap is …" | "Brad is catching us. Two point four seconds." |
| We drop the car behind | "Brad is behind, and we're pulling away. Gap is …" | "Brad behind, two point four seconds. Dropping back." |
| Caught the car ahead | "Brad **is right in front of us.**" New | "Brad **is right ahead.**" New |
| The car behind has caught us | "Brad **is right behind us.**" New | "Brad **right behind us.**" New |
| Sector, car ahead | "Brad ahead is slower than us in sector two." | "Brad ahead, slower in sector two." |
| Sector, car behind | "Brad behind is quicker than us in sector two." | "Brad behind, quicker in sector two." |
| Another car sets the fastest lap | "Brad in P seven just set the fastest lap of the race. One twenty-three …" | "Brad **has the fastest lap.** One twenty-three …" New |
| Another car takes yours | "Brad just took the fastest lap from you. One twenty-three …" | "Brad **took your fastest lap.** One twenty-three …" New |

The trend lines are the briefing's own recordings.

Two of the short voice's lines hold the gap in their middle. When the gap can't be read, because the neighbour has changed or is a lap away, they would come out as "Brad ahead, Closing." In that case the script takes the line with the number instead.

With a number or neither, every line stays word for word as it is, except for decision 3.

The sector tails and the default voice's fastest lap tails were recorded to follow a car number. They are reused, and Niklas hears each after a name on the listening page. A tail that doesn't fit is recorded again as a second clip for names, never replaced, because the number still needs the first.

### 3. The threshold calls lose the gap (#2240)

- Both threshold calls are one sentence in both voices, whether they say a name, a number or neither: "We've caught up to car eighty-five." No setting.
- The gap still counts as told. The briefing asks `lastSaid(carIdx, "gap")`, and #2251 will too, so without this the number would come back seconds later. Today a gap is recorded only when the script speaks it. The threshold contract now records the live gap whenever it can be read and is still to that car, spoken or not: the sentence itself says that the gap is about the threshold. The comments on `CarFacts.gap` ("as spoken") and `recordGap` change with it. The briefing asks only when the gap was told, never its value. The trend contract keeps today's rule, since its line says nothing about the size of the gap.
- A voice pack that still scripts the readout there keeps speaking it.

### 4. A pair of names per family, not one "who"

Each family gets a var and a condition: `gap.driverName` and `gap.hasDriverName`, and the same for `sectorComparison` and `fastestLap`. The condition holds when the setting is First name and the voice records the name. Both are answered by one function, so the branch and the clip can't disagree.

The briefing has a single `briefing.who`, because there a name and a number share one wording. Here they don't, so the script has to know which it is. A gap script asks for the name first, then takes today's `hasCarNumber` branch, then the plain line. A sector or fastest lap script asks for the name first, then says the number as today.

The words after the name depend on the side and the direction, which a gap script can't ask today: only the vars know them. Two more names give it that:

- **`gap.change`**, a case with the declared keys `ahead-closing`, `ahead-opening`, `behind-closing` and `behind-opening`, like `fastestLap.holder`. A threshold crossing is always one of the two closing ones.
- **`gap.hasGap`**, a condition: the readout vars would resolve.

The scripts then name the words after the name themselves. One var for them would not do, because the two voices record different sets. The two new threshold tails go in the `briefing` clip group, beside the others that follow a name. The `gap` group is spoken through vars only, and the coverage check relies on that.

No existing name changes its meaning. A pack made for 3.13 keeps saying numbers and is complete as it is. Our own two packs use the new names, so their minimum plugin version becomes 3.14.0. Until a user's voice has updated, it says numbers even with First name chosen; the website says so.

### 5. The name is read when the line is spoken, by the car of the event

- A new reader, `getDriverFirstName(carIdx)`, stands beside `getCarNumber(carIdx)` and works the same way: the caller hands it the car the call is about, never "the car ahead" of the moment. So a call that waited while the order changed still names the right driver.
- No event payload changes. The issue expected new payload fields; the reader avoids three of them. In a team race it also gives whoever is in the car now. That is right for the gap and sector calls. A fastest lap call waits at most 30 seconds, so a driver change between the lap and the line isn't a case worth more code.
- The briefing keeps the first name its event carries.

### 6. One place that turns a driver into clips

The matching now inside `briefing.ts` moves to a module of its own in the same folder: first name to clips, and the setting that chooses. The briefing and the three families use it, and #2231 and #2239 will. The setting's type moves with it.

The number is not shared. The briefing takes a number only when the voice has its clip, while `gap.hasCarNumber` asks the session alone, as its description tells pack authors. One rule for both would change what it means for the packs that use it.

### 7. The setting's text

> Used in the briefing and in the gap, sector and fastest lap calls. Without a recorded name, the briefing says the car ahead or behind, and the other calls say the car number.

The website says the same, and that the penalty flag calls still say the number (#2231).

### 8. What stays

When a call fires, how often, its priority and its cooldown. The fastest lap lines for you, the leader and the cars right ahead and behind, which say who it is without a number today.

## Accepted

- **The gap call and the briefing can sound alike.** "Brad is catching us." may come from either. Within 30 seconds the second one leaves the gap out, as today, and the briefing speaks at all then only if it has ratings to give.
- **Two drivers with the same first name.** The side or the position tells them apart, except in the short voice's fastest lap lines. Adding the number there would make the short voice longer for a rare case.

## Approaches weighed and rejected

- **The name in the number's place**, "We're gaining on Brad.": it would need every one of the 701 names recorded a second time, for the end of a sentence.
- **"Good pace. Brad is …"** to keep today's second variants: a name may follow a short opener, but the opener adds nothing, and there would be two more joins to get right.
- **"Brad" instead of "the car in front of you"** in the fastest lap call: that line tells you more than a name does.
- **New recordings for the trend lines**, so that they differ from the briefing: up to eight more clips that say what we already have.
- **The first name in the event payloads**: three contracts would grow for something a reader gives.
- **Keeping the gap in the threshold call behind a setting**: the gap is always about the threshold (#2240).

## Voice packs

Six new clips: two in the default voice, four in Short callouts. Both packs get a new version, whichever 3.14 change ships them first. #2251, #2231 and #2239 add clips and script changes to the same packs, so they are built one after another, this one first.

## Sim boundary

- **Sim-neutral, `@iracedeck/audio-scenarios`:** all of the wording, matching and choosing. `@iracedeck/settings` and `@iracedeck/pi-components`: nothing new but the help text.
- **iRacing's side, `@iracedeck/sim-events-iracing`:** `getDriverFirstName(carIdx)`, one string or `null`, which reads the session through the same function the briefing's event uses. That function doesn't know the pace car, so the reader leaves it out itself, as `getCarNumber` does. `@iracedeck/race-engineer-wiring` passes it on. It decides nothing, and another sim supplies the same fact.

## Out of scope

- The penalty flag calls (#2231), "Sam ahead." (#2239) and the pace lines (#2251). Each builds on decisions 4 to 6.
- The caution and rolling start line-up calls, which keep the number.
- The closing car, faster class and pitting calls, which say neither.
- Recording more names.

## Testing

**Unit tests**, for each of the three families and both voices:

- a recorded name, a close match, a name that is not recorded, no name at all, and no readable number
- **Car number** chosen, and the setting changed between two calls
- a call that waited while the order changed names the event's driver
- the pace car never gets a name

**Threshold (#2240):** neither side says the gap, in both voices, with a name, a number and neither; the briefing 29 seconds later leaves out the gap to that car and 31 seconds later tells it; a trend line whose gap can't be read still records nothing, and in the short voice it says the number line.

**Other suites:** the script coverage of both voices; a pack scripted for 3.13 compiles and speaks as before; the briefing's own tests pass unchanged after the matching has moved.

**Scenario harness:** the gap, sector and fastest lap shortcuts with a recorded and an unrecorded name, heard in both voices. The `race` preset's neighbours, Cassie and Elena, have no recorded name, so one of them gets one.

**By hand, Niklas:** the six clip texts above, then a listening page with every line after a short and a long name, then one race with First name.
