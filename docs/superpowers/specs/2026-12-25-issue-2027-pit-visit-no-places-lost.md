> **Issue:** [#2027](https://github.com/iracedeck/iracedeck/issues/2027) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Say when a pit stop cost no places

## Amended 2026-12-31, before the work starts

Where this section and the text below differ, this one holds.

1. **The order of work is settled.** #1990, #1728, #2079 and #2227 are on master, so this can start. It ships together with #1950, in the same pack version.
2. **The comparison moves to `race-model`.** Which cars got past during a visit is the same question in every sim, and this change rewrites that part anyway. A pure function there, `comparePitVisitPlaces`, takes the player's place now, the player's class then and now, whether the race is multi-class, and one plain record for each competitor from the entry: whether it was behind, its class then and now, its place now, whether the slot still holds the same entrant (yes, no or can't tell), and whether it could be followed through a replay. It returns `placesLost` and the two new counts, by the rules in decision 3. `placesLost` keeps its own class rule, where any number is a class, -1 included. Only the two new counts treat a negative class as unreadable. A pace car or a spectator is no competitor and is never handed over.
3. **`diff/pit-stop-position.ts` keeps the visit itself:** when it opens and closes, the replay handling, and reading the roster, the classes and the order. Its value of `placesLost` doesn't change.
4. **The words after the line** are #1950's take of "We're currently", made to follow a sentence. The new clip opens its call, so it is recorded with nothing before or after it named.
5. **A car that is surely still behind counts in neither number** (added 2027-01-01, from the code review). iRacing keeps a car that left the race at its last place, and that car can lose its class and its name. Decision 3 would call it uncounted, which silences the line at every later stop. If the car was followed through the visit and its place is still behind the player's, it can't have cost a place. A car that was not followed through a replay stays uncounted, because its place may be wrong.
6. **The live position is checked again when a cut line comes back** (added 2027-01-01, from the code review). If a place was lost in the meantime, the line is dropped, and the wait before the next position call that it had started is given back.

## Sim boundary

Neutral: the count and its rules (`race-model`), the event's two fields (`event-bus`), and when to speak (`audio-scenarios`). iRacing only: following the visit, and reading who is in which slot, class and place (`sim-events-iracing`). The visit itself stays there: it is existing code that this issue doesn't change, and a second sim's translator is the time to move it.

## The problem

About ten seconds after the player rejoins from a visit to pit road in a race, `pit-crew.position-pit-visit` says what the visit did to his place (#1756). A visit that changed nothing is silent, so good news sounds the same as a call that never came.

Niklas, 2026-12-25: "Let's also announce if we DON'T lose any positions during the pit stop." This reverses one decision of the #1756 spec (`2026-11-22-issue-1756-pit-stop-losses.md`): that a visit which changed nothing gets no line. The rest of that spec stands, so `Supersedes` stays _none_.

## Decisions

### 1. Level means the net count is zero

The line speaks when `placesLost` is 0: nobody passed, or as many cars were passed as got past. That is the same car-by-car count, in the player's class in a multi-class race, that the loss and gain lines read. So no visit gets more than one of the lines.

A drive-through and a stop-and-go count, as they do for the other lines.

### 2. The wording

| Voice | Line | Then |
| --- | --- | --- |
| `default` | "We didn't lose any positions during the pit." | "We're currently P5." |
| `shawn` | "No places lost in the pits." | the position, as after his other pit lines |

One clip per voice, `position-pit-visit/no-positions-lost-01`, with the conditioning its siblings in the group have. Niklas approves the clips on a review page.

### 3. A zero must be a known zero

The count leaves some cars out, and #1756 accepts that a loss or a gain can then be a place off. A flat "we didn't lose any" is a stronger claim: one car that got past unseen makes it false. `placesLost: 0` cannot tell a known zero from an unsure one, so the event gains two facts. The loss and gain lines stay as they are on purpose. Both cover rivals that were **behind** the player at pit entry, since only those can cost him a place:

```typescript
/** Cars behind the player before the visit that `placesLost` compared, in class in a multi-class race. */
carsBehindCounted: number;
/** Cars behind the player before the visit that may be ahead now but could not be compared. */
carsBehindUncounted: number;
```

Both are required fields, on every outcome. The event keeps carrying facts; whether to speak stays with the audio layer.

Each car behind at entry is judged in this order, and the first match decides:

1. **Neither number**, because it can't have cost a place: it is no competitor (the pace car, a spectator), it was in another class at entry in a multi-class race, it has no position any more, or its slot now belongs to somebody else.
2. **Uncounted**: it was left out across a replay stretch (`excludedCars`), the roster could not name it at entry or at the reading, or its class can't be read at entry or at the reading, or reads differently from the entry.
3. **Counted**: every other car, which is exactly a car `placesLost` compared.

Two things in the entry snapshot change for this:

- **It stores each car's class.** "Another class" is judged from the entry, never from the reading. A rival that leaves the world can read class -1 while the order still ranks it, and the reading alone would call that another class. A missing or negative class is unreadable. In a single-class race no car is in another class.
- **It keeps a car the roster can't name**, without an identity, where today it drops it. The roster read therefore tells three cases apart: named, no competitor, and unnamed.

`placesLost` keeps its own checks and its value: a car without an identity never joins it.

### 4. When the level line stays silent

It needs `carsBehindCounted` of at least 1 and `carsBehindUncounted` of 0. So it is silent when:

- **nobody was behind** in the player's class. There was no place to lose;
- **a car could not be compared**, mostly after a replay watched during the stop. A long repair will therefore sometimes end with no call, because silence is better than a wrong claim.

It is also silent when the position is a higher number than the entry position, in the projection the readout speaks (class or overall). "We didn't lose any positions. We're currently P6." after an entry at P5 contradicts itself. This is checked twice, because the number is read live and the line can wait up to 20 s: on the settled position at the trigger, and on the live position in the speak gate. In a multi-class race with no entry class position there is nothing to check against, so the line is silent. A lower number is fine: a car ahead that left the race moves the player up without a pass.

These checks apply to the level line only. The loss and gain lines speak exactly when they do today.

Everything that silences the loss and gain lines silences this one: not a race, pre-green, a tow or an aborted entry, a full-course caution during the visit or when it would be spoken, back on pit road, out of the car, and the player's race being over.

### 5. One more key on the same contract

`position.pitVisitChange` gains the key `level`, "The visit cost no places and gained none.", and the contract's `where:` admits a level visit under decision 4. One function decides the key from the payload, and the `where:` asks it, so the trigger and the words cannot disagree.

The shared gate's `refuses` also asks decision 4's live-position check, for a `level` fire only, so the contract gets the live position as a dependency. The window stamp, scheduling, `endsOn`, queueing and the overtake hold are untouched.

The same switch covers it, `calloutEnabledPositionPitVisit`, and its label stays "Places gained or lost in the pits". A driver who turns that call off wants no news about the stop's places, whatever it is.

### 6. Voice packs

Both first-party scripts map `level` to the new clip. A plugin without this change does not know the key and would skip the whole callout, so the first-party packs' catalog entries carry `minPluginVersion` 3.14.0 (the rule in `packages/callout-script/CLAUDE.md`, *Evolving the grammar*).

A third-party pack that does not add the key takes its `default` branch, or nothing, for the opener. Built like ours, it says only "We're currently P5." after a level visit, which is true. The release's "Audio changes" post tells pack authors about the key.

## Rejected

- **Treating `placesLost: 0` as enough.** Decision 3.
- **One `complete` flag on the event.** It is the audio layer's verdict. The two counts say why, and the debug line can show them.
- **Counting every car left out, also those ahead at entry.** A car ahead can't cost a place, and it would silence more stops for nothing.
- **Leaving out the field and publishing no event for an unsure visit.** It would also silence losses and gains that are announced today.
- **Speaking only when nobody passed at all.** Two lost and two won back is still no place lost, and silence would again sound like a missing call.
- **A contract or switch of its own.** One piece of news at one moment, as #1756 decided for gains.
- **"We kept our position."** It is false when a car ahead leaves the race, and it isn't what Niklas asked for.

## Order of work

After #1990 and #1728, whose shared branch changes `diff/pit-stop-position.ts`. Nothing here depends on how they decide.

## Affected artifacts

- `@iracedeck/event-bus`: the two fields and the event's doc comment.
- `@iracedeck/sim-events-iracing`: `diff/pit-stop-position.ts` (the count, the roster read, the entry snapshot, the debug line and the header), the `PitStopEntryCar` type and the `entryCars` doc comment in `state.ts`, and the pit-window entry in its `CLAUDE.md`.
- `@iracedeck/audio-scenarios`: `position.ts` (the key, the `where:`, the gate, `POSITION_CLIP_SOURCES`, the contract's description).
- `@iracedeck/audio-assets`: one clip and script entry per first-party voice, the regenerated scripts, pack records and catalog entries.
- `@iracedeck/scenario-harness`: the event template in `event-names.ts` and the payload of every pit-visit button; the level button speaks; new silent buttons for an uncounted car and for nobody behind.
- Website: *Places gained or lost in the pits* on the Pit Crew page, the regenerated pack reference, and a `Features` changelog fragment.
- The #1756 worked precedent: a *Later* line.
- No new setting, icon, Property Inspector or manifest change.

## Out of scope

- A line for a visit under a full-course caution, or after a tow.
- Saying how many places were lost or gained.
- Making the count survive a replay for more cars.
- How "We're currently" sounds after a finished sentence (#1950).

## Testing

**Unit, diff:**

- Nobody passes: `placesLost` 0, every car behind counted, none uncounted.
- One car passes and one is passed: `placesLost` 0, none uncounted.
- A car behind at entry and left out across a replay is uncounted. One ahead at entry is not.
- A car behind with no roster row at entry, or at the reading, is uncounted, and `placesLost` does not move.
- A car behind that left the race, or whose slot was taken over, is in neither number.
- Multi-class: cars of other classes are in neither number, and one with an unreadable class is uncounted.
- A rival behind that gets past and then reads class -1 is uncounted, in a multi-class and a single-class race.
- A car both in another class and left out across a replay is in neither number. So are the pace car and a spectator.
- The player last on the road: `carsBehindCounted` 0.
- Every existing case keeps its `placesLost`.

**Unit, audio:**

- Speaks `level` for a known zero, in overall and in class, and with an overall loss when the class is level.
- Silent with a car uncounted, with nobody behind, and when the settled number is higher than the entry number. A loss and a gain with the same payload facts still speak.
- Silent when a place is lost while the line waits in the queue; a loss or a gain in the same wait still speaks.
- Silent in a multi-class race with no entry class position.
- Silent under each refusal the other lines have, and with the switch off.
- A script without the `level` key says the readout alone.

**Scenario harness:** the level button speaks in both voices; the two silent buttons don't.

**Manual (AI race), Niklas:**

- Stop with a clear gap behind, so nobody gets past. About ten seconds after rejoining, hear "We didn't lose any positions during the pit. We're currently P…" once.
- Stop from last place and hear nothing.
- Stop and lose a place, and hear the loss line only.
