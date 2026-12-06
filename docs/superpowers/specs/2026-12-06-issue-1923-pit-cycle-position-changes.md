> **Issue:** [#1923](https://github.com/iracedeck/iracedeck/issues/1923) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Position changes around pit stops (epic)

## Goal

Two Race Engineer lines tell the driver how a pit cycle moved them:

- **#943:** after passing cars that were in the pits, one line, "We gained positions by passing pitted cars. We're currently P6.", instead of a "Nice pass." for each car sitting in its box.
- **#1756:** about ten seconds after rejoining from their own stop, "We lost positions during the pit. We're currently P8."

**What users get.** The engineer stops congratulating passes on cars that were parked, and says what a stop cost once the order has settled. Today the first is wrong news and the second is silence until the next lap readout.

**What we get.** One reader for where each car is relative to the pit lane, used by both callouts and by the readers that today carry private copies of the same test. The two callouts then cannot disagree about whether a car was in the pits, and #1728's fix for tracks whose racing line clips the pit approach has one place to land.

Both callouts keep their own specs (`2026-11-22-issue-943-pitted-car-gains.md`, `2026-11-22-issue-1756-pit-stop-losses.md`). This spec decides what they share, who builds it, and the order. Where it moves a piece from one of them, *What moves out of the callout specs* says so; everything else in them stands.

## Work Items

| Work Item | Kind | Concern | Changelog fragment |
| --- | --- | --- | --- |
| **WI 1: one reader for a car's pit-lane place** (to be filed) | groundwork | the pit-lane fact for every car, and the tracker that carries it across blinks | none |
| **#943: gained on pitted cars** | complete slice | the overtake diff's crossing causes, the burst, `position.pittedCarsPassed` and its line | its own, `Features` |
| **#1756: places lost in the pit stop** | complete slice | the stop window, the hold, `position.pitStopSettled` and its line | its own, `Features` |

**No flag.** Each callout is finished and useful on its own, and WI 1 changes nothing a user can hear. Each callout makes its own part visible.

### Order

1. **WI 1 first.** Both callouts build on its interface.
2. **#943 and #1756 in parallel** once WI 1 has merged. Neither waits on the other: the one interface between them (*The hold*, below) is settled here, and each is complete without the other.

## WI 1: one reader for a car's pit-lane place

### The problem it removes

The question "is this car in the pit lane?" is answered from `CarIdxTrackSurface` in five places, each with its own copy of `surface === InPitStall || surface === AproachingPits`: `isPitSurface` in `diff/opponent-flags.ts` and in `diff/track-gaps.ts`, the #697 release gate in `diff/race-finish.ts` (`updatePositionTracking`), the pace car's test in `diff/pace-laps.ts` and the leader's in `leader-finish.ts`. A sixth reader, `diff/opponent-pit.ts`, keeps the per-car last in-world surface (`opponentPitLastSurface`) so a car blinking `NotInWorld` in the pit lane still reads as in it (#1212). #943 needs exactly that baseline for its crossing classifier, and #1756 needs the player's own pit-lane test. Built inside the callouts, that would be a seventh copy and a second baseline of one per-car fact, which #943's own spec rejects.

### What it builds

The facts live in `@iracedeck/sim-events-iracing`: they read iRacing's `CarIdxTrackSurface` and player scalars, so they stay in iRacing's layer, and a second sim states its own. The catalog reads the player's through the sim seam (item 2).

**1. The surface fact.** `isPitLaneSurface(surface: unknown): boolean` joins `isRacingSurface` in `diff/track-surface.ts`: `InPitStall` or `AproachingPits`. The five copies above move onto it. Each is the same predicate, so none of them answers differently on any tick.

**2. The player's pit-lane test, one rule on both sides of the sim seam.** `playerInPitLane(telemetry): boolean`, also in `diff/track-surface.ts`: `OnPitRoad` is true, or `PlayerTrackSurface` passes `isPitLaneSurface`. Either read alone is enough, because the approach lane reads `AproachingPits` before `OnPitRoad` turns true at the speed line. It is the pit-lane counterpart of the stall visit's `isDrivingOnCircuit`, and the two deliberately disagree on the approach lane (#1756 decision 1 gives the reason; the helper's doc says it). #1756's stop window is its first translator reader.

The catalog states the same rule today over raw `TrkLoc`: `playerOnPitRoadOrOutOfCar` (`audio-scenarios`, `position-readout.ts`) is `IsOnTrack` false, or `OnPitRoad`, or a `PlayerTrackSurface` of `NotInWorld`, `InPitStall` or `AproachingPits`. Its pit-lane half moves onto the translator's rule through the sim seam, the route #1742 decision 8 takes for `isPlayerInPitStall` and #1702 took for `isPlayerFinalLapStarted`:

- the translator exports `getPlayerInPitLane(): boolean | null`, which is `playerInPitLane` over its latest telemetry, `null` before the translator starts or before its first tick;
- `SimRuntime` (`race-engineer-wiring`) gains `isPlayerInPitLane(): boolean | null`, with its getter in `createIracingSimRuntime()` and the member pinned by `sim-runtime.test.ts`' type test;
- `PitCrewDeps` gains `getPlayerInPitLane`, whose `DEFAULT_DEPS` entry answers `null`, filled by `buildPitCrewDeps` from the member, and handed to the family deps whose contracts call the predicate (caution, position, position readout, race status);
- `playerOnPitRoadOrOutOfCar(telemetry, inPitLane)` keeps only its out-of-car half (`IsOnTrack` false, or `PlayerTrackSurface` `NotInWorld`) and takes the pit-lane half as the dependency's answer, `=== true` meaning in the pit lane. Its six call sites (`caution.ts`, `position-readout.ts` three times, `position.ts`, `race-status.ts`) pass `getPlayerInPitLane()`.

The answer is the same on every tick: the getter reads the telemetry the translator last processed, which is the tick `getLatestTelemetry` returns. A `null` reads as not in the pit lane, which is what missing telemetry gives the predicate today, so a harness or test without a translator keeps speaking. #1742 adds its stall getter by the same route to the same three files (`translator.ts`'s getters, `sim-runtime.ts`, `pit-crew-deps.ts`); the second of the two to merge rebases.

**3. The pit-place tracker.** A new module, `diff/car-pit-place.ts`, with a slice and a step:

```typescript
/** Where a car is relative to the pit lane, read from `CarIdxTrackSurface` alone. */
export type CarPitPlace = "circuit" | "pitLane" | "stall";

/**
 * Every car's pit-lane place on one tick, valid for that tick only (the
 * `CarProgressTick` and start-grid view precedent). Indexed by car index over
 * the `CarIdxTrackSurface` array.
 */
export type CarPitPlaceTick = {
  /**
   * The car's place on this tick's surface: `OnTrack` / `OffTrack` →
   * "circuit", `AproachingPits` → "pitLane", `InPitStall` → "stall". `null`
   * when the car is not in the world this tick (`NotInWorld`) or its surface
   * could not be read.
   */
  readonly current: readonly (CarPitPlace | null)[];
  /**
   * The car's last in-world place before this tick. A `NotInWorld` tick never
   * overwrites it; an unreadable surface clears it to `null`, as opponent-pit's
   * baseline loses it today. `null` when the car has not been seen in the
   * world since the tracker seeded.
   */
  readonly previous: readonly (CarPitPlace | null)[];
};

/** Where the car was last seen in the world, this tick included: `current` when in the world, else `previous`. */
export function lastSeenPitPlace(view: CarPitPlaceTick, carIdx: number): CarPitPlace | null;

/** Whether the car drove into the pit lane on this tick: from the circuit, to the pit lane, in the world. */
export function enteredPitLane(view: CarPitPlaceTick, carIdx: number): boolean;
```

- **Two slices; the flat opponent-pit cluster goes whole (the #1588 rule).** The cluster is not split three ways:
  - `carPitPlace: CarPitPlaceState`, the tracker's own: the per-car last in-world place and the seeded flag, taking over `opponentPitLastSurface` and `opponentPitInitialized`. At the replay wipe it re-seeds, as those two fields do today: replay-timeline surfaces are meaningless.
  - `opponentPit: OpponentPitState`, the diff's own: the per-car cooldowns, the recent entries, the aggregate flag and the pending-edge list below. `wipeStateForReplay` keeps it through `resetOpponentPitForReplay`, which replaces the three kept keys there today: the window, the aggregate flag and the cooldowns survive a glance (#622's reason), and the pending-edge list goes, since the tracker it pairs with re-seeds.
  - `diffOpponentPit` takes its slice, with the view and every other family's fact as values, so `opponent-pit.ts` leaves `WHOLE_STATE_DIFF_MODULES` and `FROZEN_WHOLE_STATE_DIFF_MODULES`, and the "Opponent pit entries (issue #622)" pin leaves `LEGACY_FLAT_MEMBERS` and `FROZEN_FLAT_MEMBERS` (`state-slices.test.ts` and its baseline), all in the same change.
- **The step.** `stepCarPitPlaces` runs as `steps.fallbackValue("stepCarPitPlaces", null, …)` in `handleOrderSteps`, directly before `diffOpponentPit`, and returns the view. It advances on every tick it runs, gated or not, as the opponent-pit baseline does today. On its first tick it seeds and returns `null`, so no edge is read off an unseeded baseline. It writes its baseline last, so a throw hands on `null` and leaves the baseline for the next tick, which then sees the edge.
- **Why there, and not at the head of the live steps.** It needs no order, but its readers are all order consumers. Beside them, a tick on which the order threw is skipped by the tracker and its readers alike, so an edge on that tick is seen on the next one, exactly as opponent-pit's own baseline behaves today. Run earlier, the baseline would advance on a tick its readers never saw, and that edge would be lost.
- **opponent-pit reads the view.** Its arrival test becomes `enteredPitLane(view, i)` in place of its own baseline. One thing it keeps of its own: today a car whose unit threw is re-detected on the next tick because the baseline skips it. With a shared baseline that has already advanced, opponent-pit keeps a pending-edge list of the cars whose unit threw on an entry tick and re-evaluates them on the next tick against the edge they had. A `null` view (the step threw, or the seed tick) is a tick with no arrivals, which is what a throw in its own baseline gives today.
- **Who the tracker is for.** Every car slot in the array, the player's and the pace car's included; the consumers screen those themselves, as today. Asking about the player, a consumer uses `playerInPitLane`, which reads the player's own scalars. The view's `stall` is the surface only: for the player's stall the reader is #1742's `isPlayerInPitStall`, and rival cars have no stall flag.

### What it changes for users

Nothing. Every moved reader asks the same predicate, the catalog's predicate gives the same answer on every tick, and opponent-pit's arrivals are the same edges on the same ticks, the throw-retry and the replay keep included. That is what makes it groundwork, and its tests prove it.

### Its tests

- `isPitLaneSurface` over every `TrkLoc` and a non-number; `playerInPitLane` true on `OnPitRoad`, `AproachingPits` and `InPitStall` alone, false on the circuit, `NotInWorld` and missing fields.
- The tracker: the seed tick returns `null`; `current` maps each surface; a `NotInWorld` tick leaves `previous` at the last in-world place and `lastSeenPitPlace` reports it; an unreadable surface reads `null` in `current` and clears `previous` on the next tick; a throw hands on `null` and the next tick sees the edge; the replay wipe re-seeds; `enteredPitLane` true for circuit → pit lane only, never for stall → pit lane (#1212) or for a car placed in its stall.
- opponent-pit: its existing suite green unchanged, counted before and after; plus a throw in one car's unit is announced on the next tick through the pending-edge list, with the positive control that drops the list and loses the call.
- The five moved readers: their existing suites green unchanged.
- The replay wipe: `resetOpponentPitForReplay` keeps the window, the aggregate flag and the cooldowns, and drops the pending-edge list; a glance mid-pit-train still re-announces nobody the aggregate covered.
- The seam: `getPlayerInPitLane` answers `null` before the first tick and `playerInPitLane` after it; `sim-runtime.test.ts`' type test pins the member; `buildPitCrewDeps` fills the key; `playerOnPitRoadOrOutOfCar` refuses on the dependency's `true` and on its out-of-car half, and admits on `false` and `null`, with fixture telemetry that reads the pit lane while the dependency answers `false` (proving the raw read is gone). The six contracts' existing suites stay green, counted before and after.
- `tick-steps.source.test.ts` and `TRANSLATOR_REPORTER_MAX_KEYS` with the new step id (it publishes nothing, so it has no `TICK_ORDER` row; `tick-order.test.ts` is #943's and #1756's); `state-slices.test.ts` and its baseline with the two slices, the pin gone and `opponent-pit.ts` off the whole-state lists.
- `qa` verifies it as groundwork (no hand test): the gates, the counts above, and a replay of the Spa capture (`pit-lane-landmarks-spa-20261109.json`) through the translator showing the same `opponentPit.entered` events before and after.

## The interfaces between the Work Items

### WI 1 → #943

`classifyCrossing` takes the tick's `CarPitPlaceTick`: a crossing is `pit` when `lastSeenPitPlace(view, c)` is `"pitLane"` or `"stall"` and the car is not frozen (#943 decision 1, unchanged in substance; it reads the view instead of the surface). `handleOrderSteps` hands the view to `diffOvertakes` in its values bag. With a `null` view no crossing is `pit`, so a throw falls back to today's behaviour: the gain is an ordinary pass.

### WI 1 → #1756

`playerInPitLane` is the stop window's test of the player in the pit lane (#1756 decision 1). #1756 needs nothing else from WI 1.

### The hold: #1756 → #943

The only interface between the two callouts. Settled here so neither waits for the other:

- **#1756 owns it.** `diffPitStopPosition` returns `heldForPitStop`, and `diffOvertakes` takes it as a `heldForPitStop: boolean` member of its values bag (#1756 decision 6). While it is true, `diffOvertakes` takes the path it takes on pit road today: it resets and returns.
- **#943 drops its state on that path.** The pending crossing lists and an open burst are dropped by the pit-road reset itself (#943 decision 4), not by a separate test of the hold. The hold then drops them without #943 knowing it exists.
- **Whichever merges second adds the cross test**: an open pitted-cars burst is dropped silently on the tick `heldForPitStop` turns true, and nothing is published for it. If #943 merges first, #1756 adds it; if #1756 merges first, #943 does. Before both are in, the `OnPitRoad` reset alone covers the pit lane, which #943's spec already accepts.
- **The values bag** gains members from both (#943: the landmark pair and the pit-place view; #1756: `heldForPitStop`). That is a textual conflict for the second to rebase, not a design one.

### Shared by both callouts, already settled elsewhere

- **The event fields.** `position.pittedCarsPassed`, `position.pitStopSettled` and #623's `position.startSettled` name the position before the change the way the catalog already does in `position.changed`, `overtake.completed` and `overtake.lost`: `previousPosition`, `position`, `previousClassPosition?`, `classPosition?`, `isMultiClass?`. A second spelling of one fact in a published contract could only be undone by a migration. The #943 and #1756 specs drafted `positionBefore` / `classPositionBefore` and are amended (*What moves out of the callout specs*); #623 amends its own. The event-catalog review at `xhigh` holds all three to it.
- **The window.** Both lines stamp #1861's numbered position window (merged) with `window: () => "stamp"`, and both end on `POSITION_READOUT_ENDS_ON`. Neither builds any of it.
- **Files both touch additively**: `event-catalog.ts`, `translator.ts` (`handleOrderSteps`), `state.ts`, `tick-order.test.ts`, `ends-on-order.test.ts`, the scenario harness's `event-names.ts`, the Race Engineer callouts page (different sections), `race-positions.md` and `race-engineer-callout-examples.md`. Each adds its own entries; the second to merge rebases.

## What moves out of the callout specs

Both specs are pre-ship, so this is an amendment, not a supersession; each gets a one-line pointer here.

- **#943 decision 8**: `isPitLaneSurface`, the shared surface tracker (`trackCarSurfaces`, the `carSurface` slice, the `CarSurfaceTick` view) and opponent-pit's move onto it, with its pending-edge list, are WI 1's, under the names above. #943 keeps the `pitCycle` slice and reads the view. Its *Out of scope* line "moving the other copies onto `isPitLaneSurface` (#1742)" is WI 1's work instead; #1742's spec does not take it.
- **#943 *Testing***: the tracker and opponent-pit cases move to WI 1. The `classifyCrossing` cases stay, reading a view.
- **#1756 decision 1**: `playerInPitLane` and `isPitLaneSurface` are WI 1's. #1756's affected artifacts lose `diff/track-surface.ts`.
- **Both**: the `heldForPitStop` cross test follows *The hold* above rather than "whichever lands second wires it".
- **Both events' fields**: `positionBefore` / `classPositionBefore` become `previousPosition` / `previousClassPosition` (#943 decision 5, #1756 decision 7), per *The event fields*.
- **#1728's spec** (not a callout of this epic): its decision 6 bullet "The opponent cluster becomes a slice" goes, since WI 1 makes that slice; #1728 adds its per-car episodes to `opponentPit` or, better, to the tracker (*Who else this meets*).

## Who else this meets

- **#1742 (one reader per fact; its own epic).** Disjoint facts. #1742 owns race progress at the line and the player's "in the pit stall" (`isPlayerInPitStall`, `iracing-sdk`); WI 1 owns the pit-lane place from `CarIdxTrackSurface` and the player's pit-lane test. WI 1 does not read `PlayerCarInPitStall`, and the view's `stall` is never the player's stall answer. Three files carry edits from both: `opponent-pit.ts` (#1742: its in-world screen reads the line readings; WI 1: its arrival edge reads the view), `opponent-flags.ts` (#1742: `isPlayerInPits` and `assessCar`; WI 1: `isPitSurface` goes) and `race-finish.ts` (#1742: the freeze reads the readings; WI 1: the release gate's predicate). The hunks are apart, so neither waits; the second to merge rebases. The tracker's "in the world" is the surface alone, which decides only which surface to keep, never a car's rank; #1742 decision 4's "a reading and a surface" stays the freeze's rule.
- **#1728 (3.12.0, pit entry on the racing line).** At a track whose racing line clips the approach zone (Oran Park), a car on the racing line reads `AproachingPits` for a moment. Until #1728 lands, the view reports that car as `"pitLane"` on those ticks, so a pass on it there would read as a `pit` crossing and be counted into a pitted-cars burst instead of a "Nice pass.". Accepted for this epic: the window is the clip's few tens of metres, at a handful of tracks. #1728's spec plans its per-car approach episodes in an `opponentPit` slice; once WI 1 has made that slice, the confirm rule belongs in the tracker instead, so the view's `"pitLane"` means a confirmed pit lane for every reader at once. The amendment to #1728's spec that drops its own slice bullet is drafted with this one; where its episodes go is #1728's to decide when it is picked up.
- **#942 (pull-away call).** Takes the passed car and its cause from `diffOvertakes`' returned crossings (#943 decision 10); unchanged.

## Out of scope

- `CarIdxOnPitRoad` in `diff/gaps.ts` (`neighborSuppressed`), the one remaining reader of a rival's pit state from that flag. Moving it onto the view changes which gap calls play, so it is user-facing and not groundwork; it is proposed as its own bug.
- `isPlayerInPits` in `opponent-flags.ts`: a different fact about the player (in the stall by flag, or on a pit surface with the player's `CarIdxTrackSurface` standing in), left as it is; #1742 changes it. The out-of-car half of the catalog's `playerOnPitRoadOrOutOfCar` also stays in the catalog.
- `pit-lane-landmarks.ts`, which reads raw surfaces and `CarIdxOnPitRoad` on purpose for its edges, and `pit-status.ts`, which reads the player's surface for an overshooting car.
- #1728's confirm rule, and any change to which cars `opponentPit.entered` announces.
- Moving the pit-lane fact to a sim-neutral package (#714).
- Everything each callout spec lists as out of scope.

## Testing

- **WI 1** as above: unit tests, unchanged suites counted before and after, and `qa`'s Spa replay. No hand test.
- **#943 and #1756** as their specs say, each with its own Test Sheet card for Niklas.
- **The two together.** The second callout to merge puts one more step in its manual-test script: in the same AI race, stay out while other cars pit and hear the pitted-cars line, then pit and lose places and hear the stop line, with no pitted-cars line and no overtake line for the stop. Its unit cross test is *The hold*'s.
- **The epic's own check** (#1920's end-to-end check of the model): WI 1 filed as a sub-issue with its Type, no fragment from WI 1, and one fragment each from #943 and #1756.
