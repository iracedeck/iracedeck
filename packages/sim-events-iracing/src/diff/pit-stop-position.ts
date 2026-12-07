/**
 * The player's position once it has settled after a pit stop in a race
 * (issue #1756): `position.pitStopSettled`, published once per stop the car
 * drove into its stall, {@link PIT_STOP_POSITION_SETTLE_MS} after it rejoined
 * the circuit, with the positions before the pit lane and now. And the hold:
 * from the pit-lane entry to that reading, the stop owns every position change,
 * so the overtake diff is held (decision 6). The decision record is
 * `docs/superpowers/specs/2026-11-22-issue-1756-pit-stop-losses.md`.
 *
 * **The stop window.** One window at a time, in the `pitStopPosition` slice
 * (`state.ts`), which this diff alone writes.
 *
 * - **On the racing surface** means the player in the car (`IsOnTrack`),
 *   `PlayerTrackSurface` a circuit surface (`isRacingSurface`) and `OnPitRoad`
 *   false. On every such tick past the green the player's position is recorded:
 *   overall from the canonical order, the class position from its class
 *   projection (`playerLiveStanding`, `diff/standings.ts`), never
 *   `PlayerCarClassPosition` (`race-positions.md`).
 * - **It opens** in a race past the green (`isPreGreen` false), with the player
 *   in the car, on the first tick the player is in the pit lane
 *   (`playerInPitLane`, `diff/track-surface.ts`) after a tick on the racing
 *   surface (decision 1). The entry position is the last racing tick's,
 *   copied then, so a place lost braking down the approach lane counts as the
 *   stop's. A tow (`OnTrack → NotInWorld → InPitStall`) and a pit-lane start
 *   never open one: the tick before the pit lane is not on the racing surface.
 * - **`stopped`** latches on any tick of the window whose stall visit is a
 *   drive-in (`StallVisit.driveIn`, `diff/stall-visit.ts`, decision 2). With no
 *   stall visit that tick (`null`: its step threw) nothing is latched, and the
 *   window still holds.
 * - **The rejoin edge** is the first tick of the window back on the racing
 *   surface (decision 3): the blend line, where the exit lane meets the
 *   circuit, read from the player's own surface, which reads `AproachingPits`
 *   through the exit lane. A car on the racing surface is out of its stall, so
 *   the edge is always after the stall departure, and it needs no departure
 *   edge (`diffPitLane` publishes none when the car leaves its box and pit road
 *   on one tick). A window that has not stopped (a drive-through, an aborted
 *   entry) closes there with no event.
 * - **The reading** is taken on the first tick at least
 *   {@link PIT_STOP_POSITION_SETTLE_MS} after the rejoin edge, on the tick
 *   clock `now` (decision 4), and publishes for a loss, a gain and no change
 *   alike. Then the window closes. When the canonical order does not rank the
 *   player then, or did not on the entry tick, it closes with no event: an
 *   unranked position is not a fact to report.
 * - **A second pit entry** before the reading continues the window: it keeps
 *   the entry position and `stopped`, and its rejoin edge is cleared, so one
 *   reading covers the whole visit, ten seconds after the final rejoin.
 *
 * **Closing with no event** on any tick of the window (decision 4): a
 * full-course caution (`Caution` or `CautionWaving`, the overtake diff's
 * full-course bits, never the local yellows); the car out of the world
 * (`PlayerTrackSurface` `NotInWorld`, a tow or a reset); the player out of
 * the car (`IsOnTrack` false); a pre-green tick (an admin restart: the stop's
 * positions and the grid's are not one race); the session leaving race. A
 * session change and a disconnect recreate the state.
 *
 * **The garage exit** (decision 4). Leaving the car is a replay entry the
 * translator's guard swallows, so this diff never sees the ticks out of the
 * car. The replay wipe keeps the slice (`resetPitStopPositionForReplay`) and
 * marks it, and the first tick this diff runs on after that is the first live
 * tick back: a car then in its box without a drive-in stall visit was placed
 * there by the garage's "Drive", and the window is abandoned; so is a car
 * standing still anywhere in the pit lane, since the box signals can lag the
 * pit-road edge by a tick (#1201) and a car can appear in the approach zone
 * straight out of the garage. A car moving on the circuit or in the pit lane
 * only glanced at a replay, and the window continues. A missing `Speed` never
 * reads as standing still (#574), nor as moving: the window continues but
 * marks nothing, so the stall it reaches next reads as no drive-in. The wipe also recreates the stall-visit
 * latch, so a window that comes back still moving in the pit lane before its
 * stop marks itself (`stallAfterReplay`) and latches `stopped` on
 * `PlayerCarInPitStall` alone: it saw the car drive down the lane, and a
 * garage exit before the box would be caught by the next first live tick.
 * The box is read by the stall visit's placement signature,
 * `PlayerCarInPitStall` or a `PlayerTrackSurface` of `InPitStall`.
 *
 * **A replay stretch while the order holds a car** closes an open window with
 * no event (`keepPitStopPositionAcrossReplay`). The canonical order ranks a
 * disconnected or towed car at its last known score (`positionFrozen`,
 * `diff/race-finish.ts`), and the replay wipe recreates that memory, so after
 * the stretch such a car is ranked anew or left out: the entry position and
 * the reading would come from two different orders (decision 5 counts a car
 * that retires during the stop the same way at both). A car towed while the
 * replay is on screen is the one case the wipe cannot see: its tow is in the
 * swallowed ticks, and the order after the stretch seeds it at its box.
 *
 * **A replay glance from the box is an accepted edge** (epic #1923's ruling).
 * The stall-visit latch is itself wiped at the replay, so a car that sat still
 * in its box mid-stop while the driver glanced at a replay reads, on the first
 * live tick back, exactly as a garage exit and "Drive" do: in the box, not
 * driven there. That window is abandoned too: the stop gets no line, never a
 * wrong one (counting it would announce places the spec gives to leaving the
 * car). The swallowed replay ticks are where the two could differ. The capture
 * that would show it is a `pnpm telemetry-watch` recording of (i) a replay
 * glance while stationary in the box mid-stop and (ii) a garage exit plus
 * "Drive" mid-stop, keeping `IsReplayPlaying`, `IsOnTrack`,
 * `PlayerCarInPitStall`, `PlayerTrackSurface` and the player's
 * `CarIdxTrackSurface`, `SessionTime` and `PlayerCarPitSvStatus`. If the two
 * differ on a field the replay guard could record, a later issue can carry it.
 *
 * **An `Invalid` session state** (telemetry settling after a connect, or a
 * blip; `isPreGreen` counts it) opens nothing and records no position, and it
 * does not close an open window as a pre-green tick would, nor take the
 * reading: a reading due on one waits for the next valid tick, so the
 * published position never comes from a settling order. An open window
 * otherwise runs through it as on any tick. A reading due while session info
 * cannot say whether the race is multi-class (`isMultiClass` `null`) waits
 * the same way, so the payload never names the overall projection for a
 * multi-class race.
 *
 * **The hold** is the return value: true from the opening tick to the closing
 * tick, both included, for every window, stopped or not. While it is true the
 * overtake diff resets and returns as it does on pit road, so it seeds again,
 * silently, on the first tick after the window closes.
 *
 * **Nothing is published on a tick the player is in the pit lane**: a window
 * opens only on such a tick, and an open window clears its rejoin edge on one
 * before any reading. That is what lets the line `pitLane.entered` ends
 * (published by `diffPitLane`, earlier in the tick) be triggered by this later
 * stage (`race-engineer-wiring`'s `ends-on-order.test.ts` exemption).
 *
 * **Logging.** One info line when the event is published (`Pit stop position
 * settled`) and one when a window closes without it (`Pit stop window
 * closed`), with the reason and the numbers at debug: a line heard once a stop
 * is explained afterwards only by the production log (#1284).
 *
 * It writes its slice last, after the work that can throw (#1559).
 */
