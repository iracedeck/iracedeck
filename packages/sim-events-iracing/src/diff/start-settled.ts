/**
 * The race start has settled (issue #1924, epic #623): `position.startSettled`,
 * published once per start, part way round the first lap, with the places the
 * player made against the cars that took the start.
 *
 * **The phases.** `waiting` → `armed` → `done`, in the `startSettled` slice
 * (`state.ts`), which this diff alone writes.
 *
 * - **Arming** happens on the green edge: the first tick in a race on which
 *   `isPreGreen` stops holding, after a tick this slice itself saw pre-green
 *   (the same edge for a standing and a rolling start, #647). It arms only when
 *   the player is a starter (`startingSlot` over the start-grid view is not
 *   `null`, `diff/standings.ts`) and, on that green tick, is in the car and off
 *   pit road (`IsOnTrack`, not `OnPitRoad`), with a readable `LapDistPct` to
 *   measure from: armed without one, the first readable tick would count no
 *   travel and the settle would land late, past the give-up point unseen. A green it does not arm on leaves
 *   it waiting with no edge to arm on until the next pre-green tick, so a late
 *   join, a pit-lane start, a garage start, a spectated stint and a race with
 *   no qualifying grid (no view) never publish (the spec's decision 1).
 * - **Measuring.** From the green on it accrues the player's forward
 *   `LapDistPct` travel, folding the S/F wrap the way `diff/pace-laps.ts` does
 *   (a backward step of half a lap or more is the line), and fires once the
 *   accrued distance reaches {@link START_SETTLED_LAP_FRACTION}. Measured from
 *   the green rather than from the line, so nothing depends on where the grid
 *   sits relative to S/F or on how `LapCompleted` moves through a formation.
 *   A small backward jitter counts as no travel.
 * - **Abandoning** (→ `done`, nothing published for this start) on any armed
 *   tick on which the measurement stops being valid: the player on pit road,
 *   out of the car (`IsOnTrack` false) or out of the world
 *   (`PlayerTrackSurface` `NotInWorld`), which covers a lap-one tow or reset;
 *   a one-tick step of more than `TELEPORT_THRESHOLD` (0.05 lap, the #603
 *   bound, `diff/race-finish.ts`) once the wrap is folded, in either
 *   direction, a reset the surface reads missed; and a post-race session
 *   state (`isPostRace`, a one-lap race the leader finishes first). Pit road
 *   is checked before anything is published on the same tick, so nothing is
 *   published on a tick `OnPitRoad` reads true: the proof the start review's
 *   `endsOn: pitLane.entered` (published by `diffPitLane`, which runs earlier
 *   in the tick) relies on.
 * - **A full-course caution does not abandon it.** Whether a start verdict is
 *   heard over a caution is the consumer's policy (#1920 rule 2); a consumer
 *   counting starts wants the settle under a caution too.
 * - **An `Invalid` session state** leaves the slice as it was (it is neither
 *   a restart nor a racing tick), except that an armed start still abandons
 *   on one that shows the player on pit road, out of the car or out of the
 *   world: the next racing tick's step spans the `Invalid` ticks, so a visit
 *   seen only there would otherwise count as travel.
 *   One edge is accepted here and fixed at its root in a follow-up: the
 *   start-grid step still re-records the grid on an `Invalid` tick (the
 *   grid phase counts it as pre-green, `race-order.ts`), so a starter out of
 *   the world on that tick drops out of an armed start's baseline, and its
 *   `previousPosition` and count with it.
 * - **A pre-green tick after the green** (an admin restart of the same
 *   session) returns the slice to `waiting`, from `armed` or `done`, and the
 *   next green edge arms it against the grid the start-grid step keeps for
 *   that start.
 * - **The replay wipe** wipes the slice whole (`state.ts`). Arming needs the
 *   slice to have seen a pre-green tick, so a replay glance on lap one leaves
 *   that start silent, whatever the start-grid view's own lifetime.
 *
 * **A tick without a view** (the start-grid step threw, `null` handed on):
 * nothing is published on it. The measurement itself continues, since neither
 * the accrual nor an abandon check reads the view: keeping the reading lets
 * the next tick fold its travel correctly, and stopping the abandon checks
 * would let a pit visit on such a tick pass unseen. The fire waits for the
 * next tick that has a view, up to {@link START_SETTLED_GIVE_UP_FRACTION}.
 * (The spec's "an armed settle then does nothing that tick", read as:
 * publishes nothing that tick.) A view missing on the green tick itself
 * reads as "not a starter" and that start goes unmeasured: an accepted edge,
 * since from the view alone a step that threw once is not told apart from a
 * race with no qualifying grid, and arming without the starter check would
 * log an abandoned start in every race without one.
 *
 * **The count** (decision 3). At the fire point the grid side is
 * `starterOrder(view)`, the start grid restricted to its starters, and the
 * live side this tick's canonical order (`race-positions.md`). Every car but
 * the player that `classScreenMiss` lets through and that is ranked in both
 * is a place gained when it was ahead on the grid and is behind now, and a
 * place lost the other way round; `places` is gained minus lost. A car that
 * never took the start reads `0` in `starterOrder` and is left out by that
 * alone; a car frozen after a lap-one crash (#603) keeps its anchor rank and
 * counts like any other. Comparing ranks in the overall order gives the same
 * answer as comparing class positions, so nothing here ranks a car or
 * computes a class position: the starter set, the class screen and the slots
 * are all `diff/standings.ts`'s. `previousPosition` / `previousClassPosition`
 * are `startingSlot`'s `overall` / `class`; `position` / `classPosition` come
 * from this tick's order (`playerLiveStanding`). A class field is omitted when
 * it is `0` (cannot be resolved), as `overtake.*` omit theirs.
 *
 * **The player unranked at the fire point.** Nothing fires while the live
 * order does not rank the player, overall, or in a multi-class race in their
 * class (an unreadable class would screen every car out and read as a held
 * position); the slice stays armed, keeps measuring and fires on the first
 * tick that ranks them, the abandon checks still holding meanwhile. It waits
 * only until {@link START_SETTLED_GIVE_UP_FRACTION}: a settle counted later
 * than that would not be the start's, so the start is abandoned there.
 *
 * **`lapsAfterThis`, and the first-lap clock estimate** (decision 4). The full
 * laps the race will run after the current one: the lap side is
 * `resolveLapsRemaining − 1` (`SessionLapsRemainEx` is leader-relative and
 * counts the lap in progress, and on lap one the player is on the leader's
 * lap); `null` with no lap cap. With the clock known (`resolveShownTimeRemainingS`, an expired clock a 0)
 * the time side is estimated here and the two compared by the shared
 * whichever-ends-sooner rule (`resolveBindingLimit`, the verdict companion of
 * `bindingLapsToGo`, `session-limit.ts`): `null` when the time side binds or
 * cannot be estimated. Both sides are counted in the same unit, laps after
 * the current one, as the fuel diff compares them (`fuel-laps-left.ts`): the
 * clock's laps are its seconds left over the pace of the lap so far (seconds
 * since the green over the accrued fraction), less what is left of the
 * player's current lap (`1 − LapDistPct`). A start lap is slower than racing
 * pace and the run to the flag after the clock expires is not counted, so the
 * time side is undercounted, which only moves the verdict towards "the clock
 * binds", away from a count the race will not run.
 *
 * **That estimate is a one-off for the first lap; no other consumer should
 * copy it.** Past lap one the timed-race end model is `leader-finish.ts`
 * (#1405), which predicts the leader's chequered flag from the leader's lap
 * time; it cannot serve here, because on lap one there is no leader lap time
 * worth using (`resolveLeaderLapTimeS` answers `null` before the green, and
 * just after it the leader's last lap can be the parade lap).
 *
 * **Logging.** One info line when the event is published (`Start settled`)
 * and one when a start is abandoned (`Start settle abandoned`), with the
 * reason and the numbers at debug: a line heard once per race is only
 * explained afterwards by the production log (#1284).
 *
 * It reads the start-grid view during the tick and keeps no reference to it,
 * and writes its slice last, after the work that can throw (#1559). The
 * decision record is `docs/superpowers/specs/2026-11-29-issue-623-race-start-review.md`.
 */
