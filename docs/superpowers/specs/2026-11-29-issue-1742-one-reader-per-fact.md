> **Issue:** [#1742](https://github.com/iracedeck/iracedeck/issues/1742) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# One reader for race progress at the line, and one for "in the pit stall"

## Context

Two facts each have more than one reader, and the readers follow different rules. This spec gives each fact one reader. #1742 runs after #1758 merges, and builds on #1758's order source (`"grid" | "replay" | "live"`), its start-grid step and its `overtakes` slice.

### Race progress at the start/finish line

`readCarProgress` (`diff/car-progress.ts`, #1572) states what a car's progress is at the line. At the line, `CarIdxLapCompleted` can step a tick before or after `CarIdxLapDistPct` wraps. The plain sum is then a lap off for that tick, and `readCarProgress` corrects it against the car's confirmed last progress. Three live paths read that corrected scale: the traces, the gap reading `liveGapBetween`, and the replay order (#1682). Three live readers still read the plain sum:

- the canonical order's freeze model (`updatePositionTracking`) and its ranking (`calculateFrozenRacePositions`, plus its fast path `calculateRacePositions` in `@iracedeck/iracing-sdk`);
- the standings same-lap test (`lapProgress` in `diff/standings.ts`, #950), which opponent-pit and opponent-flags read through `resolveStanding`;
- `assessCar` in `diff/opponent-flags.ts`, which combines both scales: a raw same-lap test and the corrected race gap.

Reading the code against the issue turned up four more points:

- **The freeze reads a disagreement as a teleport, and the effect is wider than the issue's comment says.** The comment's sequence holds: 6.9999, then 7.9999 freezes the car (a jump past `TELEPORT_THRESHOLD`); 7.0001 stays frozen (it is below the previous 7.9999); 7.0003 releases it into `positionJustReleased`. A counter that lags gives the same result: 6.9999, then 6.0001, then 7.0002 (still frozen), then 7.0004 (released). The overtake diff latches `pendingOvertakeFromRetirement` when `isRetirementGain` holds: a frozen or just-released car that was ahead of the player on the previous order and is behind them now (or unranked); a frozen car still ahead never sets it. So the lost reaction needs the passed car to be the one crossing: a gain held for its 3 s, made on the passed car as it crosses the line on a disagreeing tick, is published as `fromRetirement`, and "Nice pass" does not play. After #1758 that holds in every race, through the class screen.
- **No live capture shows the disagreement.** The figures in #1572 and #1682 come from a saved replay: 8 of 24 crossings disagreed, and the camera car blinked nine times (`local/telemetry-watch-20261110-193856-818.jsonl`). That replay is the only capture in `local/` that records both per-car arrays. #1572's validation capture, which was to count disagreements live, is not in `local/`. The #603 dump analysis measured one natural live crossing as a step of about 0.002 lap, with no disagreement. The decisions below are right either way: where the two arrays agree, the line reading equals the plain sum and nothing changes. What users hear differently depends on whether live telemetry disagrees, and *Sim facts* names the capture that settles it.
- **#1682 handed this issue two policy questions** (its "Why the live step keeps its policy" section and its decision 4). Should the live step confirm a reading by a run of three? Should the live readers take `readLapFraction`'s near-zero fraction? It named the live readers that keep `>= 0`: the live car-progress step, `updatePositionTracking` / `calculateFrozenRacePositions`, `calculateRacePositions` and `carInWorld`. Decisions 5 and 6 answer both.
- **The order cannot read the corrected scale from where it is computed today.** `stepCarProgress` runs in `handleOrderSteps`, after the order. Its gate needs the order, and its memory is dropped on every tick the gate refuses. Decision 1 moves the reading out of it.

### Whether the player is in the pit stall

Today there are four readings of the player's stall flag:

- `diff/traffic-pit-exit.ts` (`readInStall`) reads `PlayerCarInPitStall` when the tick sends it. Otherwise it reads `true` for a `PlayerTrackSurface` of `InPitStall` and `null` ("no reading") for any other surface.
- Six diffs read `PlayerCarInPitStall ?? false`: `limiter.ts`, `pit-box-countdown.ts`, `pit-speeding.ts`, `stall-visit.ts` (twice, once in `isDrivingOnCircuit`, which `tire-temps.ts` shares), `tire-temps.ts` and `toggles.ts`. So does `pit-lane.ts`, whose `pitStall.entered` / `pitStall.departed` edges come from it.
- Three readers outside the issue's list read it as `=== true` / `!== true`: `flags.ts` (twice, the checkered deferral's non-race pit fallback), `isPlayerInPits` in `opponent-flags.ts` (which also falls back to the surface) and the catalog's `limiterStillMissingOnPitRoad` speak gate (`audio-scenarios`, `pit-limiter.ts`).
- `pit-status.ts` deliberately reads the surface and not the flag (an overshooting car), and stays as it is.

On a tick that does not send the flag, the edge in `pit-lane.ts` and the one in `traffic-pit-exit.ts` can disagree. Yet traffic-pit-exit's header says its edge is the one `pitStall.departed` is read from.

Measured over the six captures in `local/` that record both the flag and the surface (2026-09-19 to 2026-10-11, about 410,000 frames), the flag is sent on every frame. Where the two disagree, the surface reads `InPitStall` for longer than the flag on both sides of a stop. In the two 2026-10-03 captures (four drive-ins and five drive-outs), the surface reads `InPitStall` 0.9–1.5 s before the flag rises on the way in, and 0.3–0.7 s after it falls on the way out, all on pit road below 5 m/s. One frame reads the flag true with the surface `NotInWorld`. So no tick has yet exercised the surface fallback. What it would read on a tick without the flag is known within those windows.

## Decisions

### 1. One live line-progress reading, on every live tick, before anything reads progress

- **A live step reads every car once.** `stepLiveProgress` runs as the first step of `handleLiveSteps`, ahead of `resolvePlayerIsLeader` (the earliest live reader of the order) and `updatePositionTracking`. It is the replay step's twin. The per-car loop that `stepReplayProgress` runs today moves into one shared function, `readLineProgress(slice, telemetry, policy, runUnit)`. Both steps call it, each with its own policy and its own slice. That is #1682's "no second rule loop" carried to the live side. Both steps keep their own names, because a tick step is registered under its function's name. The module `replay-progress.ts` becomes `line-progress.ts` and holds both policies, since it no longer serves the replay alone.
- **No gate but the data.** The step reads in every session and phase, whenever both per-car arrays and a finite `SessionTime` are present. It does not check whether the session is a race, whether the green has flown or whether the player is racing. Those checks decide when the traces are kept, not what a car's progress is. The live memory therefore runs on through ticks the trace gate refuses, where today every refused tick drops it. Before the green the readings are not all `null`. `CarIdxLapCompleted` is −1 for each car until its first crossing, but by the end of a rolling parade lap the leaders have crossed and carry a score (`race-order.ts`, `calculateCanonicalRacePositions`' doc). That changes nothing for the order, which serves the qualifying grid for the whole pre-green phase.
- **A car before its first crossing has a memory, but no reading.** Today `readCarLineProgress` returns `null` for a counter of −1 (`car-progress.ts`), and the step drops the car's memory. So every car's first crossing (−1 → 0) is read without a memory and is never corrected. At a standing start that crossing comes just after the green, inside #1758's 3 s overtake hold. The live step therefore keeps a memory for a car that is in the world with its counter still −1: a valid fraction by the policy, and a `CarIdxTrackSurface` other than `NotInWorld`. That memory is progress −1 + fraction, confirmed by the same rule as any other. It is used only to correct the car's next reading. It is never handed out: the car's reading stays `null`, so the order leaves it unranked before its first crossing, as today (#307). A counter of −1 with a fraction of −1 or a `NotInWorld` surface is iRacing's out-of-world sentinel, and drops the memory as today. A grid car standing still inside the line guard band repeats its reading, which grows no run. It is confirmed by its first moving readings (decision 5), well before a standing start brings it to the line.
- **Its memory is a slice.** `liveProgress` holds the same per-car memory as `replayProgress`: last progress, confirmed flag, run, and the last `SessionTime` read. It is wiped whole at both replay edges and recreated at a session change and a disconnect. `carProgress` keeps the traces, and its continuity stamp becomes `lastTracedSessionTime`. That stamp is written by the trace step, with today's meaning for `CarProgressTick.previousSessionTime`. The fields `lastProgress` and `lastProgressConfirmed` leave `carProgress`.
- **The readings are a value and a pairing.** The step runs as `steps.fallbackValue("stepLiveProgress", null, …)` and returns the per-car readings, `readonly (number | null)[]`. `handleLiveSteps` hands them on to the freeze and to `handleOrderSteps`. The instance's pairing generalises `replayReadings` to `progressReadings: { telemetry, source: "live" | "replay", progress }`. It is cleared before either step runs and written once the step returns. Each step then clears `canonicalOrderMemo`, as the memo's invariant requires of any writer of the order's inputs. Readers between ticks (`getLiveGapBetween`, and `readCanonicalOrder` on a memo miss) take the readings only for the telemetry they were read from.
- **Fallback: the plain sum.** On a tick the step threw on, there are no readings. Every reader then reads the plain sum through the same core with an empty memory (`plainCarProgress(telemetry, carIdx)`, which is `readCarLineProgress` with no last reading). The freeze and the order therefore keep working, on today's scale, rather than skipping the nine order consumers. The trace step returns `null`, because it never stamps a tick it did not read.

### 2. Every live reader of race progress reads it

| Reader | Today | After |
| --- | --- | --- |
| The freeze, `updatePositionTracking` | plain sum, `>= 0` | the reading (decision 4) |
| The ranking, `calculateFrozenRacePositions` and its fast path | plain sum, `>= 0` | the reading, ranked through `rankRaceScores`; `calculateRacePositions` only with no readings |
| The same-lap test, `lapProgress` / `resolveStanding` | plain sum, `>= 0` | the reading, handed in as a value; `lapProgress` goes |
| opponent-pit's in-world screen (`detect`) | `lc >= 0 && dp >= 0` | a reading exists |
| opponent-flags' in-world screen (the qualification unit, `not-in-world`) | `lc >= 0 && dp >= 0` | a reading exists |
| The pair gap, `liveGapBetween` | re-corrects against `carProgress` | the paired reading of its telemetry |
| The traces, `stepCarProgress` | reads and corrects itself | appends the readings under its unchanged gate |

The `CLAUDE.md` claim "every live reader sees one scale" then holds for every reader of race progress. #1682's replay exception becomes a difference of policy only (decision 5).

### 3. What keeps its own rule, stated beside the claim

The following read the lap counter as a count, not progress, so the line disagreement moves their answer by one tick at most and never by a lap. Each keeps its own read:

- the leader's crossing in `leader-white.ts` and `caution.ts`;
- the player's own counter in `laps.ts`;
- `fastest-lap.ts`'s seed;
- `replay-laps.ts`;
- the sector snapshot's `lapsCompleted`.

`leader-finish.ts`'s lap-count path (`readCarLapPosition`) pairs a count with a fraction. It stays on its own rule for two reasons. It steps aside within `LAP_LINE_GUARD_PCT` (0.03 lap) of the line, so it never reads a disagreeing pair. And that guard also covers a second, wider hazard it was written for, `CarIdxLastLapTime` arriving up to a second after the counter. The `sim-events-iracing/CLAUDE.md` car-progress bullet and `race-positions.md` name both kinds of exception beside the one-scale claim.

### 4. The freeze reads the line reading

The freeze exists to catch a teleport: a tow, a reset, a car leaving the world. A one-tick disagreement at the line is none of those. Read raw, every disagreeing crossing freezes the car for two ticks and releases it into `positionJustReleased`, and the retirement latch takes passes from the overtake diff (*Context*). Read on the line scale, a disagreeing crossing is the continuous step it is, so the car is neither frozen nor released.

- **What the freeze still catches.** `readCarProgress` returns the plain sum for anything that is not a one-lap disagreement within one tick's travel (`CAR_PROGRESS_LINE_MAX_TICK_STEP`, 0.01 lap) of the line. A tow, a reset to the pits and a hop across the line therefore stay discontinuities, and the freeze catches them as today. A car that leaves the world loses its line memory, and the freeze holds it across the gap on its own `positionPrevScore`. That is a different fact, the last in-world score across a gap, and it stays the freeze's.
- **Accepted edge.** Suppose a car is teleported in one tick, without passing through `NotInWorld`, from within 0.01 lap before the line to a pit box within 0.01 lap after it, with its counter unchanged. Then the teleport reads as a crossing, a lap ahead. The traces and the gap already accept this today. It needs a box within about 50 m of the line on a 5 km track, and a tow that never leaves the world.
- **In the world means a reading and a surface.** In `updatePositionTracking` and in `calculateFrozenRacePositions`, a car is in the world when it has a reading this tick AND its `CarIdxTrackSurface` is not `NotInWorld`. The reading takes the place of today's `lc >= 0 && dp >= 0`. The surface test stays. A car whose surface reads `NotInWorld` while its arrays still hold valid-looking values is held at its anchor, not ranked on a stale reading. The #603 dump shows the three arrays moving together, so the test costs nothing if they always do.
- **Nothing else in the freeze changes.** `TELEPORT_THRESHOLD`, the pit-surface release gate (#697) and the retirement classifier keep their rules. Only the score they compare changes. The "Self-managed running order" fields keep their meaning (the last score) on the scale every reader now shares, so the cluster stays flat under the #1588 rule. Its move stays with its pin's note.

### 5. The live policy confirms by a run (#1682's first question)

`CarProgressPolicy` replaces `confirmByRun: boolean` with `confirmRun: number`: the number of consecutive continuing readings, at distinct `SessionTime`s, that confirm a reading inside the band. `0` means no run confirms. `confirmsCarProgress` reads it in place of the boolean and `CAR_PROGRESS_CONFIRM_RUN`. The replay policy sets 3, as today.

`LIVE_CAR_PROGRESS_POLICY` becomes `{ span: "forward", confirmRun, readLapFraction }`. Its `confirmRun` is the longest live disagreement the capture in *Sim facts* measures, plus one, since a run one reading longer than any disagreement cannot be all wrong readings. Until that capture is measured, it is 3, the replay's figure. The live and replay policies then differ in their span, and possibly in the run's length, each for a measured reason. The span differs because live telemetry never rewinds.

- **Why now.** Today a run of readings that began inside the line guard band is corrected only once it leaves the band. Such a run begins wherever the memory breaks: after a blink, after a telemetry stall past 0.5 s, after a replay glance (the wipe empties the slice) and at a mid-race connect. Once the order reads the line scale, an uncorrected crossing inside such a run reaches the freeze, and the freeze turns it into the lost "Nice pass" above. The common live case is #1682's car 4 seen live: a car released from its box beside the start/finish line drives its pit-lane crossing inside the band.
- **What a confirmed wrong lap costs.** A disagreement as long as `confirmRun` or longer confirms a wrong lap. The correction then carries the wrong lap on, against that wrong progress, for as long as the car stays within the band (0.05 lap past the line). At racing speed that is about 4.5 s on a 90 s lap. On pit road at pit speed it is far longer.
  - For that whole time the car ranks a lap ahead or behind in the canonical order. That is longer than the 3 s overtake hold, so a car next to the player in the order can produce a phantom "lost a position", and then a phantom gain when it comes back.
  - The gap and opponent readers read the car a lap off for the same time.
  - When the car leaves the band, its reading steps back by a lap. The freeze reads that as a teleport and freezes and releases the car (`positionJustReleased`), and its trace resets, so a sector lap goes missing.

  The band-exit rule alone avoids all this for any disagreement length, but it leaves band runs uncorrected (above). Every disagreement in the replay capture lasts one tick. A live duration is unmeasured (*Sim facts*), which is why the live `confirmRun` is set from the capture and not assumed.

### 6. Every live reader takes the near-zero fraction as the line (#1682's second question)

A `CarIdxLapDistPct` a hair below zero (above `-LAP_FRACTION_LINE_TOLERANCE`) is a car at the line, not a car out of the world. That is `readLapFraction` (`iracing-sdk` `track-utils.ts`). It becomes the one test of whether a lap fraction is a reading, in:

- the live policy (decision 5);
- `calculateRacePositions`;
- `carInWorld`;
- the two reference-car checks beside `carInWorld` in `track-utils.ts`: `findNearestCarOnTrack`'s `hasValidPosition` and `nearestCarGapMeters`' `me < 0`.

The circular distance arithmetic there maps a near-zero reading onto the lap first (`lapPosition`, `f < 0 ? f + 1 : f`), since `(x − y + 1) % 1` keeps a negative sign in JS and would fold a −0.00004 reading to a negative gap; `forwardGapMeters` takes the same mapping. A non-finite fraction, which iRacing never sends, is rejected by `carInWorld` and `calculateRacePositions`.

Why: under `>= 0`, a car reading −0.00004 is out of the world for one tick. For the freeze, that tick is a blink followed by a release into `positionJustReleased`: the same lost "Nice pass" as above. For `carInWorld`, it is a one-tick hole among the track-order neighbours. It is also a car missing from #1758's starter set if it falls on the last grid tick, where a rolling start's leaders are at the line. That would bring a phantom "we lost a position" off the start. The value is unmeasured live (*Sim facts*). Taking it as the line costs nothing where it never occurs, since iRacing's sentinel is −1.

### 7. `assessCar` decides on one scale

`resolveStanding` takes the tick's readings with the player's standing (`PlayerStanding.progress` from the readings). With decision 2 the race gap reads the same readings, so the same-lap test and the range test in `assess` read one scale. A car with a one-tick disagreement at the line is no longer `different-lap` for that tick.

### 8. One reader for "the player is in the pit stall" (settled by the PO)

- **The rule.** `isPlayerInPitStall(t)` reads `PlayerCarInPitStall` when the tick sends it as a boolean, and otherwise reads `PlayerTrackSurface === TrkLoc.InPitStall`. With the flag sent `false`, the surface is not read, because it can still say `InPitStall` for up to 0.7 s after the car has driven out (measured above). It returns a `boolean`.

  ```typescript
  export function isPlayerInPitStall(t: TelemetryData | null | undefined): boolean {
    const flag = t?.PlayerCarInPitStall;

    return typeof flag === "boolean" ? flag : t?.PlayerTrackSurface === TrkLoc.InPitStall;
  }
  ```

- **`readInStall`'s third answer goes.** Today a tick without the flag and with any surface but `InPitStall` is `null`, "no reading", in traffic-pit-exit, and `false` in `pit-lane.ts`. That difference is the disagreement this issue was filed for: after such a tick `pit-lane.ts` publishes `pitStall.departed` while traffic-pit-exit starts no episode. On everything measured, a tick without the flag and without the stall surface is a car out of its stall, so it reads `false` everywhere. `TrafficPitExitState.lastInPitStall` keeps `null` for "not seeded yet" only.
- **Where it lives.** It is `@iracedeck/iracing-sdk`'s `telemetry-features.ts`, beside `isPreGreen`, `isLiveOnTrack` and `isPostRace`. Under `sim-events-iracing/CLAUDE.md`'s rules it holds no state, so it is no slice. It is not a value one step hands another either, so it crosses no step boundary. Each step calls it on its own tick's telemetry inside its own closure, as the steps call `isPreGreen(telemetry)`. Computing it once in `handleLiveSteps` and handing it to eight steps as a value was rejected: a pure read of the tick has no failure worth isolating, and it would change eight signatures for nothing. It sits in `iracing-sdk` beside the other telemetry predicates because the rule reads iRacing fields, so it belongs in iRacing's own layer; a second sim has its own.
- **The catalog asks the sim, never the predicate.** The catalog's `limiterStillMissingOnPitRoad` speak gate (`audio-scenarios`, `pit-limiter.ts`) reads the same fact. It does not import `isPlayerInPitStall` from `iracing-sdk`: every iRacing import in the catalog is one more item of debt for the second sim. It reads the fact through the sim seam (#1378), the way #1702's fuel contracts read `isPlayerFinalLapStarted`:
  - the translator exports a getter `getPlayerInPitStall(): boolean | null`, which is `isPlayerInPitStall` over its latest telemetry, `null` before the translator starts or before its first tick;
  - `SimRuntime` gains the member `isPlayerInPitStall(): boolean | null`, documented as `null` before the translator starts, with its getter in `createIracingSimRuntime()` (the type test in `sim-runtime.test.ts` pins it);
  - `PitCrewDeps` gains the key `getPlayerInPitStall`, whose `DEFAULT_DEPS` entry answers `null`, filled by `buildPitCrewDeps` from the member;
  - `PitLimiterDeps` gains it as a required member.

  The gate reads `deps.getPlayerInPitStall() === true` as in the stall. `null` reads as not in the stall, as today's raw `!== true` does on telemetry without the flag. The gate's raw `telemetry?.PlayerCarInPitStall` read leaves the catalog. It keeps `getLatestTelemetry` for the limiter bit and `OnPitRoad`, which this issue does not move.
- **Its readers.** `pit-lane.ts`, `traffic-pit-exit.ts` and the six `?? false` diffs (`isDrivingOnCircuit` included), plus `flags.ts` and `opponent-flags.ts`' `isPlayerInPits`, all calling the predicate; and the catalog's `limiterStillMissingOnPitRoad`, through the dependency. `isPlayerInPits` gives the same answer on every tick as today, since it already falls back to the surface. `pit-status.ts` keeps reading the surface, and so does `pit-stop-position.ts`' `placeOf` (#1756, merged after this was written), which takes the surface or the flag: it asks where the car is, and on the way into the box the surface says so about a second before the flag. `pit-lane.ts`'s dirt-oval drive-in check keeps its separate `trackSurface !== InPitStall` term. That term asks whether the car was placed in its box, which is a different question.
- **The two departure edges stay two baselines over one reading.** `pit-lane.ts` (its flat `lastInPitStall`) and `traffic-pit-exit.ts` (its slice) each advance their own baseline from `isPlayerInPitStall`. Both need `OnPitRoad` true on the departure tick, and both re-seed silently after the replay wipe and a session change. So the two edges are the same edge on every tick both run. One step handing its departure to the other as a returned value was rejected for two reasons. Traffic-pit-exit reads the stall on every tick anyway (its end reason and `lastStallPct`). And a throw in `diffPitLane` would then cost the pit-exit call, while today each step retries its own edge on the next tick. The pit-lane cluster keeps its fields and their types, so it stays flat under the #1588 rule.
- **What is not confirmed.** No real tick has exercised the fallback, because the flag was sent on every frame measured. Synthetic ticks cover it (*Testing*). The comment beside `isPlayerInPitStall` says that no real tick has confirmed the fallback, and names the capture that would (*Sim facts*).

### 9. What a user hears differently

- **"Nice pass" plays where it was lost** if live telemetry disagrees at the line. That is a pass on a same-class car made just as it crosses the start/finish line on a disagreeing tick, or reads a lap fraction a hair below zero, held for its 3 s. It is the one change a user can hear, and it has the overtake reaction's own odds (podium passes always react, others about one in three).
- **Unchanged in any way a user can tell:**
  - an opponent-flag or opponent-pit call can no longer be held back for the one tick a car reads a lap apart at the line;
  - a gap or sector call is no longer skipped because a crossing inside the band after a memory break was not corrected;
  - the stall reader changes only ticks without the flag, which have never been measured.

No product question is open. Whether the change gets a changelog fragment depends on the live capture (*Affected artifacts*).

## Who depends on this

- **#1758** (merged first). It hands `diffOvertakes` the freeze sets as values and reads #950's class screen for the retirement classifier. This change only removes line crossings and near-zero ticks from what those sets contain. #1758's starter rule reads `carInWorld`, which decision 6 makes take the near-zero fraction as in the world. Its accepted edge (a car blinking out on the last grid tick) no longer includes that case. No amendment to #1758 is needed.
- **#943** reads each crossing from `overtakes.previousOrder` against this tick's order. A car no longer freezes at the line, so the order no longer holds a crossing car back by two ticks.
- **#1756 and #623** read `standingPosition` and the start-grid view. Both get decision 6's `carInWorld`.

## Rejected

- **Keeping the freeze on the plain sum** (the issue's example). The freeze would keep reading a line disagreement as a teleport, and its two-tick freeze and release would keep reaching the retirement latch. The order's scale would also differ from the scale of standings, gaps and traces.
- **A line correction inside `updatePositionTracking` against `positionPrevScore`.** That would be a second memory of the same fact with a different confirmation: `positionPrevScore` spans `NotInWorld` gaps and is never confirmed, so a first reading taken on a disagreeing tick would carry its wrong lap on.
- **Reading the order from `stepCarProgress`'s readings.** The trace step's gate needs the order, and it runs after the order, so this would be circular.
- **Excusing short freezes in the retirement classifier** (say, a freeze of three ticks or fewer). It patches one symptom, and leaves the order on a different scale from every other progress reader.
- **Keeping band-exit confirmation alone live.** After decision 2, every crossing it leaves uncorrected reaches the order, and the common source of one is a car released from a box beside the line (decision 5).
- **Keeping `>= 0` live.** It leaves the one-tick "out of the world" at the line in the freeze and in `carInWorld` (decision 6).
- **Gating the live reading on a race past the green.** That gate decides when traces are kept, not what progress is. Under it the memory would break whenever the gate refuses, which is the gap that leaves band runs unconfirmed.
- **Dropping a car's memory while its counter is −1.** Every first crossing would then be read without a memory, and at a standing start that crossing falls inside the overtake hold (decision 1).
- **The catalog importing `isPlayerInPitStall` from `iracing-sdk`.** It would compile, but it adds one more iRacing import to the catalog that a second sim would have to replace. The fact goes through `SimRuntime`, as #1702's final-lap fact does (decision 8).
- **Keeping `readInStall`'s `null`.** It is the difference between the two edges (decision 8).
- **Flag only, without the surface fallback** (`?? false` everywhere). The PO's ruling. It also reads a stop as over on any tick that drops the flag mid-stop, which would be a `pitStall.departed` and then a `pitStall.entered` with the car standing still. The surface is wrong only within the measured windows at either end of a stop.

## Sim facts this rests on that no capture confirms

- **Live, `CarIdxLapCompleted` and `CarIdxLapDistPct` can disagree at the line for a tick.** Only the 2026-11-10 saved replay shows it, and the #603 dump shows a live crossing without it. How often it happens live, for how many ticks, and whether a fraction reads a hair below zero live, are unknown. The capture: `pnpm telemetry-watch --mode=all --vars=SessionState,SessionFlags,IsReplayPlaying,PlayerCarIdx,LapCompleted,CarIdxLapCompleted,CarIdxLapDistPct,CarIdxTrackSurface,CarIdxLastLapTime`. Record it through an offline AI race of at least 10 laps at a track whose pit lane crosses the start/finish line, with one stop and one replay glance mid-race, plus one `pnpm telemetry-snapshot` for the track length and the drivers. Record a second segment the same way in an online race with remote cars, of at least 10 laps. Remote cars reach the sim over the network, so their arrays may disagree differently, or for longer, than AI cars computed on the player's own machine. The longest disagreement across both segments sets the live `confirmRun` (decision 5). Until an online segment is measured, decision 5 is validated on AI cars only, and the comment beside `LIVE_CAR_PROGRESS_POLICY` says so. The same capture serves as #1572's missing validation capture: it carries `CarIdxLastLapTime` and `SessionFlags`.
- **`PlayerCarInPitStall` can be missing from a live tick.** It was present on all of about 410,000 frames measured. The capture: `pnpm telemetry-watch --mode=all --vars=PlayerCarInPitStall,PlayerTrackSurface,OnPitRoad,IsOnTrack,IsReplayPlaying`. Record it through joining a session in the stall, a tow and a reset to the stall, driving out and back in, and a switch from the replay view to live. `IsReplayPlaying` is there only to mark the switch. Neither capture blocks the merge.

## Affected artifacts

- `@iracedeck/sim-events-iracing`:
  - `diff/car-progress.ts`: `CarProgressPolicy.confirmRun` in place of `confirmByRun`, `confirmsCarProgress` reading it, `LIVE_CAR_PROGRESS_POLICY` (decisions 5 and 6), `plainCarProgress`, `stepCarProgress` taking the readings, and the docs of `confirmedLastProgress`, `readCarProgress` and the non-negative live reader, which goes;
  - `diff/line-progress.ts`, renamed from `replay-progress.ts`: `readLineProgress` (with the memory kept for an in-world car whose counter is still −1), `stepReplayProgress`, `stepLiveProgress` and both policies;
  - `diff/race-finish.ts`: the freeze and the ranking take the readings, and the header gains the line paragraph;
  - `race-order.ts`: the live source takes the paired live readings;
  - `diff/standings.ts`: `resolveStanding` and `resolvePlayerStanding` take the readings, and `lapProgress` goes;
  - `diff/opponent-pit.ts` and `diff/opponent-flags.ts`: the readings, and `isPlayerInPitStall`;
  - `diff/traffic-pit-exit.ts`: `readInStall` goes, and the header and `TrafficPitExitState.lastInPitStall` doc change;
  - `diff/pit-lane.ts`, `limiter.ts`, `pit-box-countdown.ts`, `pit-speeding.ts`, `stall-visit.ts`, `tire-temps.ts`, `toggles.ts` and `flags.ts`: `isPlayerInPitStall`;
  - `state.ts`: the `liveProgress` slice, and `carProgress` without the reading memory;
  - `translator.ts`: the live step at the head of `handleLiveSteps`, the `progressReadings` pairing, `liveGapBetween`, `TRANSLATOR_REPORTER_MAX_KEYS`, and the `getPlayerInPitStall` getter, exported from `index.ts`;
  - the tests below;
  - `CLAUDE.md`: the car-progress bullet (the live step, the one scale and decision 3's exceptions), the replay-order bullet (the shared step, the policies differing only in span) and the canonical-order bullet.
- `@iracedeck/iracing-sdk`:
  - `track-utils.ts`: `carInWorld`, the two reference-car checks, and the `readLapFraction` doc, whose "live readers keep `>= 0` until #1742" goes;
  - `position-utils.ts`: `calculateRacePositions`;
  - `telemetry-features.ts`: `isPlayerInPitStall`, exported from the barrel;
  - `CLAUDE.md`: the race-order primitives bullet.
- `@iracedeck/race-engineer-wiring`:
  - `sim-runtime.ts`: the `isPlayerInPitStall` member and its getter in `createIracingSimRuntime()`, with `sim-runtime.test.ts`'s type test;
  - `pit-crew-deps.ts`: `buildPitCrewDeps` fills `getPlayerInPitStall` from the member.
- `@iracedeck/audio-scenarios`:
  - `catalog/pit-crew/index.ts`: the `getPlayerInPitStall` key on `PitCrewDeps`, with its `null` `DEFAULT_DEPS` entry;
  - `catalog/pit-crew/pit-limiter.ts`: the required `PitLimiterDeps` member, and the speak gate reading it in place of the raw `PlayerCarInPitStall` read.
- Rules:
  - `race-positions.md`: the lap-progress bullet (the order ranks the line reading, and the freeze reads it), the replay bullet (its "adopting the replay choices live is #1742's call" sentence becomes the span difference alone), and the track-order paragraph's description of `carInWorld`;
  - `race-engineer-callout-examples.md`: a #1742 entry for the pattern (one reading per fact for every reader; a line disagreement is not a teleport; a reader of a count is not a reader of progress), and a pointer from the #603 and #697 entries.
- `changelog.d/`: one `Bug Fixes` fragment, weight 40, written only if the live capture shows a disagreement or a near-zero fraction: `1742-nice-pass-at-the-line.md`, "The Race Engineer no longer skips its "Nice pass" reaction when you pass a car just as it crosses the start/finish line." If the capture shows neither, the change has no user-facing effect and gets no fragment.
- Not affected: the website (no page describes either mechanism), the Architecture page (no package or seam changes), the event catalog and every payload.

## Out of scope

- **What the retirement classifier counts beyond the line.** Any frozen car ahead still counts, including one frozen for good a lap ahead (#1758's out of scope; #943's cause classifier).
- **`leader-finish.ts`'s own `readLapFraction`.** It reads a fraction for geometry in [0, 1) and answers "unknown" for a hair below zero, which its consumers treat as their cautious unknown. It shares a name with the `iracing-sdk` reader, and a rename is left to whoever next changes the finish model.
- **Readers of a car's place on the lap for geometry.** The traffic arrival model, the pit-lane landmark learner, the lead-point sweep and the caution gap read a position on the lap, not race progress. Several already normalise it (`normalizeLapPosition`).
- **Fast-forward beyond 0.01 lap a tick** (#1682's out of scope), and the accepted tow edge of decision 4.
- **A stall flag that drops for one tick inside the measured surface windows.** The fallback then reads in-stall for that tick, which could give an extra pair of stall edges. It needs a dropout never measured, inside a window under 1.5 s.
- **Moving the line reading or the stall rule to a sim-neutral package** (#714).

## Testing

**Unit, the line reading (`car-progress.test.ts`, `line-progress.test.ts`):**

- The live policy confirms a first reading inside the band after `confirmRun` continuing readings, and corrects a disagreeing crossing after it. Positive control: with `confirmRun: 0` the same crossing stays uncorrected. `confirmsCarProgress` honours the run length the policy names: a run of 2 confirms under `confirmRun: 2` and not under 3. The replay policy's existing tests pass with `confirmRun: 3`.
- The live policy reads −0.00004 as the line, and −1 as no reading.
- A car's first crossing is corrected. The sequence −1/0.9998 → 0/0.9999 → 0/0.0002 → 0/0.0004 (counter / fraction, the counter leading on the second tick), with the car in the world, gives no reading on the first tick and continuous readings after it. Through the freeze it gives no freeze, and `positionJustReleased` is empty on every tick. Positive control: the same ticks on plain sums freeze the car on 0/0.0002 and release it into `positionJustReleased` on 0/0.0004. A counter of −1 with a fraction of −1, or with a `NotInWorld` surface, keeps no memory.
- The live step's memory runs on across ticks the trace gate refuses: a disagreeing crossing on the first gated tick after a refused one is corrected.
- A throw leaves no pairing and hands `null`. Every reader then reads the plain sum through `plainCarProgress`, and the trace step returns `null`.
- The replay step's existing tests stay green unchanged, through the shared loop.

**Unit, the freeze and the order (`race-finish.test.ts`, `race-order.test.ts`):**

- The issue's sequence, 6.9999 → 7.9999 → 7.0001 → 7.0003, and the lagging one, 6.9999 → 6.0001 → 7.0002 → 7.0004, through the readings: no freeze, `positionJustReleased` empty on every tick, and the ranking unchanged. Positive control: the same ticks with no readings (plain sums) freeze the car for two ticks and release it into `positionJustReleased`.
- A tow through `NotInWorld`, a reset to the stall and a hop across the line still freeze. The accepted tow edge is pinned as a test that names it.
- A car whose surface reads `NotInWorld` while its counter and fraction still hold valid-looking values is held at its anchor by `updatePositionTracking`, and ranked at the anchor by `calculateFrozenRacePositions`, not at its stale reading.
- The fast path ranks the readings, and with no readings it ranks `calculateRacePositions`.

**Unit, standings and opponents:** `resolveStanding` places a car whose counter leads at the line, where the plain sum read `different-lap`, with that case as the positive control. `assess` in `opponent-flags.ts` reads the same-lap test and the gap on one scale at the line. In both the opponent-flags and the opponent-pit in-world screens, a car at −0.00004 has a reading and passes, a car with no reading this tick is held back as `not-in-world` (opponent-flags) or skipped (opponent-pit), and a car at −1 is screened out in both, as today. `liveGapBetween` reads the pairing, and the plain sum without it.

**Unit, `iracing-sdk`:**

- `carInWorld` and `calculateRacePositions` count a car at −0.00004 and not one at −1.
- The two reference-car checks do the same.
- `isPlayerInPitStall` over its table: flag `true` / `false` / missing × surface `InPitStall` / `AproachingPits` / `NotInWorld` / missing.

**Unit, the stall reader's consumers:**

- One case per diff (the eight, `flags.ts` and `isPlayerInPits`) on a tick without the flag and a surface of `InPitStall`: each reads the player as in the stall.
- The catalog's `limiterStillMissingOnPitRoad` gate refuses with `getPlayerInPitStall` answering `true`, and admits with `false` and with `null`. Its fixture telemetry carries no `PlayerCarInPitStall`, which proves the raw read is gone. `buildPitCrewDeps` fills the key from the `SimRuntime` member, and `sim-runtime.test.ts`' type test pins the member.
- **Agreement.** One tick sequence is driven through `diffPitLane` and `diffTrafficPitExit`: the stall, a tick without the flag, the flag `false` with the surface still `InPitStall` (the measured lag), then pit lane. Both see the departure on the same tick. Positive control: with `pit-lane.ts` on `?? false`, the tick without the flag publishes `pitStall.departed` and then `pitStall.entered` with the car standing still, while traffic-pit-exit stays in the stall.
- A tick without the flag and a surface of `AproachingPits` after the stall starts the pit-exit episode on the tick `pitStall.departed` publishes.

**Recorded captures:**

- `replay-order-line-20261110.json` (#1682). Its eight forward windows are replayed as live ticks through `stepLiveProgress` and the freeze; the rewind window is left out, since live never rewinds. Through the readings, none of the nine crossings freezes a car or enters `positionJustReleased`, car 4's pit-lane crossing included. Positive controls: on plain sums each of the nine freezes for two ticks, and under today's live policy (no run, `>= 0`) car 4 still does. These are replay frames read as live ones, so they prove the rule and not the live frequency.
- The live capture in *Sim facts*, once recorded, is cut around every crossing into `diff/__fixtures__/line-crossings-live-<date>.json` and replayed through the translator. The replay asserts no freeze at a natural crossing, with each disagreement, its length and any near-zero fraction listed in the fixture README, separately for the AI and the online segment. The longest disagreement measured sets the live `confirmRun`, before the PR when the capture is in by then. The fixture also carries #1572's sector checks.
- The stall capture in *Sim facts*, if it shows a tick without the flag, is cut into a fixture for the agreement test. If it shows none, the README records that.

**Translator (`translator.test.ts`):** in a single-class race, a gain held 3 s, made on the passed car as it crosses the line with its counter leading, publishes `overtake.completed` without `fromRetirement`. Positive control: the same ticks on today's code set it. Count the overtake, standings and gap tests before and after, so a green run is not mistaken for the same tests running.

**Review.** The diff changes the canonical order's input, which is ordinary domain code, so the review is `high`. It also changes a state machine (the freeze's inputs, the live memory and the stall edges), so the second read applies.

**Manual, Niklas.** An offline single-class AI race of about 10 laps with one stop and one replay glance, recording the race-progress capture in *Sim facts* at the same time. What he should notice:

- **Nothing changes:** the Session Info position, the gap and sector calls, the opponent-flag calls, and every pit-stop call (the entry readback, the count-in, the stall and departure, the pit-exit traffic call).
- **Possibly:** a "Nice pass" on a pass made just as the passed car crossed the line, where there was none before. This cannot be staged by hand. The translator test and the capture cover it.