import type { SimEventMap, SimEventName } from "@iracedeck/event-bus";
import { Flags, hasFlag, isPreGreen, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";

import { createPitStopPositionState, type PitStopPositionState, resetPitStopPositionForReplay } from "../state.js";
import type { StallVisit } from "./stall-visit.js";
import { playerLiveStanding } from "./standings.js";
import { isRacingSurface, playerInPitLane } from "./track-surface.js";
import type { EmitFn } from "./types.js";

/**
 * How long after the rejoin edge the position is read (issue #1756, decision
 * 4): Niklas's ten seconds, measured from the blend line, past the pit-exit
 * traffic calls and the exit readback.
 */
export const PIT_STOP_POSITION_SETTLE_MS = 10_000;

/** The events {@link diffPitStopPosition} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const PIT_STOP_POSITION_EVENTS = ["position.pitStopSettled"] as const satisfies readonly SimEventName[];

/** Why a window closed without publishing; logged at debug. */
type CloseReason =
  | "not-race"
  | "pre-green"
  | "out-of-car"
  | "not-in-world"
  | "caution"
  | "placed"
  | "order-rebased"
  | "not-stopped"
  | "unranked";

/**
 * At or below this speed (m/s) the car stands still for the garage check on
 * the first live tick after a replay stretch: the garage's "Drive" places the
 * car at rest, and a car the driver is moving down the pit lane is well above
 * it.
 */
const PLACED_AT_REST_SPEED_MPS = 0.5;

/** This tick's `Speed`, or `null` when the sim gave none to read. */
function speedOf(telemetry: TelemetryData): number | null {
  const speed = telemetry.Speed;

  return typeof speed === "number" && Number.isFinite(speed) ? Math.abs(speed) : null;
}

/** The car stands still; a missing `Speed` never does, so absent telemetry cannot abandon a window (#574). */
function standsStill(telemetry: TelemetryData): boolean {
  const speed = speedOf(telemetry);

  return speed !== null && speed <= PLACED_AT_REST_SPEED_MPS;
}

/** The car moves; a missing `Speed` never does, so absent telemetry cannot stand in for a drive down the lane. */
function moves(telemetry: TelemetryData): boolean {
  const speed = speedOf(telemetry);

  return speed !== null && speed > PLACED_AT_REST_SPEED_MPS;
}

/** A full-course caution: the overtake diff's full-course bits, without the local yellows. */
function isFullCourseCaution(telemetry: TelemetryData): boolean {
  const flags = telemetry.SessionFlags ?? 0;

  return hasFlag(flags, Flags.Caution) || hasFlag(flags, Flags.CautionWaving);
}

/** The player in the car on a circuit surface, off pit road: the rule a window opens after and rejoins on. */
function isOnRacingSurface(telemetry: TelemetryData): boolean {
  return telemetry.IsOnTrack === true && isRacingSurface(telemetry.PlayerTrackSurface) && telemetry.OnPitRoad !== true;
}

/**
 * Why the car's state, or the race's, closes an open window this tick, or
 * `null` when it continues. `invalid` ticks never close it as pre-green.
 */
function closeReasonOf(
  telemetry: TelemetryData,
  stallVisit: StallVisit | null,
  firstTickAfterReplay: boolean,
  invalid: boolean,
): CloseReason | null {
  if (!invalid && isPreGreen(telemetry)) return "pre-green";

  if (telemetry.IsOnTrack !== true) return "out-of-car";

  if (telemetry.PlayerTrackSurface === TrkLoc.NotInWorld) return "not-in-world";

  if (isFullCourseCaution(telemetry)) return "caution";

  // The garage's "Drive" places the car at rest in its box. The box is the
  // stall visit's own placement signature (`updateStallVisit`, step 2), either
  // read alone; and since those can lag the pit-road edge (#1201), a car
  // standing still anywhere in the pit lane counts as placed too.
  const inBox = telemetry.PlayerCarInPitStall === true || telemetry.PlayerTrackSurface === TrkLoc.InPitStall;
  const placed = inBox || (playerInPitLane(telemetry) && standsStill(telemetry));

  if (firstTickAfterReplay && placed && stallVisit?.driveIn !== true) return "placed";

  return null;
}

/**
 * Advance the stop window one tick, publish `position.pitStopSettled` when a
 * stop's position has settled, and answer whether the window holds the
 * overtake diff this tick (see the module header).
 *
 * @param slice - The `pitStopPosition` slice, this diff's own
 * @param stallVisit - This tick's stall visit (`updateStallVisit`, `diff/stall-visit.ts`), `null` when that step threw: nothing is latched then
 * @param canonicalPositions - This tick's canonical order (`race-positions.md`), 1-based ranks by carIdx
 * @param isRaceSession - Whether the session is a race; outside one the slice is cleared and nothing opens
 * @param isMultiClass - Whether the race has more than one class, carried on the payload; `null` when session info cannot say, and a reading then waits
 * @param playerCarIdx - The player's car index
 * @param now - The translator's tick clock (ms)
 * @param logger - The translator's `PitStopPosition` scope
 * @returns `heldForPitStop`: whether a window was open on this tick
 */
export function diffPitStopPosition(
  slice: PitStopPositionState,
  telemetry: TelemetryData,
  stallVisit: StallVisit | null,
  canonicalPositions: readonly number[],
  isRaceSession: boolean,
  isMultiClass: boolean | null,
  playerCarIdx: number,
  now: number,
  emit: EmitFn<(typeof PIT_STOP_POSITION_EVENTS)[number]>,
  logger: ILogger = silentLogger,
): boolean {
  if (!isRaceSession) {
    const wasOpen = slice.open;

    if (wasOpen) logClose(slice, "not-race", logger);

    Object.assign(slice, createPitStopPositionState());

    return wasOpen;
  }

  const invalid = telemetry.SessionState === SessionState.Invalid;
  const racingTick = !invalid && !isPreGreen(telemetry) && isOnRacingSurface(telemetry);
  const standing = playerLiveStanding(canonicalPositions, telemetry.CarIdxClass, playerCarIdx, isMultiClass === true);
  const next: PitStopPositionState = { ...slice, firstTickAfterReplay: false };

  // An `Invalid` tick claims nothing: it neither is nor breaks a run of racing
  // ticks, so the last racing tick before it still counts.
  if (!invalid) next.lastTickRacing = racingTick;

  if (racingTick) {
    next.lastRacingPosition = standing.overall;
    next.lastRacingClassPosition = standing.class;
  }

  if (!slice.open) {
    const opens =
      !invalid &&
      !isPreGreen(telemetry) &&
      telemetry.IsOnTrack === true &&
      slice.lastTickRacing &&
      playerInPitLane(telemetry);

    if (!opens) {
      Object.assign(slice, next);

      return false;
    }

    // The entry position is the last racing tick's: this tick is in the pit lane.
    next.open = true;
    next.entryPosition = slice.lastRacingPosition;
    next.entryClassPosition = slice.lastRacingClassPosition;
    next.stopped = false;
    next.rejoinedAt = null;
    logger.debug(`window opened: entry P${next.entryPosition}, class P${next.entryClassPosition || "-"}`);
  }

  const closeReason = closeReasonOf(telemetry, stallVisit, slice.firstTickAfterReplay, invalid);

  if (closeReason !== null) {
    closeWindow(slice, next, closeReason, logger);

    return true;
  }

  // Back from a replay stretch still moving in the pit lane before the stop:
  // the wipe recreated the stall-visit latch, so the stall reached next reads
  // as no drive-in although this window saw the car drive down the lane to it.
  if (slice.firstTickAfterReplay && !next.stopped && playerInPitLane(telemetry) && moves(telemetry)) {
    next.stallAfterReplay = true;
  }

  if (stallVisit?.driveIn === true || (next.stallAfterReplay && telemetry.PlayerCarInPitStall === true)) {
    next.stopped = true;
  }

  // A tick in the pit lane is never read on: a second entry before the reading
  // continues the window and clears its rejoin edge.
  if (playerInPitLane(telemetry)) {
    next.rejoinedAt = null;
    Object.assign(slice, next);

    return true;
  }

  if (next.rejoinedAt === null && isOnRacingSurface(telemetry)) {
    if (!next.stopped) {
      closeWindow(slice, next, "not-stopped", logger);

      return true;
    }

    next.rejoinedAt = now;
    logger.debug("rejoined the circuit after a stop");
  }

  if (
    !invalid &&
    isMultiClass !== null &&
    next.rejoinedAt !== null &&
    now - next.rejoinedAt >= PIT_STOP_POSITION_SETTLE_MS
  ) {
    const entry = { overall: next.entryPosition, class: next.entryClassPosition };

    if (entry.overall <= 0 || standing.overall <= 0) {
      closeWindow(slice, next, "unranked", logger);

      return true;
    }

    const data: SimEventMap["position.pitStopSettled"]["data"] = {
      previousPosition: entry.overall,
      position: standing.overall,
      isMultiClass,
    };

    if (entry.class > 0) data.previousClassPosition = entry.class;

    if (standing.class > 0) data.classPosition = standing.class;

    emit({ event: "position.pitStopSettled", data });
    logger.info("Pit stop position settled");
    logger.debug(
      `settled: P${data.previousPosition}→P${data.position}, class P${data.previousClassPosition ?? "-"}→P${data.classPosition ?? "-"}, multiClass=${isMultiClass}`,
    );
    Object.assign(slice, resetWindow(next));

    return true;
  }

  Object.assign(slice, next);

  return true;
}

/**
 * The slice as the replay wipe keeps it (issue #1756): what
 * {@link resetPitStopPositionForReplay} keeps, unless a window is open while
 * the canonical order holds a car at its last known score (`orderHoldsCars`,
 * the translator's `positionFrozen` before the wipe). The wipe recreates that
 * memory, so the entry position and the reading would compare two orders: the
 * window closes with no event instead (the module header).
 *
 * @param slice - The `pitStopPosition` slice before the wipe
 * @param orderHoldsCars - Whether the canonical order holds any car at its last known score
 * @param logger - The translator's `PitStopPosition` scope
 */
export function keepPitStopPositionAcrossReplay(
  slice: PitStopPositionState,
  orderHoldsCars: boolean,
  logger: ILogger = silentLogger,
): PitStopPositionState {
  if (slice.open && orderHoldsCars) {
    logClose(slice, "order-rebased", logger);

    return createPitStopPositionState();
  }

  return resetPitStopPositionForReplay(slice);
}

/** The slice with its window closed, keeping the racing-tick record. */
function resetWindow(next: PitStopPositionState): PitStopPositionState {
  return {
    ...createPitStopPositionState(),
    lastTickRacing: next.lastTickRacing,
    lastRacingPosition: next.lastRacingPosition,
    lastRacingClassPosition: next.lastRacingClassPosition,
  };
}

/** Close the window without publishing: one info line, the reason and the numbers at debug. */
function closeWindow(
  slice: PitStopPositionState,
  next: PitStopPositionState,
  reason: CloseReason,
  logger: ILogger,
): void {
  logClose(next, reason, logger);
  Object.assign(slice, resetWindow(next));
}

function logClose(window: PitStopPositionState, reason: CloseReason, logger: ILogger): void {
  logger.info("Pit stop window closed");
  logger.debug(
    `closed: ${reason} (entry P${window.entryPosition}, stopped=${window.stopped}, rejoinedAt=${window.rejoinedAt ?? "-"})`,
  );
}