import type { SimEventMap, SimEventName } from "@iracedeck/event-bus";
import {
  isPostRace,
  isPreGreen,
  resolveBindingLimit,
  resolveLapsRemaining,
  resolveShownTimeRemainingS,
  SessionState,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";

import { createStartSettledState, type StartSettledState } from "../state.js";
import { TELEPORT_THRESHOLD } from "./race-finish.js";
import { classScreenMiss, isClassId, playerLiveStanding, starterOrder, startingSlot } from "./standings.js";
import type { StartGridView } from "./start-grid.js";
import type { EmitFn } from "./types.js";

/**
 * How far the player drives from the green before the start counts as
 * settled, in laps (issue #623, decision 2): the middle of the issue's 60–75 %
 * band, measured from the green rather than from the line.
 */
export const START_SETTLED_LAP_FRACTION = 0.65;

/**
 * How far past the green a settle that could not be counted is waited for
 * (the player unranked, or no start-grid view), in laps: one full lap. A
 * count taken later would describe the race, not the start, so the start is
 * abandoned there rather than published laps late.
 */
export const START_SETTLED_GIVE_UP_FRACTION = 1;

/**
 * A step in `LapDistPct` of at least half a lap is the S/F line: backward,
 * the fraction wrapping from near 1 to near 0 as the car crosses it
 * (`diff/pace-laps.ts`'s threshold); forward, a car jittering back across it
 * (near 0 to near 1), which folds to a small backward step and counts as no
 * travel.
 *
 * @internal Exported for testing.
 */
export const START_SETTLED_SF_WRAP_THRESHOLD = 0.5;

/** The events {@link diffStartSettled} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const START_SETTLED_EVENTS = ["position.startSettled"] as const satisfies readonly SimEventName[];

/** Why an armed settle was abandoned; logged at debug. */
type AbandonReason = "pit-road" | "out-of-car" | "not-in-world" | "jump" | "post-race" | "not-counted";

/** A usable lap-distance fraction: finite and non-negative (`-1` = invalid). */
function isValidDist(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/** A usable session time: finite and non-negative. */
function readSessionTime(telemetry: TelemetryData): number | null {
  const raw = telemetry.SessionTime;

  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/**
 * The full laps after the current one (decision 4), or `null` when the race
 * has no lap cap, or when the clock's lap estimate is unknown or ends the race
 * first. See the module header for the estimate, a first-lap one-off.
 *
 * @param greenSessionTime - `SessionTime` on the green tick, `null` when it had none
 * @param accrued - Forward travel since the green, in laps
 * @param lapDistPct - The player's `LapDistPct` this tick
 *
 * @internal Exported for testing.
 */
export function resolveLapsAfterThis(
  telemetry: TelemetryData,
  greenSessionTime: number | null,
  accrued: number,
  lapDistPct: number,
): number | null {
  const lapsRemaining = resolveLapsRemaining(telemetry);

  if (lapsRemaining === null) return null;

  const lapSide = Math.max(0, lapsRemaining - 1);
  // An expired clock reads 0, not unknown (`resolveShownTimeRemainingS`): the
  // race then ends after the leader's next crossing, so the clock binds.
  const timeLeft = resolveShownTimeRemainingS(telemetry);

  if (timeLeft === null) return lapSide;

  const sessionTime = readSessionTime(telemetry);
  const sinceGreen = sessionTime !== null && greenSessionTime !== null ? sessionTime - greenSessionTime : null;

  if (sinceGreen === null || !(sinceGreen > 0) || !(accrued > 0)) return null;

  const lapPaceS = sinceGreen / accrued;
  const timeSide = Math.max(0, timeLeft / lapPaceS - (1 - lapDistPct));

  return resolveBindingLimit(lapSide, timeSide) === "laps" ? lapSide : null;
}

/** The count at the fire point (decision 3): the payload, and the two sides of its net for the debug line. */
type SettledCount = { data: SimEventMap["position.startSettled"]["data"]; gained: number; lost: number };

/**
 * Count the places the player made against the starters, and build the
 * payload, or `null` when the live order does not rank the player this tick
 * (overall, or in a multi-class race in their class).
 */
function countPlaces(
  telemetry: TelemetryData,
  view: StartGridView,
  canonicalPositions: readonly number[],
  isMultiClass: boolean,
  playerCarIdx: number,
  lapsAfterThis: number | null,
): SettledCount | null {
  const carClasses = telemetry.CarIdxClass;
  const slot = startingSlot(view, carClasses, playerCarIdx);

  if (slot === null) return null;

  // An unknown player class never places them in class (`playerClassPosition`),
  // which in a multi-class race leaves them unranked. A class that reads as a
  // number but is no class id (the sim's -1) leaves them unranked in any race:
  // the class screen reads it as a class of its own and would drop every car,
  // a held position that was never measured.
  const live = playerLiveStanding(canonicalPositions, carClasses, playerCarIdx, isMultiClass);
  const playerLive = live.overall;
  const playerClass = carClasses?.[playerCarIdx];

  if (playerLive <= 0 || live.effective <= 0) return null;

  if (typeof playerClass === "number" && !isClassId(playerClass)) return null;

  const grid = starterOrder(view);
  const playerGrid = grid[playerCarIdx] ?? 0;
  const span = Math.max(grid.length, canonicalPositions.length);
  let gained = 0;
  let lost = 0;

  for (let carIdx = 0; carIdx < span; carIdx++) {
    if (carIdx === playerCarIdx) continue;

    const gridRank = grid[carIdx] ?? 0;
    const liveRank = canonicalPositions[carIdx] ?? 0;

    if (gridRank <= 0 || liveRank <= 0) continue;

    if (classScreenMiss(carClasses, playerCarIdx, carIdx, isMultiClass) !== null) continue;

    if (gridRank < playerGrid && liveRank > playerLive) gained++;
    else if (gridRank > playerGrid && liveRank < playerLive) lost++;
  }

  const classPosition = live.class;
  const data: SimEventMap["position.startSettled"]["data"] = {
    places: gained - lost,
    previousPosition: slot.overall,
    position: playerLive,
    isMultiClass,
    lapsAfterThis,
  };

  if (slot.class > 0) data.previousClassPosition = slot.class;

  if (classPosition > 0) data.classPosition = classPosition;

  return { data, gained, lost };
}

/**
 * Advance the start-settled state machine one tick, and publish
 * `position.startSettled` when the start has settled (see the module header).
 *
 * @param slice - The `startSettled` slice, this diff's own
 * @param startGrid - The start-grid step's view this tick (`diff/start-grid.ts`), `null` before any grid tick or when that step threw; read now, never kept
 * @param canonicalPositions - This tick's canonical order (`race-positions.md`), 1-based ranks by carIdx
 * @param isRaceSession - Whether the session is a race; outside one the slice is cleared and nothing runs
 * @param isMultiClass - Whether the race has more than one class: places, and the ranking the fire needs, are in class then
 * @param playerCarIdx - The player's car index
 * @param logger - The translator's `StartSettled` scope
 */
export function diffStartSettled(
  slice: StartSettledState,
  telemetry: TelemetryData,
  startGrid: StartGridView | null,
  canonicalPositions: readonly number[],
  isRaceSession: boolean,
  isMultiClass: boolean,
  playerCarIdx: number,
  emit: EmitFn<(typeof START_SETTLED_EVENTS)[number]>,
  logger: ILogger = silentLogger,
): void {
  if (!isRaceSession) {
    Object.assign(slice, createStartSettledState());

    return;
  }

  // An `Invalid` session state claims nothing: telemetry settling after a
  // connect, or a blip. `isPreGreen` counts it as pre-green, but taken as one
  // here a mid-race blip would read as an admin restart, and the next racing
  // tick as a green edge armed against the qualifying grid the start-grid step
  // re-records on such a tick, publishing a "start" mid-race. The slice is
  // left as it was, as the translator's fresh-connect gate does (#604), with
  // one exception: an armed start still watches the car. The next racing
  // tick measures its step from the last racing reading, so a pit visit (or
  // the player out of the car or the world) seen only on `Invalid` ticks
  // would otherwise count as travel; an `Invalid` tick showing one abandons
  // the start.
  if (telemetry.SessionState === SessionState.Invalid) {
    const unseen = slice.phase === "armed" ? carAbandonReason(telemetry) : null;

    if (unseen !== null) abandonStart(slice, unseen, slice.accrued, 0, null, logger);

    return;
  }

  // A pre-green tick: before the start, or an admin restart of this session
  // after its green. Either way a new start is coming; wait for its edge.
  if (isPreGreen(telemetry)) {
    if (slice.phase !== "waiting") logger.debug(`pre-green tick while ${slice.phase}: waiting for the next green`);

    Object.assign(slice, createStartSettledState(), { lastTickPreGreen: true });

    return;
  }

  if (slice.phase === "waiting") {
    if (slice.lastTickPreGreen) armOnGreen(slice, telemetry, startGrid, playerCarIdx, logger);

    return;
  }

  if (slice.phase === "done") return;

  measureArmed(slice, telemetry, startGrid, canonicalPositions, isMultiClass, playerCarIdx, emit, logger);
}

/** The green edge: arm when the player started and is in the car off pit road, else wait for the next pre-green tick. */
function armOnGreen(
  slice: StartSettledState,
  telemetry: TelemetryData,
  startGrid: StartGridView | null,
  playerCarIdx: number,
  logger: ILogger,
): void {
  const notArmed =
    startingSlot(startGrid, telemetry.CarIdxClass, playerCarIdx) === null
      ? "the player is not a starter"
      : telemetry.IsOnTrack !== true
        ? "the player is not in the car"
        : telemetry.OnPitRoad === true
          ? "the player is on pit road"
          : !isValidDist(telemetry.LapDistPct)
            ? "the player's lap distance is unreadable"
            : null;

  if (notArmed !== null) {
    logger.debug(`green: not armed, ${notArmed}`);
    slice.lastTickPreGreen = false;

    return;
  }

  const lapDistPct = telemetry.LapDistPct;
  const greenSessionTime = readSessionTime(telemetry);

  logger.debug(
    `green: armed (lapDistPct=${isValidDist(lapDistPct) ? lapDistPct.toFixed(4) : "unreadable"}, sessionTime=${greenSessionTime ?? "unreadable"})`,
  );
  Object.assign(slice, {
    phase: "armed",
    lastTickPreGreen: false,
    greenSessionTime,
    accrued: 0,
    lastLapDistPct: isValidDist(lapDistPct) ? lapDistPct : null,
  } satisfies StartSettledState);
}

/** An armed tick: the abandon checks, the accrual, and the fire once the start has settled. */
function measureArmed(
  slice: StartSettledState,
  telemetry: TelemetryData,
  startGrid: StartGridView | null,
  canonicalPositions: readonly number[],
  isMultiClass: boolean,
  playerCarIdx: number,
  emit: EmitFn<(typeof START_SETTLED_EVENTS)[number]>,
  logger: ILogger,
): void {
  const lapDistPct = telemetry.LapDistPct;
  const reading = isValidDist(lapDistPct) ? lapDistPct : null;
  let step = 0;

  if (reading !== null && slice.lastLapDistPct !== null) {
    step = reading - slice.lastLapDistPct;

    if (step <= -START_SETTLED_SF_WRAP_THRESHOLD) step += 1;
    else if (step >= START_SETTLED_SF_WRAP_THRESHOLD) step -= 1;
  }

  const abandon: AbandonReason | null = isPostRace(telemetry)
    ? "post-race"
    : (carAbandonReason(telemetry) ?? (Math.abs(step) > TELEPORT_THRESHOLD ? "jump" : null));

  if (abandon !== null) {
    abandonStart(slice, abandon, slice.accrued, step, reading, logger);

    return;
  }

  // An unreadable reading keeps the last one, so the next readable tick's step
  // spans the whole gap; a gap longer than `TELEPORT_THRESHOLD` abandons the
  // start as a jump above, since the measurement cannot vouch for travel it
  // did not see.
  const accrued = slice.accrued + Math.max(0, step);
  const lastLapDistPct = reading ?? slice.lastLapDistPct;

  // Past the give-up point nothing is counted, even on the tick that first
  // ranks the player: a count taken there would describe the race.
  if (accrued >= START_SETTLED_GIVE_UP_FRACTION) {
    abandonStart(slice, "not-counted", accrued, step, reading, logger);

    return;
  }

  if (accrued >= START_SETTLED_LAP_FRACTION && startGrid !== null && reading !== null) {
    const lapsAfterThis = resolveLapsAfterThis(telemetry, slice.greenSessionTime, accrued, reading);
    const counted = countPlaces(telemetry, startGrid, canonicalPositions, isMultiClass, playerCarIdx, lapsAfterThis);

    if (counted !== null) {
      const { data, gained, lost } = counted;

      emit({ event: "position.startSettled", data });
      logger.info("Start settled");
      logger.debug(
        `settled: places=${data.places} (gained=${gained}, lost=${lost}), P${data.previousPosition}→P${data.position}` +
          `, class P${data.previousClassPosition ?? "-"}→P${data.classPosition ?? "-"}, multiClass=${isMultiClass}` +
          `, accrued=${accrued.toFixed(4)}, lapsAfterThis=${data.lapsAfterThis ?? "null"}`,
      );
      Object.assign(slice, createStartSettledState(), { phase: "done" });

      return;
    }
    // The player unranked this tick: stay armed and retry on the next. No
    // line here, which would repeat on every tick it lasts.
  }

  slice.accrued = accrued;
  slice.lastLapDistPct = lastLapDistPct;
}

/** Why the car's own state ends an armed start (pit road, out of the car, out of the world), or `null` when it does not. */
function carAbandonReason(telemetry: TelemetryData): AbandonReason | null {
  if (telemetry.OnPitRoad === true) return "pit-road";

  if (telemetry.IsOnTrack !== true) return "out-of-car";

  if (telemetry.PlayerTrackSurface === TrkLoc.NotInWorld) return "not-in-world";

  return null;
}

/** End this start without publishing: one info line, the reason and the numbers at debug. */
function abandonStart(
  slice: StartSettledState,
  reason: AbandonReason,
  accrued: number,
  step: number,
  reading: number | null,
  logger: ILogger,
): void {
  logger.info("Start settle abandoned");
  logger.debug(
    `abandoned: ${reason} (accrued=${accrued.toFixed(4)}, step=${step.toFixed(4)}, lapDistPct=${reading ?? "unreadable"})`,
  );
  Object.assign(slice, createStartSettledState(), { phase: "done" });
}
