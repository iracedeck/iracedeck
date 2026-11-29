> **Issue:** [#1758](https://github.com/iracedeck/iracedeck/issues/1758) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Overtake detection reads class position from the canonical order

## Context

`diffOvertakes` (`diff/overtakes.ts`, #574) already takes the canonical order from `handleOrderSteps` and reads the player's overall rank from it. In a multi-class race it detects on a second source, iRacing's `PlayerCarClassPosition` (#588), and it uses that value for the payload's class fields in every race. Every other class reader projects the canonical order through `classPositionFromOrder`. That includes `getLivePosition()`, which every position readout speaks, and the shared `standingPosition` (#950).

The issue names the retirement gap and #943's lag. Reading the code against the repo's records turned up three more problems, and they change how big this change is:

- **The detection source refreshes at the line, not at the pass.** The overtake header says the live field is "accurate at the second-precision the hold window already gives us". Two later records say otherwise. The 2026-05-31 class-position spec dropped `PlayerCarClassPosition` from Session Info because it "only refreshes at the start/finish line", and 1.20.0 shipped that fix to users ("not just at the start/finish line"). The #603 entry says the same of `CarIdxPosition`. If those records are right, today's multi-class detection:
  - hears a class pass when the player next crosses the line, plus the 3 s hold, up to a lap late;
  - never hears a pass made and lost within one lap, because the net change at the line is zero;
  - silently drops a lap with more than `OVERTAKE_MAX_JUMP` (3) class changes, because the counter jumps by that much at once;
  - skips the physical-gap gate without harm, only because the call already comes long after the pass.
- **#588's own rule has been broken since 2026-05-31.** #588 detects "on the position that's actually spoken". Since the Session Info change, the spoken readout projects the canonical order, while detection still reads the official counter. The reaction picks its podium line from the payload's official class number, and the readout a moment later says the canonical one.
- **The catalog names two iRacing fields.** The `overtake.completed` doc names `PlayerCarClassPosition` (the issue says so) and also `CarIdxLapDistPct`, which the issue missed.

Two more defects sit in the seeding code this issue rewrites. Neither is specific to multi-class races, and both fixes ship here (the PO's ruling on the draft's open question, 2026-11-29):

- **The grid seed is applied on every re-initialisation, not only at the race start.** `resetOvertakeState` clears `overtakeInitialized` on pit road, outside a race and at the replay wipe. `startingGridPosition` is handed in on every tick. So the first tick after a pit stop, a tow, a replay glance or a mid-race connect anchors the baseline and `lastCalledPosition` to the grid slot. If the player is 1–3 places from it, a gain or loss "since the grid" is announced 3 s later. #1756's spec relies on the opposite ("it seeds silently on the tick the hold lifts").
- **The grid seed counts cars that never take the start** (raised by the #623 drafter; it holds as far as the code goes). `resolveStartingGridPosition` is the qualifier's `QualifyResultsInfo` `Position` + 1, or in multi-class the same-class entries ahead of the player counted through `DriverInfo.Drivers`. Either way it counts every listed car, including one that never joins the race. After the green the canonical order ranks lap progress, and a car never in the world has neither a score nor a freeze anchor, so it is unranked. The player's first ranked position is therefore one better per such car ahead than the seeded baseline. The diff opens a gain against the seed, confirms it 3 s later (once the 10 m gate clears, which it soon does off the start), finds it unequal to `lastCalledPosition` (the grid slot), and publishes `overtake.completed`. `isRetirementGain` does not catch it, because the car was never frozen. The result is "Nice pass" plus a readout just after the green. Seeding live would not have done this; the grid seed is the whole cause. The same holds for a car that starts from the pit lane: it is listed on the grid but is not on the circuit when the field leaves. That a no-show stays in the race session's `QualifyResultsInfo` and reads out of the world is a sim fact no capture confirms (see *Sim facts*).

### Who depends on this

- **#943** (passing pitted cars) reads each crossing from the previous order the overtake diff saw against this tick's. It needs the effective position to move on the crossing's own tick. Its spec rejects a 30 s crossing log with a lookback because this issue removes the lag. Part of its decision 8 lands here (decision 9; *Amendments to other specs*).
- **#1756** (places lost in the player's stop) reads entry and settle positions through `standingPosition`. It assumes the overtake diff re-seeds silently when its hold lifts, which is true only after decision 7.
- **#623** (the start review) reads the start-grid view decision 7 introduces, and the class screen of decision 8.

## Decisions

### 1. One projection of one order, in every race

- **The detected position** is `standingPosition(order, CarIdxClass, playerCarIdx, isMultiClass === true)` (`diff/standings.ts`). That is the class projection in a multi-class race and the overall rank otherwise. It is the same projection opponent-pit, opponent-flags, fastest-lap and #1756 read, so the overtake diff can no longer disagree with them.
- **The payload's class fields** (`classPosition`, `previousClassPosition`, the `lastClassPosition` baseline) are `classPositionFromOrder` over the same order, in every race. They are omitted when that reads `0`. In a single-class race nothing reads them, since every consumer picks overall on `isMultiClass`. They stop carrying an official counter that disagrees with `getLivePosition()`.
- **`PlayerCarClassPosition` is no longer read by the diff**, so no iRacing class counter is read anywhere in detection.
- **No official fallback.** `classPositionOrOfficial` falls back to `PlayerCarClassPosition` when `CarIdxClass` is missing. That suits a display, which should show something. It does not suit a detector: a fallback that switches source from one tick to the next turns the switch itself into a position change. `standingPosition` and `getLiveCarPosition` already have no fallback.

### 2. An unresolved class position skips the tick, and the detection space never mixes

- **In a multi-class race, a tick whose class projection reads `0` is treated like a tick the order does not rank the player on.** That happens when `CarIdxClass` is missing or has no entry for the player. The diff returns early, moves no baseline and keeps any pending change, exactly as an unranked overall position does today.
- **The overall-space fallback goes.** Today that fallback is the "transient multi-class tick" (`useClass` false while `PlayerCarClassPosition` reads 0). It could open a pending change in overall space and confirm it against a class position, and while it lasted it ran the #588 spam. With one order, overall and class become resolvable on the same tick, so the transient no longer exists.
- **A change of detection space re-initialises silently.** The space can still change once: `isMultiClass` reads `null` (overall) until session info is parsed, then `true`. The space is recorded at the seed. A tick in the other space resets the overtake state and seeds live on that tick, the way leaving pit road does. Without that, a pending change or `lastCalledPosition` from one space would be compared against the other.

### 3. The lag disappears at its source

- **The order and the class projection change on the same tick.** The canonical order ranks lap progress every tick, so a same-class pass moves the class projection on the tick the player's score passes the other car's. Detection, the payload, the readout (`getLivePosition()`), the standings classifier and #943's crossings now read one order. Nothing lags anything.
- **Multi-class gets single-class timing.** A class pass is announced 3 s after it holds, wherever it happens on the lap. Each pass gets its own event. A lap of four class changes is no longer dropped by the jump filter.
- **#943 needs no crossing log.** The crossing that moves the class projection is visible on the tick it happens, as this tick's order against `overtakes.previousOrder` (decision 9). #943's "no time window and no lookback" holds as written.

### 4. #588 holds by construction

`classPositionFromOrder` counts only cars of the player's class ranked ahead. So an other-class car that passes the player, pits, laps them or drops out moves the overall rank and never the class projection. That is #588's spam case, and it stays silent. #588 had to choose between two sources to get this; now it is a property of the projection. The payload keeps overall `position` / `previousPosition`, and `isLeader` stays overall (#599: leading the race is overall P1).

### 5. The physical-gap gate runs in multi-class too

#588 skipped the gate because "the class neighbour can't be found from the overall `positions` array". It can be found now, and detection now happens at the pass, so the side-by-side case the gate exists for reaches multi-class races too.

- **In a multi-class race** the neighbour is the class neighbour in the same order: `resolveClassNeighbors(order, CarIdxClass, playerCarIdx, paceCarIdx)` (`gap-utils.ts`). It is the one class-neighbour resolver, the one `diffGaps` uses, and it excludes the pace car explicitly (#933). The gain gate measures to `behindIdx` and the loss gate to `aheadIdx`. `diffOvertakes` takes the pace-car index as a value from `handleOrderSteps`.
- **In a single-class race** the neighbour stays `findCarIdxAtPosition(order, overall ± 1)`, byte for byte. Using `resolveClassNeighbors` there would quietly disable the gate wherever `CarIdxClass` is absent, which is every single-class test and any tick without class data.

`gapBehindMeters` / `gapAheadMeters` and `lastConfirmedOvertakeCarIdx` are therefore set in multi-class races too.

### 6. #597 round-trip suppression in class space

The rule is unchanged: a confirmed change equal to `lastCalledPosition` is suppressed, and `lastCalledPosition` moves only on publish. It is compared in the detection space, now the canonical class projection. Mid-lap class round trips (class P3 → P2 → P3) are now visible to detection, so this rule now does in multi-class what it already does in single-class.

### 7. #599 grid seeding: one start-grid reader, the cars that take the start, and only at the race start

The seed's anchor is a fact other features need too: #623 grades the start against it, and the race-start brief's follow-up will speak from it. So it gets one reader, not a field inside the overtake diff.

- **The order says which source it is.** `calculateCanonicalRacePositions` (`race-order.ts`) returns the order together with its source, `"grid" | "replay" | "live"`. `race-positions.md` says that choice is made only there, so no consumer infers it. The pre-green phase does not settle it: with `QualifyResultsInfo` unresolvable, the pre-green order is the lap-progress formation shuffle #647 suppresses. `resolveCanonicalOrder` carries the source through, `canonicalOrderMemo` stores it beside the positions, and `handleOrderSteps` hands it on as a value. The order readers (`getLiveRacePositions` and the rest) keep returning the order alone.
- **A start-grid step records the grid the field leaves from.** The new `diff/start-grid.ts` owns a `startGrid` slice. It runs in `handleOrderSteps` before `diffOvertakes`, as `steps.fallbackValue(…, null)`. On each tick whose order source is `"grid"`, it keeps that frozen order and the **starter set**: each car ranked on the grid that is in the world (`carInWorld`), on the circuit (`isRacingSurface`) and not the pace car. That is #623's starter rule. `carInWorld` alone would count a car in `InPitStall`, so a pit-lane starter listed ahead of the player would give the same phantom gain as a no-show. The last grid tick's record is the one kept. The step returns a read-only view of it on every tick, `null` before any grid tick, in the #1572 `CarProgressTick` style: valid for that tick only, never kept by a consumer. `race-positions.md` lets a consumer that needs presence filter the order itself, and this step is the one sanctioned presence-filtered snapshot of the grid.
- **The player's starting slot is a pure helper over that view.** `startingSlot(view, carClasses, playerCarIdx)` in `diff/standings.ts` returns `{ overall, class } | null`, `null` when the player is not a starter or there is no view. It counts only starters: `overall` is one plus the starters ranked ahead on the grid, and `class` is `classPositionFromOrder` over the grid restricted to starters. The detection-space slot is the one `standingPosition` would pick. Nothing is sorted (`rankRaceScores` stays the only sort), and the overtake path loses its second class count from `DriverInfo.Drivers`. A no-show or a pit-lane starter is never counted. A car that is on the grid and stalls is a starter, so the player's pass of it is still announced. With no car missing, the slot equals the one the race-start brief speaks (#568), which is what #597's round-trip suppression wants. With a car missing ahead, the slot is the one the player actually starts from, and the brief is wrong (*Out of scope* names the follow-up).
- **The overtake diff keeps only the armed latch.** `overtakes.gridSeedArmed` is set by the pre-green branch on a tick whose order source is `"grid"`. That branch already runs only in a race, off pit road, with the player ranked. The seed consumes the latch and reads `startingSlot` from the view it is handed: both baselines from the slot, and `lastCalledPosition` in the detection space (class in a multi-class race, overall otherwise). A `null` slot seeds live. `resetOvertakeState` clears the latch, and so does the replay wipe, which recreates the state. `startingGridPosition` leaves `diffOvertakes`' signature. The "transient tick, fall back to a live seed" branch goes with decision 2.
- **Only at the race start.** A connect mid-race and a pit-lane start never arm: the reset branch runs on every pre-green tick while the player is on pit road. Nor do the first tick after a stop or a tow, or a replay glance. All of these seed from the live position, silently.
- **The start-grid slice's lifetime.** It is wiped whole at the replay wipe and recreated at a session change, like the overtake slice.
- **Accepted edge.** A car that blinks out of the world on exactly the last grid tick is left out of the starter set. Once it reappears ranked ahead, the player reads one place worse than the slot, and a loss is announced. That needs a one-tick blink on one specific tick at 60 Hz. The alternative, counting any car seen on the circuit on any grid tick, would count a car that leaves the grid before the green, and that car becomes exactly the phantom gain this decision removes.

### 8. Retirement classification in every race, through the shared class screen

`isRetirementGain` runs in every race. It drops its `!useClass` gate. In a multi-class race it applies #950's class screen to each car ranked ahead: a car whose readable class differs from the player's never counts, and neither does a car with an unreadable class. In a single-class race it applies no class screen. There is one class, the pace car is excluded by its index, and a departed car may read a `CarIdxClass` other than the player's (the pace car reads −1; what a departed car reads is unmeasured, #1571). Screening there would wrongly turn a retirement crossing into a "Nice pass", the regression #603 exists to prevent. (Amended during implementation, from the branch's second read; the first version screened in any session.)

- **It compares overall ranks of same-class cars.** Within one class the overall order and the class order agree, so "same-class car ahead in overall rank" is "car ahead in class position", with no per-car projection.
- **The screen becomes one function.** `resolveStanding` holds the class screen inline. It moves into `classScreenMiss(carClasses, playerCarIdx, carIdx, isMultiClass)` in `diff/standings.ts`, typed `Extract<StandingMiss, "class-unreadable" | "different-class"> | null` and exported. `resolveStanding`, `isRetirementGain` and #623 call it; #623 drops its own `classScreen`. That is #950's "a change to the class screen is made here".
- **Single-class change.** Single-class behaviour changes only by the crossing rule below and by excluding the pace car by its index; it leaving the world is not a retirement. In a multi-class race, a departed class rival whose `CarIdxClass` turns unreadable still drops out of the class projection on its departure tick. Fixing that means the projection keeping each car's last readable class, which touches every class reader, so it is a separate proposed issue, gated on a capture of a car retiring with `CarIdxClass` recorded before and after.
- **A frozen car counts only once the player has crossed it.** The frozen branch takes the rule #698 gave the just-released branch: a held car counts only if it was ahead of the player last tick and is now behind the player, or unranked. Before this, any frozen car ranked ahead counted, so a real pass of a live car lost its "Nice pass" while any retired car sat ahead, and the class screen above would have carried that bug into multi-class races. A gain opens on the tick the player's rank crosses the anchor, so a real retirement gain is still caught when the gain opens, and the per-held-tick latch still catches a retirement that deepens a pass inside the hold. The fix is audible in single-class races too (fewer lost "Nice pass" lines), so the changelog fragment says so. (Amended during implementation; it was "Unchanged" in the first version of this spec.)

The audible result is in multi-class only. A class rival who retires and whose frozen anchor the player passes now gets the position readout without "Nice pass", as it already does in single-class (#603).

### 9. Translator state: the overtake slice moves here

This issue changes the overtake family in substance and adds state. `LEGACY_FLAT_MEMBERS` (`state-slices.test.ts`) never takes a new name, and the #1588 rule moves a flat cluster into a slice when its family next changes. So the overtake part of #943's decision 8 happens here, under #943's names:

- **The `overtakes` slice.** `overtakes: OvertakesState`, created by `createOvertakesState()`, holds the fields without their prefix (`initialized`, `pendingGainPos`, `lastCalledPosition`, …), plus:
  - `gridSeedArmed` (decision 7) and `classSpace` (the detection space recorded at the seed, decision 2);
  - `previousOrder`, which is today's `lastFrozenPositions`. It holds the order on the last tick the overtake diff completed: not always the previous tick, since the diff returns early on a tick that does not rank the player and empties it on reset. This diff is its only reader and writer, so it leaves the "Self-managed running order" pin.
- **The `trackLength` slice.** `trackLength: TrackLengthState { meters, key }` holds the track-length cache, so the `Overtakes` pin entry is deleted whole.
- **The `startGrid` slice** belongs to the new step (decision 7), not to the overtake diff.
- **What `diffOvertakes` is handed** from `handleOrderSteps`, as values: `positionFrozen`, `positionJustReleased`, the pace-car index, the order source and the start-grid view. `overtakes.ts` leaves `WHOLE_STATE_DIFF_MODULES`.
- **Lifetime.** All three slices are recreated whole at the replay wipe, as the flat fields are today.
- **Write order.** The diff keeps writing its baselines last, after the work that can throw (#1559).

### 10. The catalog says what the fields mean, not where iRacing keeps them

The payload **shape** does not change: no field is added, removed or retyped, and the scenario harness templates stay valid. Its **meaning** does change, for subscribers that read the doc:

- `classPosition` is now the order's projection in every race;
- `fromRetirement` can now be set in a multi-class race;
- the gap fields are now present in a multi-class race.

The doc of a published contract is part of the contract, so the catalog change is reviewed at `xhigh`. The new `overtake.completed` doc:

```typescript
/**
 * Player gained a race position and held the new spot for the sustainment
 * window (issue #574). All positions come from the sim's one live running
 * order, the order its position readers serve. `position` / `previousPosition`
 * are the overall ranks after and before the pass; `classPosition` /
 * `previousClassPosition` are the player's rank among cars of their own class
 * in that same order, never a separately kept class counter. The gain is
 * detected in class position when `isMultiClass` is true, overall otherwise
 * (including when it is omitted), so in a multi-class race a car of another
 * class moving past never produces it (#588, #1758). `gapBehindMeters` is the
 * shorter distance round the lap between the player and the car now one place
 * behind in that position, whatever lap each is on, at the emission tick;
 * omitted when the track length or either car's lap position is unknown, or
 * no car holds that place. `isLeader` is `position === 1`: the overall lead,
 * in a multi-class race too.
 */
```

The `fromRetirement` field doc:

```typescript
/**
 * True iff at least one of the places gained came from a car of the player's
 * class ahead that stopped racing — it left the session, retired, or was towed
 * or otherwise removed from the track — rather than from a pass (issues #603,
 * #697). Omitted (treated as `false`) for a normal pass.
 */
```

The doc defines the field by the fact, not by iRacing's mechanism. iRacing's translator detects it by holding a car at its last place on track and releasing it, and that mechanism stays documented in `overtakes.ts` and `race-finish.ts`. A second sim whose order drops a retired car at once can honour this text; it could not honour one written in terms of the hold. (Amended during implementation, from the #1758 branch's architect review.)

`overtake.lost` gets the same position, class and detection sentences, with `gapAheadMeters` measured to the car now one place ahead in the same words. The 10 m gate in its doc already reads without a multi-class exception, which is now true. Its teleport sentence names no iRacing-package constant: "not a jump of more than three places in one tick, which is read as a teleport". `OVERTAKE_MAX_JUMP`'s own doc says the catalog states its value in words.

### 11. What a second sim's translator needs

The contract above names no sim field. To publish these events, a second sim's translator needs:

- one live running order, with its source;
- a class id per car;
- the class projection of that order (`classPositionFromOrder`'s count);
- each car's place on the lap and the track length, for the gap;
- each car's presence and surface on the last grid tick, for the starting slot;
- which cars have stopped racing this tick (iRacing's held and just-released sets), which `isRetirementGain` takes beside the order because they cannot be derived from the order alone.

It never needs an official class counter. The projection, the class screen, the start-grid rule and the overtake state machine are pure logic over those inputs, but they live in iRacing packages today. Moving them to a sim-neutral home is the second-sim spike's work (#714), not this issue's.

## Amendments to other specs

Made on `master` alongside this spec, before either issue starts.

**#943** (`2026-11-22-issue-943-pitted-car-gains.md`):

- **Decision 1.** "the previous tick's canonical order (`lastFrozenPositions`, already kept)" becomes `overtakes.previousOrder`: the order on the last tick the overtake diff completed, not always the previous tick (#1758 decision 9).
- **Decision 8** loses three bullets, which land in #1758 decision 9: the `overtakes` slice, the `trackLength` slice and the freeze sets. Its "What `diffOvertakes` is handed" list drops the pace-car index. What remains is the `pitCycle` and `carSurface` slices, the surface tracker, `isPitLaneSurface`, and the landmark pair, surface view and `heldForPitStop` values.
- **Dependencies.** The #1758 line says that decision 9 has already moved the overtake state into slices.
- **Affected artifacts.** `state.ts` lists only the `pitCycle` and `carSurface` slices. The `state-slices.test.ts` note about the `Overtakes` pin is dropped.
- **Testing.** "the slice guard passes with the `Overtakes` pin removed and the `trackLength` slice in place" is dropped.

**#1756** (`2026-11-22-issue-1756-pit-stop-losses.md`):

- **Dependencies** gains **#1758 decision 7**. The overtake diff "seeds silently on the tick the hold lifts" (its decision 6 and its overtake unit test) only once the grid seed applies at the race start alone. On today's code it re-seeds to the grid slot and can announce a change 3 s after the hold lifts.

## Rejected

- **Keeping `PlayerCarClassPosition` and bridging it with #943's crossing log.** The lag is up to a lap, not seconds. Every consumer that compares the two sources would need its own bridge, and so would a second sim's translator. The issue states the rest.
- **`classPositionOrOfficial` for detection.** Decision 1: a detector must never switch sources between ticks.
- **Falling back to overall-space detection while the class projection is unresolved.** That is today's transient. It mixes spaces inside one pending change and runs #588's spam while it lasts.
- **Keeping the gap gate off in multi-class.** Its reason is gone, and live detection brings the side-by-side case it filters into multi-class races.
- **`resolveClassNeighbors` for the single-class gate too.** It finds nobody without `CarIdxClass`, so it would silently disable the gate there. Single-class stays byte for byte.
- **Keeping `startingGridPosition` as the anchor.** It counts every qualifier, a no-show included, and that is the phantom gain after the green.
- **An anchor field inside the overtake slice (the draft's `gridAnchor`).** The starting slot is one fact that #623 and the brief need too. Kept inside the overtake diff, it would have three readers computing it three ways.
- **Inferring the grid source from "`startingGridPosition` resolves".** It is a stand-in for a choice `race-order.ts` already makes, and `race-positions.md` gives that choice to `race-order.ts` alone.
- **`carInWorld` alone as the starter rule.** A car in `InPitStall` is in the world, so a pit-lane starter listed ahead of the player would still produce the phantom gain.
- **Subtracting no-shows from `startingGridPosition` on the seed tick**, counting the grid entries ahead that the live order does not rank. It reasons about who has crossed the line yet after the green, and keeps the `DriverInfo.Drivers` class count. Recording the grid's starters on the last grid tick needs neither.
- **Counting any car seen on the circuit on any grid tick.** Decision 7's accepted edge: it trades a one-tick blink for a car that leaves the grid before the green, which is exactly the phantom gain this removes.
- **Computing a class position per car for the retirement classifier.** Overall ranks among same-class cars already give the class order.
- **Adding the new fields to the flat overtake cluster.** The slice guard refuses a new flat name, and the #1588 rule asks for the move now.

## Sim facts this rests on that no capture confirms

- **`PlayerCarClassPosition` refreshes only when the player crosses the start/finish line.** It is recorded in the 2026-05-31 class-position spec from a manual test and shipped in 1.20.0's changelog. No capture in `local/` records `PlayerCarClassPosition` at all, and none records a multi-class race (the one capture with `CarIdxClass` is the single-class Spa practice). The decisions do not depend on it: one order is right either way. Only how much multi-class users will notice depends on it (Testing).
- **A qualifier who never joins the race stays in the race session's `QualifyResultsInfo`, and its per-car telemetry reads out of the world** (`CarIdxLapDistPct` −1 or `NotInWorld`). This is the premise of the #623 drafter's report. The code's half of it holds: given the premise, the phantom gain follows. No capture shows a no-show. Decision 7 is right either way, since a car that is not on the circuit on the last grid tick does not take the start from the grid.

The capture that confirms the first fact, and becomes the fixture below, is a multi-class race in which the player makes and loses class places mid-lap. Ideally a faster class laps the player, and a same-class car retires or is towed. Record it with `pnpm telemetry-watch --vars=PlayerCarIdx,PlayerCarPosition,PlayerCarClassPosition,CarIdxClass,CarIdxLapCompleted,CarIdxLapDistPct,CarIdxTrackSurface,CarIdxPosition,CarIdxClassPosition,SessionFlags,SessionState,OnPitRoad`, plus one `pnpm telemetry-snapshot` during the race for `DriverInfo` and `QualifyResultsInfo`. The second fact needs an online race in which a qualifier does not take the start: one snapshot before the green and one after it, comparing `QualifyResultsInfo` against that car's `CarIdxLapDistPct` and `CarIdxTrackSurface`.

## Affected artifacts

- `@iracedeck/sim-events-iracing`:
  - `race-order.ts` (the source returned with the order) and the translator's `resolveCanonicalOrder`, `canonicalOrderMemo` and `resolvePlayerIsLeader`, which takes the order;
  - `diff/start-grid.ts` (new) and its slice;
  - `diff/overtakes.ts`, with its header doc rewritten (the `PlayerCarClassPosition` paragraph and the #588 and #599 paragraphs);
  - `diff/standings.ts` (`classScreenMiss`, `startingSlot`);
  - `state.ts` (the `overtakes`, `trackLength` and `startGrid` slices), `state-slices.test.ts` and `state-slices.baseline.test-support.ts` (the `Overtakes` pin, `lastFrozenPositions`, `overtakes.ts` out of the whole-state list);
  - `translator.ts` (`handleOrderSteps` runs the start-grid step and hands the freeze sets, the pace-car index, the order source and the view; `resolveTrackLengthMeters` writes its slice; `TRANSLATOR_REPORTER_MAX_KEYS` for the new step id);
  - the tests below;
  - `CLAUDE.md` (the standings bullet: overtakes takes the projection and the class screen, and `startingSlot`; a bullet for the start-grid step and its view).
- `@iracedeck/event-bus`: the `overtake.completed` and `overtake.lost` docs (decision 10).
- `@iracedeck/scenario-harness`: one shortcut (Testing).
- Rules:
  - `race-positions.md`:
    - the "Consume, don't recompute" rule (line 30): `resolveStartingGridSlots` is for the race-start brief and the Session Info display only, and the start-grid step is the one sanctioned presence-filtered snapshot of the grid;
    - the pre-green note (line 53): `diffOvertakes` arms its seed on a grid-source tick and seeds from the recorded start grid, not from the pre-green order or the qualifying slot;
    - the source choice paragraph: `race-order.ts` returns its source with the order;
    - "Current consumers" gains overtake detection (the projection, the class neighbour for the gate, the retirement screen) and the start-grid step.
  - `race-engineer-callout-examples.md`:
    - the #588, #599 and #603 entries lose their `PlayerCarClassPosition` and single-class-only statements;
    - the #597 and #599 entries say the grid seed is race-start only and comes from the recorded start grid;
    - a #1758 entry records the pattern: an official counter that refreshes on its own schedule is never a detection signal; detect on the projection the readout speaks, from the same order; and a fact two features need gets one reader.
- `changelog.d/`, two `Bug Fixes` fragments:
  - `1758-multi-class-overtake-timing.md`: "In a multi-class race the Race Engineer now calls a class pass, or a lost class place, when it happens rather than at your next crossing of the line, and no longer says "Nice pass" when a class rival retires."
  - `1758-grid-seed-phantom-calls.md`: "The Race Engineer no longer says "Nice pass" just after the green for a grid place left empty by a driver who never started or who started from the pit lane, and no longer announces a position change measured from your starting grid slot after a pit stop, a tow or joining a race mid-way."
- Website: none. The overtake section already describes the 3 s hold and the 10 m check with no multi-class exception, and says nothing about calls waiting for the line. This change makes the page true for multi-class too.
- Not affected: the Architecture page (no package or seam changes) and the payload types.

## Out of scope

- #943's crossings, cause classifier and burst, and #1756's stop window. Both build on this issue.
- #623's start review itself. It reads the start-grid view and `classScreenMiss` from here.
- `lap.completed`'s class position, which is the standings-first `ResultsPositions` read, a different event with its own contract.
- `getLivePosition`'s derive-else-official fallback.
- **The race-start brief's grid slot, a named follow-up** to be proposed through `file-issue`: "The race-start brief counts grid places only from cars present when it speaks". The brief speaks before the green from `resolveStartingGridSlots`, which counts no-shows. Its rule is presence at the moment it speaks, and once the start-grid step exists it can read that from the view.
- The canonical pre-green order keeping cars that are not in the world (#974's deliberate choice), and with it the pre-green Session Info position.
- What `isRetirementGain` counts beyond the class screen.
- Moving the projection, the class screen, the start-grid rule or the overtake state machine to a sim-neutral package (#714).

## Testing

**Unit, `overtakes.test.ts`.** The `tick` helper gains a `CarIdxClass` array. Every multi-class case is rebuilt from a real class composition of the order instead of a free `PlayerCarClassPosition`:

- **#588:**
  - other-class cars passing, pitting and lapping the player move overall and publish nothing;
  - a class gain and a class loss with overall unchanged publish, with `classPosition` equal to `classPositionFromOrder` of the tick;
  - `isLeader` stays overall.
- **Lag:**
  - a same-class pass held 3 s publishes on the hold, while `PlayerCarClassPosition` stays stale throughout;
  - `PlayerCarClassPosition` jumping with the order unchanged publishes nothing;
  - four class gains in one lap each publish.
- **Gap gate:**
  - a class gain held with the class neighbour within 10 m waits, then publishes once the gap opens;
  - an other-class car within 10 m does not hold it;
  - the pace car is never the neighbour.
- **#597:** a class round trip P3 → P2 → P3 is silent.
- **#599, seed:**
  - the starting slot seeds the class baseline at the race start in multi-class, and the overall baseline in single-class;
  - with a no-show ahead of the player (out of the world on the last grid tick), the player's first ranked position after the green, one better than the qualifying slot, publishes nothing, in single-class and in class space;
  - the same with a pit-lane starter ahead (in the world, `InPitStall`);
  - a starter that stalls on the grid and is passed after the green still publishes the gain;
  - a pre-green tick whose order source is `"live"` (grid unresolvable) arms nothing, and the seed is live;
  - leaving pit road, a replay-wipe re-seed and a mid-race connect, each within 1–3 places of the grid slot, publish nothing and seed live;
  - a pit-lane start by the player seeds live.
- **Space:**
  - a multi-class tick without `CarIdxClass` publishes nothing and moves no baseline;
  - `isMultiClass` going `null` → `true` mid-race re-seeds silently and drops a pending change.
- **#603:**
  - a same-class car ahead freezing and its anchor being passed flags `fromRetirement` in multi-class;
  - an other-class frozen car ahead does not;
  - a frozen pace car ahead in single-class does not.

The existing single-class cases stay green unchanged. That is the positive control that the single-class path did not move. Count them before and after, so a green run is not mistaken for the same tests running.

**Unit, elsewhere:**

- **`race-order.test.ts`:** the source is `"grid"` on a pre-green race tick with a resolvable grid, `"live"` pre-green when it is not, `"replay"` with readings, and `"live"` otherwise.
- **`start-grid.test.ts`:**
  - the starter rule over every case: ranked, `carInWorld`, `isRacingSurface` and not the pace car each excluding on its own;
  - the last grid tick's record wins;
  - a non-grid tick keeps the record and returns its view;
  - `null` before any grid tick;
  - a throw hands `null`;
  - the slice is gone after the replay wipe.
- **`standings.test.ts`:**
  - `classScreenMiss` on both of its misses and its pass, with `resolveStanding`'s existing cases green;
  - `startingSlot` overall and class with non-starters ahead, behind and of another class, `null` for a non-starting player.
- **Slice guard:** passes with the `Overtakes` pin removed, `lastFrozenPositions` out of the running-order pin and `overtakes.ts` off the whole-state list.
- **`translator.test.ts`:**
  - one case drives a multi-class race through `handleTick` and asserts that `overtake.completed` publishes on the hold after the canonical crossing, with `classPosition` equal to `getLivePosition().classPosition` on that tick, so payload and readout agree;
  - one case drives a race start with a no-show on the grid and asserts silence after the green.

**Recorded capture.** None exists yet (Sim facts). Once Niklas records one, it is cut into `diff/__fixtures__/` and replayed through the translator. The replay asserts that each same-class pass publishes within hold-plus-gate of its canonical crossing, and that no other-class movement publishes. The fixture README records when `PlayerCarClassPosition` moved against the order, which settles the fact above. This does not block the merge.

**Scenario harness.** Add a shortcut "Gained in class — retirement (readout only)" with `isMultiClass: true`, `classPosition`, `previousClassPosition` and `fromRetirement: true`. It is the newly reachable payload. The button checks the payload (the class fields and `fromRetirement`) and that no "Nice pass" plays. Its position readout is silent in the harness, like its single-class sibling "Gained — retirement (readout only)": the readout speaks `getLivePosition()`, the harness has no canonical order, and it has no multi-class session preset. The class readout's audio path does not change in #1758, and the multi-class AI race in the manual test covers it live. An audible multi-class preset for the harness is a separate proposed issue. The other overtake shortcuts are unchanged, since the shape is. (Amended during implementation; the first version said the button must play the class readout.)

**Review.** The diff spans a published contract's meaning (the catalog), so the review is `xhigh`. It also changes a state machine (the seed latch, the start-grid record, the space re-initialisation), so the second read applies.

**Manual, Niklas:**

- **Single-class AI race:** nothing changes, except that a stop which rejoins within three places of the grid slot no longer brings an unexplained position call 3 s after the pit exit.
- **Multi-class AI race:**
  - a same-class pass mid-lap brings "Nice pass" and the class readout within about 3 s, not at the next line crossing;
  - being lapped by a faster class brings nothing;
  - a class pass that stays side by side is not called until the cars separate.
- **Not staged by hand:**
  - a no-show cannot be staged offline; the unit and translator cases cover it, and a race where it happens online is the confirming capture;
  - the class retirement case; the harness shortcut covers its audio.
