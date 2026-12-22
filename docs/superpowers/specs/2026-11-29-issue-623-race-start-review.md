> **Issue:** [#623](https://github.com/iracedeck/iracedeck/issues/623) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# How the race start went

## Context

The race-start brief (#568) tells the driver their grid slot before the green, and the overtake family (#574) calls individual passes after it. Nothing says how the start went as a whole once the opening shuffle has settled. The issue asks for one graded line part-way round the first lap, with the grade taken from places gained or lost against the grid, critical but encouraging when it went badly, and a laps-to-recover tail on a poor start in a lap-limited race.

The issue's technical section predates most of the catalog's current shape (#1064–#1066 scripts, #1185 queue, #1349 wiring, #1350 opt-in registry, #1722 pit-road silence), so this spec decides the design afresh and the issue's pointers are read as intent, not as a route. Two of its pointers do not hold and shape the decisions below:

- `resolveStartingGridPosition` reads `QualifyResultsInfo` alone, so it neither detects a pit-lane start nor a late join (both drivers still have a qualifying row), and it counts every listed car, including one that never took the start. Against a live order in which such a car has no rank, a driver who passed nobody reads as having gained a place for each no-show ahead of them. #1758 replaces that baseline for the whole project (below).
- `Lap === 1` with a `LapDistPct` band does not name the first racing lap reliably: `CarIdxLapCompleted` moves at S/F crossings during a rolling formation too (`race-positions.md`, #974), and the grid's position relative to the line differs per track.

### Dependencies

All three are hard dependencies, and all three have merged to `master` (#1722 in 3.10.0, #1758 as `625b1f17b`, #1861 as `b51d7a6a5`), with the names below as this spec uses them: `stepStartGrid` and `StartGridView` in `diff/start-grid.ts`, `startingSlot` and `classScreenMiss` in `diff/standings.ts`, and the start-grid step running ahead of `diffOvertakes` in `handleOrderSteps`.

- **#1722** (merged in 3.10.0). This spec uses its predicate `playerOnPitRoadOrOutOfCar`, its gate builder `buildPositionReadoutSpeakGate` and its end `POSITION_READOUT_ENDS_ON` (`pitLane.entered`).
- **#1758** (spec: `docs/superpowers/specs/2026-11-29-issue-1758-overtakes-canonical-class-position.md`). It owns the start grid for the whole project, and this spec consumes it rather than keeping a second copy:
  - `calculateCanonicalRacePositions` (`race-order.ts`) returns the order together with its source, `"grid" | "replay" | "live"`; `canonicalOrderMemo` stores it beside the positions, and `handleOrderSteps` hands the order source on as a value (its decision 7);
  - the start-grid step (`diff/start-grid.ts`, owning the `startGrid` slice) runs in `handleOrderSteps` before `diffOvertakes` as `steps.fallbackValue(…, null)`. On each tick whose order source is `"grid"` it keeps that frozen order and the starter set, by the starter rule this spec first drafted (decision 1), the last grid tick's record winning. It returns the start-grid view, a read-only view of that record, on every tick: `null` before any grid tick (and when the step threw), valid for that tick only and never kept by a consumer (decisions 7 and 9);
  - `startingSlot(view, carClasses, playerCarIdx)` in `diff/standings.ts` returns `{ overall, class } | null`, the player's starting slot counted among the starters, `null` when the player is not a starter or there is no view (decision 7);
  - `classScreenMiss(telemetry.CarIdxClass, playerCarIdx, carIdx, isMultiClass)` in `diff/standings.ts` is the class screen, shared with `resolveStanding` (decision 8);
  - its decision 7 moves the overtake diff's grid seed off `resolveStartingGridPosition` onto `startingSlot`, which fixes the no-show phantom gain at the green.
- **#1861, the position-window issue.** The shared position window's redesign, first written as decision 7 of the #943 spec (`2026-11-22-issue-943-pitted-car-gains.md`), is an issue of its own (filed 2026-11-30), ordered before #943, #1756 and this one. This spec uses what it delivers: the window records the number it covers, and `buildPositionReadoutSpeakGate` takes `window: (ctx) => "claim" | "stamp" | "none"`. Nothing of it is built here.

## The epic and its Work Items

#623 is an epic (#1920): the work crosses two seams, the translator's bus catalog and the audio catalog, and the first of them is a published contract a later consumer can read without the callout. This section is the epic's part of the spec; the numbered decisions below are the design each Work Item builds, and neither Work Item needs a spec of its own.

**Goal.** Once the opening shuffle has settled, the driver hears one line that grades the start against the grid and says where they are now, encouraging when it went badly.

**What users get.** A "Start review" callout under the Race heading, on by default. **What we get.** A translator fact, `position.startSettled`, that says when a start has settled and how many places the player made among the cars that took it, ready for any later consumer (a start statistic on a key, a second sim's translator publishing the same event) without touching the callout.

### Work Items

| WI | Kind | Concern | Decisions it builds | Hand test | Fragment |
|---|---|---|---|---|---|
| 1. The start-settled event in the translator | Groundwork | The seam: `position.startSettled` in the bus catalog and the diff that publishes it | 1–6, 9 (the translator's half) | None: agents verify it (unit tests, the scenario harness template, the replay fixture once the capture exists) | None |
| 2. The start review callout | Complete slice | The surface: the contract, vocabulary, clips, opt-in, harness shortcuts and docs | 7, 8, 9 (the audio half), 10 | Niklas, once, on its own card | The feature's one `Features` fragment |

**WI 1 is the interface, and it is a contract** (`#1920` rule 2). Its payload carries facts only: places net of the starters of the player's class, the starting and current slots, the multi-class flag, and the laps the race will run after this one when that is known. The grading bands, the 20-lap tail cap, the position-window stamp and every word are WI 2's, so a consumer that wants a different verdict, or none, reads the same event. The type in decision 5 is the settled shape; WI 1 lands it in `@iracedeck/event-bus` with its doc comment and is reviewed at `xhigh` for it. Nothing a user sees changes when WI 1 merges: no contract consumes the event yet, its only outputs are the bus event, two log lines and a Telemetry Snapshot slice, so `master` stays releasable.

**WI 2 makes the feature visible.** It is a complete slice: when it merges the callout is finished and on, so there is **no flag** and no clean-up Work Item.

### Order

WI 1 first, WI 2 after it. WI 2 consumes the event type WI 1 adds to the catalog, so its code waits for WI 1 to merge; settling the interface here is what lets it start the moment WI 1 lands rather than after a round of review. WI 2's long-lead step, Niklas's approval of the clip text (decision 8) and the clips themselves, touches only `@iracedeck/audio-assets` and needs nothing from WI 1, so its lead may be started before WI 1 merges to take the text through `audio-text` and the review page, and holds its code until the PO says WI 1 has merged.

Neither waits on a release: WI 2 moves both packs' `minPluginVersion` to the release that ships the new vocabulary (decision 8), so a pack carrying the line is never installed by a plugin that cannot speak it, and WI 1 adds nothing a pack reads.

## Decisions

### 1. The grid baseline is #1758's start-grid view

The start-settled diff reads the baseline from #1758's start-grid view: the canonical order of the last tick whose order source was `"grid"`, and the starter set read on that same tick. It never reads `resolveStartingGridPosition`, never parses `QualifyResultsInfo`, and keeps no grid of its own (`race-positions.md`: consume, don't recompute).

The starter rule is #1758's, as this spec proposed it: a car is a starter when it is ranked on the grid, is in the world (`carInWorld`), is on the circuit (`isRacingSurface`, so neither `InPitStall` nor `AproachingPits`) and is not the pace car. The diff arms only when `startingSlot(view, telemetry.CarIdxClass, playerCarIdx)` is not `null`, that is when the player is a starter, and when on the green tick itself the player is in the car and off pit road (`IsOnTrack`, not `OnPitRoad`), a check of the diff's own.

The edges the issue lists as skips fall out of that without a rule each:

- **Joined late, or a plugin started after the green**: no grid tick was seen, so the view is `null` and the diff never arms.
- **Pit-lane start**: the player sat in the pit lane on the last grid tick, so they are not a starter.
- **In the garage at the green**: not in the world, so not a starter. **Spectating a teammate's stint**: not in the car on the green tick.
- **No start grid at all** (session data without `QualifyResultsInfo`, or a heat race, decision 9): the order source was never `"grid"`, so the view is `null`. An offline race with no qualifying session is not such a case: iRacing still lists the whole field's grid in `QualifyResultsInfo`.

### 2. The trigger is distance driven since the green, not the lap counter

The diff arms on the green edge, the first tick on which `isPreGreen` stops holding in a race (the same edge for standing and rolling starts, #647), when the start-grid view says the player started. Arming needs this diff's own slice to have seen that edge. From the green tick on, the diff accrues the player's forward `LapDistPct` travel, folding the S/F wrap the way `diff/pace-laps.ts` does, and fires once the accrued distance reaches `START_SETTLED_LAP_FRACTION`, **0.65** of a lap. That is the middle of the issue's 60–75 % band, measured from the green rather than from the line: a car at the back of a rolling field or a standing grid behind the line reaches it a little earlier in lap-counter terms, which costs nothing, and the rule needs no assumption about where the grid sits relative to S/F or how `LapCompleted` moves through a formation.

The settle is latched per start: it is published at most once, and once abandoned nothing is published for that start. It is **abandoned** on any tick between the green and the fire point on which the measurement stops being valid:

- the player enters pit road or leaves the car (`OnPitRoad`, `IsOnTrack` false, `NotInWorld`), which covers a lap-one tow or reset;
- the accrued distance jumps by more than 0.05 lap in one tick (the #603 teleport bound), a reset the surface reads missed;
- the race is post-race (`isPostRace`), for a one-lap race whose leader finishes first.

A full-course caution is **not** a reason to abandon. Whether a start verdict should be heard over a caution is speech policy, and policy belongs to the consumer (#1920 rule 2): the event says the start settled whatever the flag, and WI 2's contract refuses it under a caution at fire and at speak time (decision 7). A consumer that counts starts, rather than speaks about them, wants the settle under a caution too.

A pre-green tick after the green (an admin restart of the same session) resets this slice to waiting, and the next green edge arms it again against the grid #1758's step keeps for that start: a new start is a new settle. A session change and a disconnect recreate the state. The replay wipe wipes this slice whole; since arming needs the slice to have seen the green edge, a replay glance on lap one means no event rather than one measured against a broken accrual, whatever the start-grid view's own lifetime is.

### 3. The net is counted car by car among the starters of the player's class

At the fire point the diff compares two canonical orders: the grid side is `starterOrder(view)` (`diff/standings.ts`), the start grid restricted to its starters, and the live side is this tick's canonical order. For every car `c` that is not the player, that `classScreenMiss(telemetry.CarIdxClass, playerCarIdx, c, isMultiClass)` lets through on this tick, and that is ranked in both orders (a non-starter reads `0` in `starterOrder`, so it is left out by that alone):

- `c` counts as a place **gained** when it was ahead of the player on the grid and is behind now;
- it counts as a place **lost** when it was behind on the grid and is ahead now.

`places` is gained minus lost. Comparing two cars' ranks in the overall order gives the same answer as comparing their class positions, because a class position is a projection of that order, so nothing here ranks a car or computes a class position (`race-positions.md`). The diff adds no starter, rank or class logic of its own: who started is `starterOrder`'s, the class screen is `classScreenMiss`'s and the starting slots are `startingSlot`'s, all `diff/standings.ts`, the one home of a car's standing against the player (`sim-events-iracing/CLAUDE.md`). A car frozen after a lap-one crash (#603) keeps its anchor rank and counts like any other: the player who drove past where it stopped did gain that place, and the live position says so too.

The player's slots in the payload:

- `previousPosition` and `previousClassPosition` are `startingSlot(view, telemetry.CarIdxClass, playerCarIdx)`'s `overall` and `class`, the starting slots among the starters;
- `position` and `classPosition` come from this tick's canonical order (`standingPosition`).

With every starter still ranked, `places` equals the slot difference in the effective projection (class in a multi-class race, overall otherwise). The two differ only when a starter has dropped out of the live order altogether, which the per-car count leaves out and the starting slot still counts. Nothing fires when the player is unranked in the live order.

The decision this rests on, that a car which never took the start is not a place lost or gained, is Niklas's to confirm (open question 3).

### 4. The laps left to recover are said only where the lap cap is known to end the race

The payload carries `lapsAfterThis`, the full laps after the current one. It is named apart from `lap.completed`'s `lapsRemaining`, which includes the lap in progress. It is:

- **`null` when there is no lap cap**: `resolveLapsRemaining(telemetry)` is `null` (a timed race, the `IRSDK_UNLIMITED_LAPS` sentinel, or an unreadable counter);
- **`null` when the clock's lap estimate is unknown or binds**: `resolveTimeRemainingS(telemetry)` is known, and either the estimate below cannot be made, or `bindingLapsToGo` (`session-limit.ts`, the one whichever-ends-sooner rule) picks the time side;
- otherwise the lap side, `resolveLapsRemaining(telemetry) − 1`. `SessionLapsRemainEx` is leader-relative and includes the lap in progress, and on lap one the player is on the leader's lap.

The clock's lap estimate is the seconds left divided by the pace of the lap so far: seconds since the green over the accrued fraction. It is unknown when either is missing or not positive. A start lap is slower than racing pace, so this pace undercounts the time side, which only ever moves the verdict towards "the clock binds" and away from saying a count the race will not run.

The shared timed-race-end model, `leader-finish.ts` (#1405), cannot serve here. It predicts the leader's chequered flag from the leader's lap time, and on lap one there is none worth using: `resolveLeaderLapTimeS` answers `null` before the green, and just after it the leader's last lap can be the parade lap, minutes long, which under-counts the clock's laps. So the estimate stays local to `diff/start-settled.ts`, documented in its header as a one-off for the first lap that no other consumer should copy; past lap one, `leader-finish.ts` is the model.

The issue's `SessionLapsTotal > 0 && < 32767` test is replaced by the shared sentinel decoding.

### 5. The bus event: `position.startSettled`

A new catalog entry, a published contract reviewed at `xhigh`, in the `position` namespace. The translator publishes facts; the grading bands are the catalog's (decision 7), the #1572 split.

Its before and after fields use the catalog's existing names, `previousPosition` / `previousClassPosition` beside `position` / `classPosition`, as the three shipped events that carry the same pair do (`position.changed`, `overtake.completed`, `overtake.lost`). A second spelling of one fact in a published contract could only be undone through a migration. What differs here is what "previous" means, and the doc comment says it: for this event the previous position is the player's **starting slot counted among the starters**, which no live order ever held (a no-show ahead on the grid is not in it), never a previous live position. The pit-cycle siblings planned beside it (#943's `position.pittedCarsPassed`, #1756's `position.pitStopSettled`, neither on `master` yet) use the same names.

```typescript
/**
 * The race start has settled (issue #623): the player has driven a set
 * fraction of a lap since the green, in the car and off pit road the whole
 * way, whatever flag is out. Published at most once per start. `places` is the
 * net number of places gained since the grid, counted only against cars of the
 * player's class that took the start from the grid (in the world, on the
 * racing surface, on the last tick before the green); negative for places
 * lost. Published only for a start whose starting grid the emitting
 * translator knows (iRacing's: a `Race` session with a qualifying grid, so
 * heat and consolation races are silent).
 *
 * For this event `previousPosition` / `previousClassPosition` are the
 * player's starting slots counted among the starters, never a previous live
 * position.
 * The fraction belongs to the emitting translator, since where a start has
 * settled depends on that sim's grid and formation (iRacing's:
 * `START_SETTLED_LAP_FRACTION` in
 * `sim-events-iracing/src/diff/start-settled.ts`).
 */
"position.startSettled": SimEvent<
  "position.startSettled",
  {
    /** Net places gained since the grid, in class in a multi-class race; negative when places were lost. */
    places: number;
    /** Overall starting slot among the cars that took the start (1-based). */
    previousPosition: number;
    /** Class starting slot among the cars that took the start, when class info is available. */
    previousClassPosition?: number;
    /** Overall race position now (1-based). */
    position: number;
    /** Class position now, when class info is available. */
    classPosition?: number;
    /** True iff the current session has more than one car class on track. */
    isMultiClass?: boolean;
    /**
     * Full laps after the current one. Null when the race has no lap cap, or
     * when the clock's lap estimate is unknown or ends the race first.
     */
    lapsAfterThis: number | null;
  }
>;
```

It gets an `src/event-names.ts` template in the scenario harness.

### 6. Translator wiring

- **The diff.** `diff/start-settled.ts`, `diffStartSettled`, exports `START_SETTLED_EVENTS` and `START_SETTLED_LAP_FRACTION`. It runs in `handleOrderSteps` as `steps.live("diffStartSettled", …)` after #1758's start-grid step and after `diffOvertakes`. It takes as values the start-grid view, the canonical order, `isRaceSession`, `isMultiClass` and `now`, and writes its baseline last (#1559). It reads the view during the tick and never keeps it. The view is `null` before any grid tick and on a tick the start-grid step threw (`steps.fallbackValue(…, null)`); an armed settle then does nothing that tick. Its row goes into `TICK_ORDER` at that position, and `TRANSLATOR_REPORTER_MAX_KEYS` grows by its step id. Its header documents the first-lap clock estimate as a one-off (decision 4).
- **The slice.** `startSettled: StartSettledState` in `state.ts`, with `createStartSettledState()`: the phase (`"waiting" | "armed" | "done"`), the green's `SessionTime`, the accrued distance and the last `LapDistPct`. It holds no grid and no starters, which are #1758's. Wiped whole at the replay wipe; a Telemetry Snapshot shows it under `raw.state.startSettled`.
- **Logging.** One info line when the event is published (`Start settled`) and one when it is abandoned (`Start settle abandoned`), the reason and the numbers at debug, because a callout that fires once per race is only explained afterwards by the production log (the #1284 lesson).

### 7. The audio contract

One contract, `pit-crew.race-start-review`, in `race-start.ts` beside the brief:

- **Trigger.** `when: { event: "position.startSettled", where }`, admitting the event when the race is not finished for the player (`getRaceFinishedFired`), the player is in the car and off pit road (`playerOnPitRoadOrOutOfCar` on the latest tick, #1722) and no full-course caution is out (`getUnderFullCourseCaution`). This is the one place the caution policy lives: the event itself is published under a caution (decision 2), and a fire under one is refused, not queued.
- **`speakGate`.** `buildPositionReadoutSpeakGate` with `window: () => "stamp"` (from #1861) and the caution as a further refusal: it re-asks pit road and the caution at speak time, never refuses on the window, and stamps it with the position the fire's stash holds: the number `positionReadout.number` wrote, or 1 from the grade on `heldLead`, so an overtake or lap readout in the next 20 s defers to this line.
- **Scheduling.**
  - `weight: WEIGHT.NORMAL`, above the CHATTER position readouts, so a review waiting beside a lap-one overtake readout plays first and its stamp then refuses the readout.
  - `queueable: true`, because it is a one-shot edge (the #923 rule), and lap one is when the spotter's focus floor is most likely held.
  - `maxQueueWaitMs: 20_000`. The verdict stays true while it waits because it is re-graded at speak time (below), and the gate re-checks pit road and the caution; the #943 and caution-call precedent.
  - `dropWhenCut: true`, the start briefs' reason (#1681): a one-off summary cut by a spotter call is not replayed whole to a driver who half-heard it at the busiest moment. A review waiting its turn still plays.
  - `family: "race-start"`, the namespace #568 reserved for race-only openers. The brief has long finished by lap one, so the shared family preempts nothing in practice.
  - `endsOn: POSITION_READOUT_ENDS_ON`. The trigger's stage (`diffStartSettled`, in the order steps) runs after `diffPitLane`, so the pair takes an entry in `ends-on-order.test.ts`'s `TRIGGER_AFTER_END_EXEMPTIONS` (trigger stage `diffStartSettled`, end stage `diffPitLane`), proved by a `start-settled.test.ts` case: the diff publishes nothing on a tick `OnPitRoad` reads true, because it abandons on that tick.
  - No `cooldown` and no `supersedeGroup` beyond the default: the translator's latch is what makes it once per start.

**Re-graded at speak time.** The fire carries the emit-time net and position; the grade is read when the line is spoken, as `places − (liveEffective − emitEffective)`, with both positions taken in the projection the readout speaks (`selectLivePosition`: class when the live read is multi-class, overall otherwise), the emitted one read from the payload in that same projection, and the payload's own net when either is unknown. When the live read's projection differs from the payload's, because the multi-class flag changed between the fire and the speak, grade and readout cannot agree, so the speak-time gate refuses the review and it stays silent, without stamping the window. So a review that waited while the driver lost two more places is graded on what the driver now hears in the readout, and the two can never contradict each other. That is the house rule that the freshness of the words comes from resolvers reading live state.

**Vocabulary**, registered in `registerRaceStartVocabulary` (published generously, per the checklist):

- **Case `startReview.grade`**, keys and bands (the bands are code constants, `START_REVIEW_BANDS`, the issue's table):
  - `gainedMany`: five or more places gained;
  - `gainedSeveral`: three or four;
  - `gainedSome`: one or two;
  - `held`: no net change, not leading;
  - `heldLead`: no net change and leading (overall, or the class in a multi-class race), which only a pole sitter can be;
  - `lostSome`: one or two places lost;
  - `lostMany`: three or more lost.
- **Case `startReview.raceLeft`**, keys `counted` (`lapsAfterThis` is known and at most `START_REVIEW_COUNTED_LAPS_MAX`, 20), `long` (it is known and larger), `open` (it is `null`). The 20 is a product decision, not a clip range: a count is encouraging in a sprint and noise in a long race, where "plenty of race left" says more.
- **Var `startReview.lapsToFix`**: the whole-sentence clip for the count, `start-review/laps-to-fix-<n>`, with `draws` derived from the constant (#1718), `null` outside `counted`.
- **Conditions** `startReview.gained`, `startReview.lost` and `startReview.fromPole`, for packs that phrase by direction rather than band.

The readout reuses `pool:position-intro-worse/currently` and `{{positionReadout.number}}`, the same pair #943 and #1756 speak, which writes the number into the fire's stash for the gate's stamp. `heldLead` speaks no number, so its stash writer is the `startReview.grade` case, which stashes 1 when it resolves to `heldLead`.

The bundled script, for both first-party voices:

```json
[
  {
    "case": "startReview.grade",
    "of": {
      "gainedMany": ["pool:start-review/gained-many", "pool:position-intro-worse/currently", "{{positionReadout.number}}"],
      "gainedSeveral": ["pool:start-review/gained-several", "pool:position-intro-worse/currently", "{{positionReadout.number}}"],
      "gainedSome": ["pool:start-review/gained-some", "pool:position-intro-worse/currently", "{{positionReadout.number}}"],
      "held": ["pool:start-review/held", "pool:position-intro-worse/currently", "{{positionReadout.number}}"],
      "heldLead": ["pool:start-review/held-lead"],
      "lostSome": ["pool:start-review/lost-some", "pool:position-intro-worse/currently", "{{positionReadout.number}}", "@start-review-tail"],
      "lostMany": ["pool:start-review/lost-many", "pool:position-intro-worse/currently", "{{positionReadout.number}}", "@start-review-tail"]
    }
  }
]
```

with one fragment shared by the two poor bands, a whole clause and therefore optional:

```json
"start-review-tail": [
  {
    "optional": [
      {
        "case": "startReview.raceLeft",
        "of": {
          "counted": ["{{startReview.lapsToFix}}"],
          "long": ["pool:start-review/plenty-left"],
          "open": ["pool:start-review/plenty-left"]
        }
      }
    ]
  }
]
```

The tail comes after the position so the line ends looking forward, as the issue asks. A pack missing one count's clip loses the tail for that count and keeps the rest; first-party voices record every count up to the constant. `heldLead` states the position in words; the grade case stashes 1 for it, so it stamps the window like the other grades.

### 8. Clips (proposed text; Niklas approves before anything is generated)

One new group, `start-review`, in `default.voice.json` and `shawn.voice.json`. The grade lines open the callout and carry no `previous_request_ids`; the tails follow a `position-number` clip and point at one representative of it, `position-number/5` (the #1643 rule for a varying predecessor). No hyphen, dash, ellipsis, colon or semicolon (#1518). Seeds omitted.

| Base | Default (`default`, Shawn) | Short callouts (`shawn`) |
|---|---|---|
| `gained-many-01` | What a start! We've made up a lot of places. | Great start. Big gain. |
| `gained-several-01` | Really good start. We've picked up a few places. | Strong start. |
| `gained-some-01` | Good start. We've made a bit of ground. | Good start. |
| `held-01` | Clean start. We've held our position. | Position held. |
| `held-lead-01` | Clean getaway from pole. We're still out front, keep it tidy. | Clean getaway. Still leading. |
| `lost-some-01` | Not the best start. We've slipped back a little. | Lost a little at the start. |
| `lost-many-01` | Rough start. We've lost some ground there. | Rough start. |
| `laps-to-fix-1-01` | We've still got one lap to fix it. | One lap to fix it. |
| `laps-to-fix-<n>-01`, n = 2…20 | We've still got <n> laps to fix it. (the number spelled out: "nineteen") | <N> laps to fix it. ("Nineteen laps to fix it.") |
| `plenty-left-01` | There's still plenty of racing left. Stay patient and it will come. | Plenty of time to fix it. |

That is 28 clips per voice: seven grades, twenty laps-to-fix lines and plenty-left. Where a Short callouts line is the Default text exactly, the generator copies Default's take with no paid call (#1643); none does here. Variants are clip additions later (`-02`), with no code change. Every first-party script names new vocabulary, so both packs' `minPluginVersion` moves to the release that ships it, and each released pack takes a version bump with the regenerated pack record.

### 9. Where it is silent by design

- **Practice, qualifying, warmups.** The diff runs only where `isRaceSession` holds.
- **Heat and consolation races.** The canonical order serves the grid only on the exact `"Race"` session type (`resolveCanonicalOrder`, `race-positions.md`), so a heat race has no start grid and the review never arms. Widening that is a change to the canonical order for every consumer, not this feature's (Out of scope).
- **A lap-one pit stop, tow or reset**: the settle is abandoned (decision 2).
- **A full-course caution at the fire point or at speak time**: the event is published, and the contract refuses it (decision 7). A caution that came and went before the fire point does not silence it.

### 10. Opt-in

`RACE_START_CALLOUTS` in `@iracedeck/callout-settings` gains `"start-review": { key: "calloutEnabledRaceStartReview", label: "Start review", description: … }` after the brief's entry, with no `default`, since new Race Engineer functionality ships on. The description, one sentence under the checkbox: "Part way round the first lap, the engineer tells you how many places the start won or lost and where you are now." The Race group's description in `pi-groups.ts` gains the start review. The settings baseline gets its appended row. `SCENARIO_ID_TO_RACE_START_ID` maps the contract, so `callout-settings-coverage.test.ts` holds it.

With the opt-in off the event is still published; only the line is silent, so a toggle mid-race takes effect at the next start.

## How the review shares lap one with the position calls

- **Overtake calls keep running from the green** (#574, #647). The review is a summary, not a replacement, and silencing every pass for most of a lap would cost the driver more than it saves (open question 6).
- **The window keeps them from doubling the number.** The review stamps the shared window with the position it says, so an overtake or lap readout within 20 s after it is refused (the position-window issue). One spoken just before it is not refused, and the review still says its position: the line is the news and the position belongs to it, as Niklas ruled for #943.
- **Weight orders a tie.** A review and an overtake readout waiting together play review first (NORMAL over CHATTER), and the stamp then refuses the readout.
- **#1722 holds for it as for every position line**: refused on pit road at fire and at speak time, ended at pit entry.
- **The numbers already agree.** The review's readout and every overtake readout speak the same live canonical position through `getLivePosition`, today and after #1758; what #1758 changes in the overtake diff is the space it detects passes in, which this review never reads.

## Rejected

- **`resolveStartingGridPosition` as the baseline.** It counts every qualifying row, so each no-show ahead reads as a place gained by a driver who passed nobody, and it cannot see a pit-lane start or a late join. It also derives the class slot from `DriverInfo` while every live class position comes from `CarIdxClass` through the canonical order.
- **A grid snapshot and starter set of this feature's own.** This spec's first draft kept one; #1758 needs the same fact for the overtake seed, and two copies of one start grid would drift. #1758's start-grid step is the one owner.
- **`positionBefore` / `classPositionBefore` as the field names.** A draft of this spec used them to mark the starting slot as a different fact from a previous live position; the catalog already names the before side `previousPosition` / `previousClassPosition` in three shipped events, and a second spelling in a published contract could only be undone through a migration. The difference in meaning is carried by the doc comment instead.
- **Grid slot minus live position.** Equal to the per-car count when everyone starts and stays ranked, and wrong otherwise.
- **`Lap === 1` and a `LapDistPct` band.** Depends on how the lap counter moves through a formation and on where the grid sits relative to the line (Context).
- **A generic sub-lap progress event on the bus.** One consumer; the fuel countdown and the lead-point sweeps each keep their own anchor, and a catalog-wide progress event is a published contract with no second reader.
- **`leader-finish.ts` for the time side.** It needs the leader's lap time, which lap one does not have (decision 4).
- **Grading in the translator.** The bands are policy; a pack or a later tuning should not need a translator change.
- **The grade frozen at the fire point.** A waiting line could then praise a start the readout right after it contradicts.
- **A spoken count of places** ("we're up two"). Replaced by the grade plus the readout, the shape Niklas ruled for #943 and #1756 (open question 2).
- **A count tail for every lap race.** "Forty four laps to fix it" says less than "plenty of racing left", and the clip set would have no natural end.
- **Silencing overtake calls on lap one until the review.** See above.
- **Speaking it under a full-course caution.** The caution sequence owns that lap; a verdict on the start over a crash is the wrong moment.
- **`resumable`.** The body draws from pools and may re-grade, so it is not deterministic; `dropWhenCut` is the briefs' answer for a one-off summary.
- **A family of its own.** `race-start` was reserved by #568 for exactly this.

## Sim facts this rests on that no capture confirms

- **A registered driver who has not joined reads `NotInWorld` on the last pre-green tick, and a pit-lane starter reads `InPitStall` or `AproachingPits` there.** Inferred from the surface's meaning elsewhere (#622, #943), not captured at a start. The starter rule is #1758's now, so its capture settles this for both.
- **A no-show has no rank in the live order after the green.** `calculateFrozenRacePositions` ranks a car only from a last-known score, which a car never in the world does not have; not observed on a capture with a no-show.
- **`SessionState` leaves the pre-green set on the green tick for both start types.** Measured for #647 on standing and rolling captures; the review's green edge is that same predicate.
- **`SessionLapsRemainEx` on lap one counts the leader's lap in progress.** Validated for races in #880, not specifically on lap one.

The capture that settles the first two is a `pnpm telemetry-watch` recording of an online race with at least one empty grid slot and one pit-lane starter, keeping `SessionState`, `CarIdxTrackSurface`, `CarIdxLapCompleted`, `CarIdxLapDistPct`, `CarIdxClass`, `PlayerCarIdx`, `OnPitRoad`, `IsOnTrack`, `LapDistPct` and `SessionTime`. Cut into `diff/__fixtures__/`, it serves #1758's start-grid tests and the replay test below.

## Decided by Niklas

Niklas answered questions 2 to 6 on 2026-11-30 and took every recommendation. Question 1, the wording of each line, is settled at WI 2's audio-text approval, before any clip is cut.

1. **The wording of every line in both voices (decision 8).** Recommendation: approve the table as drafted; the Default lines are full sentences with an encouraging turn on the poor bands, the Short callouts lines the fact itself.
2. **Should the line say how many places, as the issue's "we're up two"?** Recommendation: no. The grade plus "We're currently P8" states the fact without a new count clip group, and matches the shape Niklas chose for #943 and #1756.
3. **Do cars that never took the start count?** A driver told "Qualifying put us to P10" who reaches lap one in P8 after two empty grid slots passed nobody. Recommendation: they do not count, so he hears "Clean start. We've held our position. We're currently P8." The answer also fixes #1758's starter rule, which carries it for the overtake seed.
4. **The checkbox label.** Recommendation: "Start review", under the Race heading beside "Race start", "Race status" and "Race end".
5. **The longest race the laps tail counts down (20 laps after the first).** Recommendation: 20; above it, and in timed races, "There's still plenty of racing left."
6. **Keep the overtake calls running on lap one?** Recommendation: yes. The review stamps the shared window, so no readout repeats its number for 20 s after it; one heard just before it is accepted.

## Affected artifacts

### WI 1, the start-settled event

- `@iracedeck/event-bus`: `position.startSettled` and its doc comment (`xhigh` review).
- `@iracedeck/sim-events-iracing`:
  - `diff/start-settled.ts` (new, its header documenting the first-lap clock estimate) and its tests, including the case that proves nothing is published on a tick `OnPitRoad` turns true, which WI 2's `ends-on-order.test.ts` exemption cites;
  - `state.ts` (the `startSettled` slice), `translator.ts` (`handleOrderSteps` hands it the start-grid view), `tick-order.ts` and `tick-order.test.ts`, `TRANSLATOR_REPORTER_MAX_KEYS`;
  - its `CLAUDE.md` if the step list it keeps names the order steps.
- `@iracedeck/scenario-harness`: the `src/event-names.ts` template for `position.startSettled`, which its compile-time completeness check requires with any new bus event.
- Rules: `race-positions.md` "Current consumers" gains the start-settled diff (`diff/start-settled.ts`: the per-car count over `starterOrder` and the live order); `sim-events-iracing/CLAUDE.md`'s start-grid entry, which says the start review "is to read it the same way", names the start-settled diff instead.
- No changelog fragment, no website page: nothing a user sees changes.

### WI 2, the start review callout

- `@iracedeck/audio-scenarios`:
  - `race-start.ts` (the contract, the vocabulary, `START_REVIEW_BANDS`, `START_REVIEW_COUNTED_LAPS_MAX`, the clip sources);
  - `index.ts` (`SCENARIO_ID_TO_RACE_START_ID`), `CATALOG_FLOOR` in `bundled-scripts.test.ts`, `register-pit-crew.test.ts`, `callout-settings-coverage.test.ts`.
- `@iracedeck/callout-settings`: `families/race-start.ts`, the Race group's description in `pi-groups.ts`.
- `@iracedeck/settings`: the appended row in `__fixtures__/callout-settings-baseline.json` and its pin.
- `@iracedeck/audio-assets`: the `start-review` group and script entries in both configs, the `start-review-tail` fragment, the regenerated `callouts.json`, clips after Niklas approves the text and hears them on a review page, both packs' `minPluginVersion` and versions, pack records and catalog entries.
- `@iracedeck/race-engineer-wiring`: the `ends-on-order.test.ts` exemption, citing WI 1's diff test.
- `@iracedeck/scenario-harness`: one shortcut per band under Race, wrapped in `inCarOnTrack` (`position-pit-road-shortcuts.test.ts`), including a poor start with 19 laps after this one and one in a timed race.
- Website: a Start review section on the Pit Crew page (`docs/actions/audio-voice/pit-crew.md`) and its voice-coverage list, the regenerated pack reference, the feature's one `Features` changelog fragment.
- Rules: an entry file `docs/race-engineer-callout-examples/623-<slug>.md` and its line in the `race-engineer-callout-examples.md` index (the #1745 layout).

## Out of scope

- The start grid, its starter rule, the order source and the class screen: all #1758's.
- The overtake diff's grid seed and its no-show phantom gain at the green: #1758's decision 7.
- The shared position window: #1861 (the position-window issue).
- Serving the grid in heat and consolation races, which changes the canonical order for every consumer.
- Making the race-start brief's spoken grid slot count only starters.
- Holding or summarising lap-one overtake calls.
- A spoken count of places, and line variants beyond `-01`.
- A review of a restart after a caution.
- A feature flag: WI 2 is a complete slice, and WI 1 changes nothing a user sees.

## Testing

WI 1 is verified by agents, with no hand test: the diff, state and order units below, the harness template firing the event in the scenario harness, and the replay fixture once the capture exists. WI 2 carries the audio units, the review page and Niklas's one manual test, which exercises WI 1's diff end to end in the sim.

### WI 1

- **Unit, the diff** (`start-settled.test.ts`, called directly with explicit `now` and a hand-built start-grid view):
  - a standing start and a rolling start each publish once at 0.65 lap from the green, with the S/F wrap folded and the latch holding through the rest of the race;
  - `places` for a clean pass of two cars, a held position, two places lost;
  - cars the view leaves out of the starters (two no-shows ahead on the grid, a pit-lane starter) are not counted, and `previousPosition` / `previousClassPosition` are `startingSlot`'s `overall` / `class`;
  - a multi-class field counts only the cars `classScreenMiss` lets through;
  - a car frozen after a lap-one crash that the player drives past counts as gained;
  - a `null` view, or one for which `startingSlot` is `null` (the player not a starter), never arms, nor does a player out of the car on the green tick; a tick with a `null` view does nothing;
  - pit road, leaving the car and a teleport each abandon it for good; a full-course caution before the fire point does not, and the event is published under it; a pre-green tick after the green resets it and the next green arms it again;
  - `lapsAfterThis`: the lap side in a pure lap race; `null` with no lap cap; `null` in a dual-limit race whose clock estimate binds or cannot be made (no accrued distance yet); the lap side in a dual-limit race whose lap cap binds;
  - nothing is published on a tick `OnPitRoad` turns true (the exemption's proof);
  - a replay wipe on lap one leaves it silent, even with the start-grid view intact.
- **Unit, state and order:** the slice guard passes with the new slice; `tick-order.test.ts` sees `position.startSettled` on the `diffStartSettled` row; the source check counts the new step id.
- **Replay fixture:** once the capture above exists, a fixture test replays it through the translator and asserts one `position.startSettled` with the no-show and the pit-lane starter left out of the count. Whichever Work Item is open when the capture arrives adds it; it is not a gate on either.

### WI 2

- **Unit, audio:**
  - each band's line for nets +6, +3, +1, 0, −1 and −4, and `heldLead` for a held pole;
  - a waiting fire re-graded at speak time after the live position moved, and the payload's net when the live read is unknown;
  - the tail: a count at 19 laps, "plenty" at 40 laps and with `lapsAfterThis: null`, and no tail on a good start;
  - refused on pit road, out of the car, under a full-course caution and after the race finished, at fire and at speak time, and at speak time when the live projection differs from the payload's; a fire under a caution is refused, not queued;
  - it stamps the window, so a lap readout 5 s later is refused, and a readout spoken 5 s before does not refuse it;
  - a held pole stamps 1, so a lap readout 5 s later is refused;
  - dropped by `pitLane.entered` while waiting, dropped when cut;
  - the opt-in silences it;
  - `bundled-scripts.test.ts` passes with the raised `CATALOG_FLOOR` for both voices, and the `draws` of `startReview.lapsToFix` match the constant.
- **Harness, Niklas:** every band's shortcut plays its line in both voices on the review page before clips are committed.
- **Manual (Stream Deck, AI race), Niklas:**
  - a standing start and a rolling start, gaining and losing places: one line about two thirds round the first lap, the grade matching what happened and the position matching the display;
  - a poor start in a short lap race hears the laps tail with the right count, in a timed race the generic tail;
  - a start from the pit lane, and a lap-one pit stop, hear nothing;
  - an overtake readout just after the review does not repeat the position.
