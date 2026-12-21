> **Issue:** [#1756](https://github.com/niklam/iracedeck/issues/1756) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Places gained or lost in the player's pit visit

## Context

When the player stops, cars that stay out drive past, and today nothing says what the stop cost. The overtake diff (`diff/overtakes.ts`) resets while `OnPitRoad` reads true. On the first tick off pit road it seeds again, silently, so every place lost in the stop disappears into the new baseline.

#1722 then silences every position line on pit road and refuses the in lap's lap readouts, and its spec rejected a dedicated after-the-stop line. The driver rejoins with no word on the stop's cost until the next ordinary position call, a lap or more away.

Niklas decided on 2026-11-22 (issue body):

- once back on the road, about ten seconds after rejoining, say "We lost a position during the pit." or "We lost positions during the pit.", followed by the existing "We're currently P6." readout;
- nothing when the visit changed nothing. His first wording was "when the stop lost no places"; on 2026-12-21 he ruled that places gained are announced too, in the same change;
- races only;
- a tow or reset to the pits is out, with the exact edges left to this spec. So was a drive-through, until he reversed that on 2026-12-21 (decision 2).

He has also ruled that a stop made while a full-course caution is out gets no line. The ten seconds are his decision; the edge they are measured from is decided here. #943 is the mirror (places gained on other cars that pitted), and the two must never announce the same stop twice.

### Dependencies

- **#1722** (milestone 3.10.0, on `fix/1722-no-position-calls-pit-road`, not merged when this was written). This spec uses its predicate `playerOnPitRoadOrOutOfCar`, its gate builder `buildPositionReadoutSpeakGate`, its end `POSITION_READOUT_ENDS_ON` (`pitLane.entered`) and its in-lap refusal of the lap readouts (`lapEnteredPitRoad`).
- **The shared position window's redesign**, owned by #1861 (`2026-11-30-issue-1861-numbered-position-window.md`), which lands before this issue: the window records the number it covers, the gate builder takes `window: (ctx) => "claim" | "stamp" | "none"`, and the per-fire stash carries the number. Nothing of it is built here.
- **#1758 decision 7** (`2026-11-29-issue-1758-overtakes-canonical-class-position.md`), the start-grid seed armed only at the race start. This spec's hold-then-silent-seed behaviour (decision 6 and the overtakes unit test) depends on it.

### What this changes in the #1722 spec

This spec supersedes two parts of the #1722 spec, for places gained or lost in the player's own visit:

- its decision 3 ("No catch-up line after the stop");
- the second entry of its Rejected section ("A dedicated 'after your stop you're P8' line … #943 owns pit-stop position news").

This issue adds exactly that line. The rest of #1722 stands:

- no position line starts on pit road or out of the car;
- a line queued before pit entry is dropped rather than held;
- holding a queued line until pit exit stays rejected. This line is not a held line; it is a new reading taken once the order has settled.

#943 now owns other cars' stops only. The header keeps `Supersedes: _none_` because the supersession is partial; the #1722 spec is amended separately to point here.

## Decisions

### 1. The stop window opens at the pit lane

Epic #1923 builds `playerInPitLane` and `isPitLaneSurface` in its groundwork Work Item (`2026-12-06-issue-1923-pit-cycle-position-changes.md`).

The translator keeps a **stop window** in a new slice. It opens in a race, past the green (`isPreGreen` false), with the player in the car, on the first tick the player is in the pit lane after a tick driving on the racing surface.

**In the pit lane** is a new helper, `playerInPitLane(telemetry)`, in `diff/track-surface.ts`:

- It is true when `OnPitRoad` is true, or when `PlayerTrackSurface` passes #943's `isPitLaneSurface` (`AproachingPits` or `InPitStall`). Either read alone is enough, as in #1722's predicate, because the approach lane reads `AproachingPits` before `OnPitRoad` turns true at the speed line.
- It is the pit-lane counterpart of the stall visit's `isDrivingOnCircuit`.
- The two rules deliberately disagree on the approach lane. The stall-visit latch treats the approach lane as circuit, because a car that braked down it still drove in. The stop window does not, because the places lost while braking there are the stop's cost.
- That difference is noted on #1742 (the issue on rules that have two readers).

**On the racing surface** means `PlayerTrackSurface` passes `isRacingSurface` and `OnPitRoad` is false.

The **entry position** is the player's position on the last racing-surface tick:

- overall from the canonical order;
- in a multi-class race, the class position from the shared projection (`standingPosition` in `diff/standings.ts`, #950);
- never `PlayerCarClassPosition` and never the official counters (`race-positions.md`).

The diff records the pair on every racing-surface tick and copies it when the window opens. So the places lost while braking down the approach lane count as the stop's.

Two cases never open the window:

- **A tow or reset.** Its path is `OnTrack → NotInWorld → InPitStall` (the `tire-temps-tow-20261011` capture). The tick before the pit surface is out of the world, not on the racing surface. A car that goes from the racing surface to its box in one tick, with no tick out of the world between, was placed there too, the reading the stall visit already makes (amended 2026-12-21): the window that tick would open closes on it as a tow. No car drives that in one tick. The stall visit has the last word on whether it was one tick: this diff can miss the drive down the pit lane (a run of `Invalid` ticks, or a tick on which the order step threw), and a box the stall visit reads as driven into is a stop.
- **A pit-lane start.** The car was never on the racing surface first.

### 2. A visit counts once the car has been on pit road (amended 2026-12-21)

Niklas's ruling, after he drove through the pits in a race, went from P4 to P9 and heard nothing. Asked whether that should stay silent or be announced: *"Announce it too"*. It replaces this decision's first form, under which only a stop the car drove into its stall for counted.

While the window is open, it latches `reachedPitRoad` on any tick, with the player in the car and the car in the world, where `OnPitRoad` is true or the car is in its stall. Whether the car stopped decides nothing. The box is asked for as well as `OnPitRoad` because a window can come back from a stretch away from the car with the car already in it (decision 4).

- **A stop, a stop-and-go penalty and a drive-through,** a served drive-through penalty included, all count: the places they cost are real.
- **An aborted entry** (into the approach lane and back onto the circuit without reaching pit road, as car 14 does in the Spa capture) never latches. The window closes at the rejoin edge with no event.
- **A tow from the circuit and a start from the pits** never open a window (decision 1).
- **A reset while the car is in the pit lane or its box** keeps the window (decision 4).

Every tick that latched the old rule latches this one, since a stall visit the car drove into puts it in its box. So an ordinary stop reads exactly as it did.

### 3. The rejoin edge is the blend line, read from the player's own surface

The window's **rejoin edge** is the first tick of the window on which the player is back on the racing surface: `PlayerTrackSurface` passes `isRacingSurface` and `OnPitRoad` is false. That is the blend line, where the exit lane meets the circuit.

The other candidate edges were rejected:

- **The `OnPitRoad` falling edge (`pitLane.exited`).** That is the pit-road speed line, not the track. The car is still in the exit lane accelerating from the limiter, and cars on the circuit keep passing it until it merges. Those places are the stop's cost. Measuring from there would also start the ten seconds while the merge is still happening.
- **The stall departure (`pitStall.departed`).** It leaves the whole pit lane still ahead, and a drive-through has none.
- **#1112's learned `blendEnd` landmark.** It marks the same point, but it must have been learned for this track (`null` until it is, `source: "previous"` after a rebuild). `traffic.pitExitEnded` depends on that landmark too. The player's own surface needs nothing learned.

Ten seconds from the blend line puts the reading past these lines:

- the pit-exit traffic calls and the merge warning (#1113), spoken before or at the blend;
- the exit readback and the tire-wear report, published 4.5 s after the `OnPitRoad` edge.

### 4. Ten seconds after rejoining, one reading

A window that reached pit road (decision 2) reads the player's position `PIT_STOP_POSITION_SETTLE_MS` (10 000 ms) after the rejoin edge, on the translator's tick clock (`now`, like the overtake hold). It publishes `position.pitVisitSettled` with the positions before and after (decision 7). The event is published for every such window, whether it lost places, gained them or neither; whether to speak is the audio layer's decision. Then the window closes, and decision 6's hold lifts on that tick.

The window closes with no event in these cases:

- **A full-course caution** (`Caution` or `CautionWaving`, the bits the overtake diff reads, without the local yellows) was out on any live tick of the window, including one while the driver is out of the car or the car is out of the world. A caution that starts and ends inside a replay stretch is not seen, since the replay guard swallows those ticks. This is Niklas's ruling. Under a caution the pit cycle reorders the field behind the pace car, and the caution sequence's own last-lap position call states the race position (#1127).
- **The car leaves the world from the circuit, or goes from the circuit to its box in one tick** (amended 2026-12-21), which is a tow or reset. The window opens in the pit lane, so this can only happen on the opening tick or in the rejoin tail. A circuit reading straight out of the box, with the car back in its box on the next tick, is a car that never left it, and the window goes on. That holds only for two consecutive live ticks. After two or more circuit readings, with a stretch away from the car between the circuit reading and the box, or when the circuit reading is the first live tick after a replay stretch, the diff cannot know the car stayed in its box, so the box reads as a tow; no capture shows any of these. A tow counts when the diff sees it as live ticks out of the car or out of the world, and when a replay stretch that began there comes back with the car in its box or the pit lane (below).
- **The car never reached pit road** (decision 2). The window closes at its rejoin edge.
- **The session leaves race.**
- **A session change or a disconnect.** Both recreate the state.

**A stop keeps its window while the driver is away from the car** (amended 2026-12-20). Niklas's ruling, after a race in which he held Escape in his box, watched a replay through a long repair and came back with Drive: *"Places should be announced even when looking at replay during the pit stop. That's common to me, especially when stop takes minutes due to fixing the car.."* That race's window closed at the replay wipe and no line played.

On every live tick with the player in the car and the car in the world, the open window records where the car is: on the circuit, in the pit lane or in its stall. Some stretches the diff does not see as live ticks in the car and in the world:

- a replay stretch, whose ticks the translator's replay guard swallows. The slice is kept across the replay wipe, with the window's cars marked (decision 5a);
- live ticks with the player out of the car (`IsOnTrack` false);
- live ticks with the car out of the world (`NotInWorld`).

Any mix of these is judged by the place the window recorded last before it began:

- **The pit lane or the stall: the window is kept.** Nothing the stretch shows closes it, latches anything or clears anything, and the hold stays on throughout. Garage, replay and Drive are covered, in whatever order the sim shows them. On the first live tick back in the car and in the world, the window goes on from where the car is then:
  - In the stall or the pit lane, it waits for the rejoin as before.
  - On the circuit, that tick is the rejoin edge. This happens after a glance taken while driving down the exit lane. A window that had not reached pit road before the stretch closes there with no event (amended 2026-12-21): a replay that hides all of pit road reads like an aborted entry, and a place can be missed but never invented.
- **The circuit: a tow or reset,** and the window closes with no event, as listed above. A replay stretch begun there is judged on the first live tick back (amended 2026-12-20). Still on the circuit in the car means it was a glance, and the window goes on; back in the box or the pit lane means it was a tow.

The `reachedPitRoad` latch survives the stretch. A stretch that begins in the approach lane and ends with the car on pit road or in its stall latches it on the first tick back. The stall visit has no part in the latch (amended 2026-12-21).

**No time limit.** No cap or timeout closes the window, however long the stop takes. Only the rejoin tail is timed, by its ten seconds. Niklas's stop ran more than five minutes from pit entry to rejoin.

A **second pit entry** before the reading does not open a new window. This covers a stop and a drive-through in either order, two drive-throughs, or a missed box and a second lap of the pit lane.

- The open window continues, keeping its entry position and its `reachedPitRoad` latch.
- Its rejoin edge is cleared.
- One announcement then covers the whole visit, measured from where the first entry began, ten seconds after the final rejoin.

### 5. Edges that need no rule of their own

- **Multi-class:** entry and settled positions are in class space through the shared projection, and the count (decision 5a) counts only the player's class. A car of another class passing during the stop changes nothing.
- **Frozen and retired cars:** the canonical order keeps a towed, disconnected or finished car at its anchor (#603, #697). Without a replay wipe in the window, a car that retires during the stop counts where it froze, the same way at entry and at the reading. Decision 5a covers the wipe.
- **The player's own finish:** a race that ends for the player inside the window is refused in the audio layer (`getRaceFinishedFired`), like every position line.
- **Replay stretch:** the slice is kept across the replay wipe (`preservedAcrossReplay`). The entry snapshot and the `reachedPitRoad` latch stay true across it, following the #771 precedent for a pending one-shot. Decision 4 settles what the stretch means.
- **Pre-green:** the window cannot open, so a pit-lane start or a grid shuffle never reads as a visit.

### 5a. Places are counted car by car (amended 2026-12-20)

The count no longer subtracts the entry position from the settled one. A replay wipe recreates the canonical order's memory of its frozen cars: the disconnected and the towed. After it, the entry position and the live position are no longer on one scale. Comparing them was why a window open at such a wipe used to close (`order-rebased`). That close is gone, and the count works by car identity instead.

- **At pit entry** the window snapshots which cars were ahead of the player and which behind in the canonical order. The snapshot is taken on the last racing tick, the one that gives the entry position. It covers every ranked car but the player's, and only the player's class in a multi-class race.
- **A car's identity** is its `CarIdx` together with the session-info identity in that slot (`DriverInfo.Drivers[]`):
  - its `TeamID` when that is non-zero, otherwise its `UserID`;
  - its `CarNumberRaw`, the pair `replay-incidents.ts` already keys a slot on.

  The team key keeps a team car whose driver changes in the stop. A slot a joiner reuses never matches, and a slot the roster cannot name is left out.
- **At the reading**, the places lost are:
  - the cars behind at entry that are ahead now,
  - minus the cars ahead at entry that are behind now.

  A car counts only if it has the same identity on both ticks, is ranked on both, and, in a multi-class race, is in the player's class.
- **Across a replay wipe in the window**, two kinds of car are left out:
  - A car frozen at the wipe. Its order memory was recreated, so its rank after the wipe comes from a fresh anchor.
  - A car that may have been towed while the order did not see it, judged on the first live tick after the wipe: one out of the world, one frozen, and one in its stall that was on the circuit when the replay began. A tow lands a car in its stall without driving the pit lane, so a car in the pit lane, or in its stall having already been in the pit lane or its stall before the replay, drove there and is kept. A car that both entered the pits and reached its stall during the replay reads like a tow and is left out, so a place can be missed but never invented. The wipe recreates the order's frozen-car memory, so no car reads as frozen on that tick by a freeze the order saw; the place before the replay is the pit-place tracker's, recorded at the wipe (amended 2026-12-20).

  Every other car is ranked by its live lap progress on both ticks, so it compares soundly whatever happened in between.

The event keeps `previousPosition`, the recorded entry position, and the live `position`. It adds `placesLost`, the count. One place versus several comes from the count, so the two positions need not differ by exactly that much: a car that joins, leaves or freezes across a wipe moves the positions without counting.

### 6. The stop owns every position change in its window

`handleOrderSteps` runs the new diff, `diffPitStopPosition` (`diff/pit-stop-position.ts`), before `diffOvertakes`. It hands the diff's returned `heldForPitStop` to `diffOvertakes`, because a same-tick flag one step hands another is a returned value (#1559):

```typescript
let heldForPitStop = false;

steps.live("diffPitStopPosition", pending, () => {
  heldForPitStop = diffPitStopPosition(self.state.pitStopPosition, telemetry /* , … */, now, emit);
});
```

A throw leaves `false`, which is today's behaviour: the overtake diff seeds at the `OnPitRoad` falling edge.

The step's latch reads the player's own `OnPitRoad`, `PlayerTrackSurface` and `PlayerCarInPitStall`; it no longer asks how the car reached its box (amended 2026-12-21). `OrderStepValues` carries `stallVisit: StallVisit | null`, handed in as `stallVisit.ok ? stallVisit.value : null`, for one question only: whether a car that reads circuit and then box drove there or was towed (decision 1). On `null` it reads as a tow.

The hold:

- It is true from the window's opening tick until its closing tick, the pit lane and the ten seconds after rejoining included, for every window whether or not it reached pit road. A drive-through's hold therefore lasts until its reading (amended 2026-12-21), so its places are said once, by this event's line.
- While it is true, the overtake diff behaves exactly as on pit road today. It resets and returns, so it seeds silently on the tick the hold lifts once #1758 lands, because the grid seed then applies at the race start alone. On the code before #1758 that is false: the diff re-seeds to the grid slot and can announce a change 3 s after the hold lifts.

No line can describe a place that changed hands in the window: no `overtake.completed`, no `overtake.lost`, no overtake readout and no #943 pitted-cars burst. Nothing is counted twice. A car that passes the player in the merge, and a car the player passes while driving down the pit lane past other boxes, are both in the net this event carries.

The lap readouts cannot speak in the window either. The lap that holds the pit entry is an in lap, which #1722's `lapEnteredPitRoad` refuses, and the next lap ends a full lap later.

The diff runs in `handleOrderSteps` because it reads the canonical order. So it joins the canonical order's consumers listed in `sim-events-iracing/CLAUDE.md` (the step boundary's `steps.requiredValue` list). It owns its slice and writes its baseline last.

### 7. The bus event: `position.pitVisitSettled`

The event was named `position.pitStopSettled` and the vocabulary case (decision 8) `position.pitStopLoss` until 2026-12-21. Both were renamed before anything shipped, because pack authors read them and neither is only about a stop any more. When gains joined the line the same day, the vocabulary case became `position.pitVisitChange`, and the other names a pack or a stored setting carries followed: the contract id (`pit-crew.position-pit-visit`, was `pit-crew.position-pit-stop-lost`), the settings key (`calloutEnabledPositionPitVisit`, was `calloutEnabledPositionPitStopLost`) and the clip group (`position-pit-visit`, was `position-pit-stop`). A stored key cannot be renamed for free once it has shipped, so this was the time. Internal names (the diff file, its slice, `heldForPitStop`, `PIT_STOP_POSITION_SETTLE_MS`) keep "pit stop".

The event is a new catalog entry in `@iracedeck/event-bus`. It is a published contract, reviewed at `xhigh`. It uses the same before/after field names as #943's `position.pittedCarsPassed`: the catalog's existing `previousPosition` / `previousClassPosition`, as `position.changed` and `overtake.*` do (epic #1923, `2026-12-06-issue-1923-pit-cycle-position-changes.md`).

```typescript
/**
 * The player's position has settled after a visit to pit road in a race (issue
 * #1756): a stop, or a drive-through with no stop. Published once per visit,
 * ten seconds after the car rejoined the circuit at the end of the pit exit
 * lane; a second entry before that continues the visit. `previousPosition` is
 * the position on the last tick on the circuit before the pit lane, `position`
 * the position now; the class fields carry class position in a multi-class
 * race. `placesLost` is the net count of cars that passed the player during
 * the visit, car by car (cars that went from behind to ahead, minus cars that
 * went from ahead to behind), in the player's class in a multi-class race. It
 * leaves out a car whose slot changed hands, one ranked on only one of the two
 * ticks, and one whose place a replay wipe made unknowable. The positions are
 * therefore not guaranteed to differ by exactly `placesLost`. Published for a
 * loss, a gain or no change alike. Never for an entry aborted before pit road
 * or a tow to the pits from the circuit, never when a full-course caution was
 * out on a live tick of the visit (the ticks of a replay stretch are not
 * read), never pre-green. Positions are the canonical live order; class
 * positions come from that same order.
 */
"position.pitVisitSettled": SimEvent<
  "position.pitVisitSettled",
  {
    /** Net places lost in the visit, counted car by car: negative for a net gain, 0 for none. */
    placesLost: number;
    /** Overall race position on the last tick on the circuit before the pit lane (1-based). */
    previousPosition: number;
    /** Overall race position ten seconds after rejoining (1-based). */
    position: number;
    /** Class position before the pit lane, when class info is available. */
    previousClassPosition?: number;
    /** Class position ten seconds after rejoining, when class info is available. */
    classPosition?: number;
    /** True iff the current session has more than one car class on track. */
    isMultiClass?: boolean;
  }
>;
```

The event carries facts, not a verdict. That is why announcing gains (decision 8) left it unchanged, and why a deck display would need no new event either. The rest of the wiring:

- `diff/pit-stop-position.ts` declares `PIT_STOP_POSITION_EVENTS`.
- It gets a `TICK_ORDER` row ahead of `diffOvertakes`, with `via: "pending"`, plus its spy line in `tick-order.test.ts`.
- The scenario harness gets an `src/event-names.ts` template.

### 8. The audio contract

One contract, `pit-crew.position-pit-visit`, in `position.ts`. It says places lost and places gained (amended 2026-12-21): the two are one piece of news, what the visit did to the player's place, at the same moment, with the same silences and behind the same switch.

**Trigger.** `when: { event: "position.pitVisitSettled", where }`. The `where:` reads the signed net change from the payload's `placesLost` (decision 5a), negative for a gain, which is already in the class space a multi-class race needs. It admits the event only when all of these hold:

- the visit changed something (`placesLost` is not 0), and the settled position is known;
- the race is not finished for the player (`getRaceFinishedFired`);
- the player is in the car and off pit road (`playerOnPitRoadOrOutOfCar`, #1722);
- no full-course caution is out (`getUnderFullCourseCaution`).

**`speakGate`.** Built on `buildPositionReadoutSpeakGate` with `window: () => "stamp"` (#1861). It asks the pit-road and out-of-car check, then the caution. It then stamps the window with the number this fire's stash holds, which `positionReadout.number` wrote at expansion. So the readouts within the next 20 s defer to it.

- The window is not asked, because this is one-shot news and decision 6 already keeps every other position line out of the ten seconds before it.
- No intro decision is committed. The script says the intro clip directly, and the intro is committed only from a stash, never asserted in code.

**Scheduling:**

- `weight: WEIGHT.CHATTER`.
- `queueable: true`, because this is a one-shot edge (the #923 rule).
- `maxQueueWaitMs: 20_000`. The news stays true while it waits, the number is read live, and the gate re-checks pit road and the caution at speak time.
- `queueBehind: ["pit-crew.pit-readback-exit", "pit-crew.tire-wear-report"]`, so a slow exit readback or tire report that is still waiting is heard first, as the stop's own lines.
- **No `family`**, and `supersedeGroup` at its default. A heavier line arriving while this one plays waits rather than replacing it. A newer ordinary readout can never replace it while it waits.

**`endsOn: POSITION_READOUT_ENDS_ON`** (`pitLane.entered`). A line still waiting or playing when the player turns into the pits again is dropped or cut.

`diffPitStopPosition` runs after `diffPitLane`, so the pair needs an entry in `ends-on-order.test.ts`'s `TRIGGER_AFTER_END_EXEMPTIONS`:

- trigger `position.pitVisitSettled`, end `pitLane.entered`;
- trigger stage `diffPitStopPosition`, end stage `diffPitLane`;
- the proof it cites is `pit-stop-position.test.ts`'s "publishes nothing on a tick the player is in the pit lane". A re-entry continues the window (decision 4), so the reading is never taken on such a tick.

**Vocabulary,** registered in `registerPositionVocabulary`: a case `position.pitVisitChange`, keys `lost-one` ("The visit cost one place."), `lost-several` ("The visit cost two or more places."), `gained-one` ("The visit gained one place.") and `gained-several` ("The visit gained two or more places."). It is resolved from the fire's own `position.pitVisitSettled` payload, and is `null` for any other fire. The readout reuses:

- `positionReadout.number`: the live position at speak time, class in a multi-class race. It also writes the number into the fire's stash.
- the `position-intro-worse/currently` clip directly, after a gain as after a loss, because Niklas's wording always says "We're currently".

The bundled script for both first-party voices:

```json
[
  {
    "case": "position.pitVisitChange",
    "of": {
      "lost-one": ["pool:position-pit-visit/lost-a-position"],
      "lost-several": ["pool:position-pit-visit/lost-positions"],
      "gained-one": ["pool:position-pit-visit/gained-a-position"],
      "gained-several": ["pool:position-pit-visit/gained-positions"]
    }
  },
  "pool:position-intro-worse/currently",
  "{{positionReadout.number}}"
]
```

The readout is required, as in #943's line. `POSITION_CLIP_SOURCES` gains the four new bases.

### 9. Opt-in

`POSITION_CALLOUTS` in `@iracedeck/callout-settings` gains `"pit-visit": { key: "calloutEnabledPositionPitVisit", label: "Places gained or lost in the pits" }`, with no `default`, since new Race Engineer functionality ships on. One switch covers gains and losses (amended 2026-12-21). Niklas approved the label that day. `SCENARIO_ID_TO_POSITION_ID` maps the contract to it.

With the opt-in off, the window still holds the overtake diff (decision 6), so a stop's places are never announced as overtakes. The hold is a translator rule, not an audio one.

### 10. Clips

Four new lines go in a new group, `position-pit-visit`, in every first-party voice. Niklas approved the gain texts, and `shawn`'s loss texts in this form, on 2026-12-21:

| Entry | `default` | `shawn` (Terse) |
| --- | --- | --- |
| `lost-a-position-01` | "We lost a position during the pit." | "Lost a place in the pits." |
| `lost-positions-01` | "We lost positions during the pit." | "Lost places in the pits." |
| `gained-a-position-01` | "We gained a position during the pit." | "Gained a place in the pits." |
| `gained-positions-01` | "We gained positions during the pit." | "Gained places in the pits." |

`shawn` first said "in the stop", which is wrong after a drive-through. Each line joins the "We're currently" clip that follows. So both are authored by the "Clips that join other clips" rule in `packages/audio-assets/CLAUDE.md`, as the existing readout lead-ins are.

No clip is generated before Niklas approves the text, and none is committed before he hears it on a review page. The readout itself reuses `position-intro-worse/currently` and `position-number/*`.

## How #1756 and #943 never announce the same stop twice

- **One owner per window.** From the player's pit entry until ten seconds after rejoining, the overtake diff is held (decision 6). So #943 can neither open a burst nor collect a crossing, and every place that changes hands in that time is in this event's net. A place gained on a car that pitted too, inside the player's own window, is therefore this line's gain and never #943's news. After the window, #943 can only describe other cars' stops.
- **Both lines end at pit entry,** through the shared `POSITION_READOUT_ENDS_ON`.
- **The window behind each line.** Both lines stamp the shared window with the number they say, so no ordinary readout repeats the position in the 20 s after either.

## Rejected

- **Measuring from the `OnPitRoad` falling edge.** Decision 3.
- **Measuring from the learned `blendEnd` landmark or `traffic.pitExitEnded`.** They mark the same point as the player's surface, but only on a track whose pit lane has been learned.
- **Taking the entry position from the overtake baseline.** That baseline is reset on pit road, and it is not the canonical order this rule requires.
- **Announcing each place lost during the stop as it happens.** #1722's pit-road silence stands, and the order inside the stop is in flux.
- **Letting the overtake diff resume at pit exit and subtracting what it announces.** That gives two lines about one merge, and a "Come on, don't give up positions like that." for a car the player could not hold off from the exit lane.
- **Emitting only on a loss.** The event would then carry the audio layer's policy. Facts let the gain line follow (amended 2026-12-21), and would let a display, with no change to the event.
- **A second contract, setting or intro for gains** (amended 2026-12-21). It would copy the trigger, the silences, the scheduling and the window stamp, and give the driver two switches for one piece of news. A happier lead-in than "We're currently" was not asked for.
- **Taking the shared window as a precondition.** The line is one-shot, so a refusal would lose the stop's news for good.
- **A family shared with the overtake reactions, or the readouts' `position` supersede group.** A reaction would replace the line in flight, or a newer readout would replace it while it waits.
- **Counting a tow.** Niklas's ruling. A tow's places are lost to the incident, not the pits.
- **Keeping a drive-through silent** (amended 2026-12-21), on the ground that it is a penalty whose cost the driver knows. This was the rule until Niklas's ruling in decision 2.
- **Counting a window that a replay carried from the approach lane to the circuit** (amended 2026-12-21). It reads like an aborted entry (decision 4).
- **Abandoning the window when the driver leaves the car or opens a replay in the box or the pit lane** (amended 2026-12-20). Niklas's ruling (decision 4): during a long repair that is common, and the stop's places are still the stop's.
- **Telling a replay glance from a garage exit by the stall visit's placement signature on the first live tick back.** The car's last place before the stretch decides instead (decision 4), so the signature no longer has to separate cases that read alike.
- **Closing a window open at a replay wipe while the order holds a frozen car (`order-rebased`), or subtracting the entry position from the settled one across such a wipe.** The car-by-car count (decision 5a) leaves out exactly the cars the wipe made unknowable.
- **Speaking under a full-course caution.** Niklas's ruling (decision 4).

## Sim facts this rests on that no capture confirms

- **In a race, the player's `PlayerTrackSurface` reads `AproachingPits` through the exit lane and turns `OnTrack` at the blend line.** The Spa capture (`pit-lane-landmarks-spa-20261109.json`) shows the player's surface slot doing this in one online practice session, with `OnPitRoad` synthesised. No race is captured.
- **The player's own `OnPitRoad` turns true on every pass down pit road, stop or no stop.** The scalar read correctly in one online practice session (Spa, 2026-11-09, #1112). No drive-through in a race is captured.
- **The places lost in the merge are lost within ten seconds of the blend line.** The ten seconds are Niklas's. Whether they cover a slow merge on a long exit lane is not measured.
- **Leaving the car mid-stop reads as a replay stretch, as live ticks out of the car or out of the world, or as a mix of these.** The tire-temps capture shows the garage exit as `IsReplayPlaying` true (668.83 s). Niklas's race log of 2026-12-20 shows `replay-entered` five seconds after Escape in his box, and `replay-left` at Drive about seventy seconds later. It does not show the surface on the ticks between. The window is kept through any mix of these stretches (decision 4), so which one the sim shows does not change the outcome, unless a stray circuit reading came last before it, or first after a replay (decision 4).

The tow path (`OnTrack → NotInWorld → InPitStall`) and a drive-in stop's edges are captured (`tire-temps-tow-20261011.json`, `tire-temps-stops-20261011.json`, `tire-wear-stops-20260919.json`).

The capture that confirms the rest is a `pnpm telemetry-watch` recording of an AI race that includes one ordinary stop, one served drive-through, one stop-and-go, and a garage exit and "Drive" during an open window. It should keep `OnPitRoad`, `PlayerTrackSurface`, `PlayerCarInPitStall`, `IsOnTrack`, `IsReplayPlaying`, `SessionFlags`, `SessionState`, `CarIdxLapCompleted`, `CarIdxLapDistPct`, `CarIdxTrackSurface` and `CarIdxClass`. Cut into `diff/__fixtures__/`, it becomes the replay test below.

## Affected artifacts

- `@iracedeck/event-bus`: the event and its doc comment.
- `@iracedeck/sim-events-iracing`:
  - `diff/pit-stop-position.ts` (new), with `PIT_STOP_POSITION_EVENTS`, its `TICK_ORDER` row (`via: "pending"`) and its spy line;
  - `diff/track-surface.ts` (`playerInPitLane`; `isPitLaneSurface` unless #943 added it);
  - `state.ts` (the `pitStopPosition` slice, kept across the replay wipe);
  - `diff/overtakes.ts` (the `heldForPitStop` parameter);
  - `translator.ts` (`handleOrderSteps`);
  - `TRANSLATOR_REPORTER_MAX_KEYS` for the new step id;
  - its `CLAUDE.md` (the canonical order's consumer list, and the hold).
- `@iracedeck/audio-scenarios`:
  - `position.ts`;
  - `CATALOG_FLOOR`, `register-pit-crew.test.ts`, `callout-settings-coverage.test.ts`.
- `@iracedeck/callout-settings`: `families/position.ts`.
- `@iracedeck/audio-assets`: the `position-pit-visit` group in both voice configs, the script entries, the regenerated `callouts.json`, clips after approval, and pack records.
- `@iracedeck/race-engineer-wiring`: the `ends-on-order.test.ts` exemption.
- `@iracedeck/scenario-harness`: the `src/event-names.ts` template, and shortcuts for one and several places lost, one and several gained, and no change (silent).
- Website: the position section of the Race Engineer callouts page, the regenerated pack reference, and a `Features` changelog fragment.
- Rules: a `race-engineer-callout-examples.md` entry. `race-positions.md` "Current consumers" gains the stop reading.
- Issue #1742: a note on the approach-lane difference between `playerInPitLane` and `isDrivingOnCircuit`.

## Out of scope

- Places gained on other cars that pitted (#943).
- A line for a visit that changed nothing.
- A line for a penalty itself, or for a tow.
- Wording that tells a drive-through from a stop.
- Any position line on pit road (#1722 stands).
- Changing when the exit readback, the tire-wear report or the pit-exit traffic calls are published.
- Moving the other pit-lane and circuit surface rules onto the shared helpers (#1742).

## Testing

**Unit, diff:**

- An ordinary stop from P5, rejoined at P8, publishes `position.pitVisitSettled` (5 → 8, `placesLost` 3) on the first tick 10 s after the blend-line tick, and not before.
- The entry position is the last racing-surface tick's, so a place lost in the approach lane counts.
- A drive-through that loses places publishes like a stop, ten seconds after the blend line, and holds until then (amended 2026-12-21).
- An aborted entry, the approach lane and back onto the circuit, publishes nothing and lifts the hold at the blend line.
- A drive-through then a stop, and a stop then a drive-through, before the reading: one event, measured from the first entry (amended 2026-12-21).
- A replay glance during a drive-through keeps the window. One that hides all of pit road closes it with no event (amended 2026-12-21).
- A tow from the circuit never opens a window, and a tow or reset from the rejoin tail abandons it; a reset from the pit lane or the stall, which puts the car back in its box, keeps it.
- A car that goes from the circuit to its box in one tick publishes nothing, at the entry and in the rejoin tail (amended 2026-12-21).
- A stop whose drive down the pit lane the diff missed, on `Invalid` ticks or through a throw in the order step, still publishes, and so does one with a single stray circuit reading in the box (amended 2026-12-21).
- A caution on any live tick of the window suppresses the event, a drive-through's included.
- A second entry during the ten seconds continues the window and publishes once, measured from the first entry.
- A multi-class stop reads class positions from the canonical order, and an other-class car passing changes nothing.
- The hold:
  - it is true from the opening tick to the closing tick;
  - a throw leaves it `false`.
- Nothing is published on a tick the player is in the pit lane (the exemption's proof).
- `playerInPitLane` is true on `OnPitRoad`, `AproachingPits` and `InPitStall` alone, and false on the circuit.

**Away from the car, and the count (amended 2026-12-20).** Each of these fails on the code before the amendment:

- **Niklas's sequence**, through the translator: entry, the stall, live ticks out of the world or out of the car, a replay stretch and its wipe, back in the stall, the repairs, the rejoin. The line's event is published, with `placesLost` from the car-by-car count.
- **Frozen cars across the wipe:** a car disconnected and a car towed during that stretch are left out of the count, so neither adds a place.
- **Towed or pitted across the wipe:**
  - a car on the circuit before the replay and in its stall after it is left out;
  - a car in the pit lane before the replay and in its stall after it is kept;
  - a car in the pit lane on the first live tick after the replay is kept.
- **A reused slot:** a slot a joiner takes over during the stop is left out.
- **What still closes the window:**
  - a tow from the rejoin tail;
  - a session change;
  - a disconnect.
- **A long stop:** one of more than five minutes still publishes.
- **A pit-lane glance:** a replay glance while driving down the pit lane still continues the window.
- **A glance in the rejoin tail:** one that comes back with the car on the circuit publishes on time; one that comes back in the box or the pit lane closes.
- **The count itself:**
  - A car that leaves or joins mid-stop moves the positions without counting.
  - A driver swap in a team car keeps the car in the count.
  - In a multi-class race only the player's class counts.

**Unit, overtakes:** with `heldForPitStop` true the diff publishes nothing and seeds on the tick the hold turns false. A car passing in the merge produces no `overtake.lost`. Over a drive-through, run through the translator, no `overtake.lost` or `overtake.completed` is published for a place in its count. The same holds for a place gained on a car that also pitted, on a stop and on a drive-through: no `overtake.completed`, and the gain is in `placesLost` (amended 2026-12-21).

**Unit, order:** `tick-order.test.ts` sees the new row ahead of `diffOvertakes`. `ends-on-order.test.ts` passes with the contract registered and the exemption entry in place.

**Unit, audio:**

- The contract fires on a `placesLost` of one and of three with the singular and plural line, in overall and in class projection.
- It fires on a `placesLost` of -1 and of -2 with the singular and plural gain line, and on a gain in class through an overall loss (amended 2026-12-21).
- It is silent on no change.
- It refuses on pit road, out of the car, under a caution, and after the race is finished.
- It waits behind a waiting exit readback and tire-wear report.
- It stamps the window with the number it says, so an overtake readout 5 s later is refused and the window's record holds that number.
- It is dropped by `pitLane.entered` while waiting.
- The opt-in silences it while the translator's hold stays.
- `bundled-scripts.test.ts` passes with the raised `CATALOG_FLOOR`.

**Replay fixture:** once the capture above exists, a fixture test replays it through the translator: one event each for the ordinary stop, the drive-through and the stop-and-go.

**Manual (Stream Deck, AI race), Niklas:**

- Pit and lose places.
- Hear nothing on pit road or in the merge.
- About ten seconds after joining the track, hear "We lost positions during the pit. We're currently P…" once, with no overtake line in between.
- Pit on a lap where nobody passes, and hear nothing.
- Pit when cars ahead pit too, and come out ahead of more than you lost. Hear "We gained a position during the pit." or the plural, then the position (amended 2026-12-21).
- Drive through pit road without stopping and lose places. About ten seconds after joining the track, hear the line (amended 2026-12-21).
- Pit, hold Escape in the box, watch a replay through the service, get back in with Drive, and rejoin. About ten seconds later, hear the line (amended 2026-12-20).
