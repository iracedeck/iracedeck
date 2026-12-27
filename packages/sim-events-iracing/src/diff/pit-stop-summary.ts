/**
 * What a pit stop did (issue #1883): whether fuel went in and whether tires
 * were changed.
 *
 * Emits `pitStop.completed` once per trip through the pit lane that held a
 * stop, on the tick of `pitLane.exited` and behind it. What is gathered is kept
 * per trip, not per stall visit: the car may leave its box and come back on one
 * trip, and `PlayerCarInPitStall` was seen reading false for up to 0.8 s in the
 * middle of a stop (recordings of 2026-12-25), so a stall visit is not a stop.
 *
 * **What is a stop.** The car drove into its box from the circuit, which is
 * the shared rule's answer (`diff/stall-visit.ts`: never a garage start, a tow
 * or a reset), and stood still in it at some point. Driving through the box
 * without stopping is not one (`tire-temps-stops-20261011` holds such a pass of
 * 0.7 s). A trip the driver does not drive out of publishes nothing: leaving
 * the car, or the car leaving the world, ends it, so a stop with a driver
 * change is neither driver's.
 *
 * **Tires.** A tire request in `PitSvFlags` that was set while the car was in
 * its box and cleared while it was still there. iRacing clears them one by one
 * as each tire is done, or all together a second after the car stops; both are
 * in the committed captures. So this says that tire service began. The
 * `…TiresUsed` counters do not move at a stop (#1108). A driver who
 * takes a request back in the box reads as a change too, which is rare and
 * accepted; `PitstopActive` may tell the two apart, but the capture with all
 * four cleared together does not hold it.
 *
 * **Fuel.** `FuelLevel` rose by {@link REFUEL_MIN_RISE_LITRES} in the box. The
 * request flag cannot say it, since it is cleared when a driver takes the
 * request back too. The level starts rising before the service status changes,
 * so the baseline is the lowest reading since the car came into its box.
 *
 * A reading missing on any tick in the box turns that half's "no" into `null`:
 * the sim did not say. A "yes" that was seen stands. A tick that does not say
 * where the car is, or whether the driver is in it, is such a tick too: it is
 * no sign of having left, so it does not end the trip.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import { hasFlag, PitSvFlags, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";

import type { PitStopSummaryState, PitStopTrip } from "../state.js";
import { PIT_STATUS_MOVEMENT_SPEED_MPS } from "./pit-status.js";
import type { StallVisit } from "./stall-visit.js";
import type { EmitFn, PendingEvent } from "./types.js";

/**
 * How far (litres) `FuelLevel` must rise in the box to count as refuelling. The
 * smallest recorded fill was 2.0 l, and no rise outside the box exceeded 0.01 l
 * (2026-12-25, one combustion car). An electric car is not recorded.
 *
 * @internal Exported for testing.
 */
export const REFUEL_MIN_RISE_LITRES = 0.5;

/** The four tire requests of `PitSvFlags`. */
const TIRE_REQUESTS = [
  PitSvFlags.LFTireChange,
  PitSvFlags.RFTireChange,
  PitSvFlags.LRTireChange,
  PitSvFlags.RRTireChange,
] as const;

function has(pending: ReadonlyArray<PendingEvent>, event: PendingEvent["event"]): boolean {
  return pending.some((p) => p.event === event);
}

function finite(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function newTrip(): PitStopTrip {
  return {
    inBox: false,
    stoodStill: false,
    lastRequests: null,
    tiresChanged: false,
    requestsMissed: false,
    lowestFuel: null,
    refuelled: false,
    fuelMissed: false,
  };
}

/** Fold one tick in the box into the trip. */
function gather(trip: PitStopTrip, telemetry: TelemetryData, standing: boolean): void {
  if (standing) trip.stoodStill = true;

  const requests = finite(telemetry.PitSvFlags);

  if (requests === null) {
    trip.requestsMissed = true;
  } else {
    const before = trip.lastRequests;

    if (before !== null && TIRE_REQUESTS.some((tire) => hasFlag(before, tire) && !hasFlag(requests, tire))) {
      trip.tiresChanged = true;
    }

    trip.lastRequests = requests;
  }

  const fuel = finite(telemetry.FuelLevel);

  if (fuel === null) {
    trip.fuelMissed = true;
  } else {
    trip.lowestFuel = Math.min(trip.lowestFuel ?? fuel, fuel);

    if (fuel - trip.lowestFuel >= REFUEL_MIN_RISE_LITRES) trip.refuelled = true;
  }
}

/** A half of the answer: seen, not seen, or not readable. */
function answer(seen: boolean, missed: boolean): boolean | null {
  if (seen) return true;

  return missed ? null : false;
}

/** The events {@link diffPitStopSummary} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const PIT_STOP_SUMMARY_EVENTS = ["pitStop.completed"] as const satisfies readonly SimEventName[];

/**
 * `stallVisit` is the tick's answer from `updateStallVisit`, which the caller
 * resolves once per tick and hands to every consumer.
 */
export function diffPitStopSummary(
  slice: PitStopSummaryState,
  telemetry: TelemetryData,
  emit: EmitFn<(typeof PIT_STOP_SUMMARY_EVENTS)[number]>,
  pending: ReadonlyArray<PendingEvent>,
  stallVisit: StallVisit,
): void {
  if (has(pending, "pitLane.entered")) slice.trip = newTrip();

  const { IsOnTrack: isOnTrack, PlayerTrackSurface: surface } = telemetry;

  if (isOnTrack !== false && surface !== TrkLoc.NotInWorld && (isOnTrack == null || surface == null)) {
    // Unread, and with the lane's exit on the same tick, unread for good.
    if (has(pending, "pitLane.exited")) slice.trip = null;
    else if (slice.trip && (slice.trip.inBox || stallVisit.driveIn)) {
      slice.trip.fuelMissed = true;
      slice.trip.requestsMissed = true;
    }

    return;
  }

  // Out of the car or out of the world ends the trip, ahead of the exit edge:
  // getting out in the box drops `OnPitRoad`, which reads as leaving the lane.
  if (!isOnTrack || surface === TrkLoc.NotInWorld) {
    slice.trip = null;

    return;
  }

  const trip = slice.trip;

  if (trip === null) return;

  const speed = finite(telemetry.Speed);
  const standing = speed !== null && Math.abs(speed) <= PIT_STATUS_MOVEMENT_SPEED_MPS;

  const atBox = stallVisit.driveIn && !stallVisit.departed;
  // In the box, or still where it stood in the box while the stall flag
  // flickers. With the speed unread too, nothing says the car has left.
  const inBox = atBox || (trip.inBox && (standing || speed === null));

  if (inBox && !atBox && !standing) {
    // It may be on its way, so nothing is gathered: the tick is a missed one.
    trip.fuelMissed = true;
    trip.requestsMissed = true;
  } else if (inBox) {
    gather(trip, telemetry, standing);
  } else {
    // A tire request changed on the way back to the box is not service. The
    // fuel baseline stays: nothing but the box raises the level.
    trip.lastRequests = null;
  }

  trip.inBox = inBox;

  if (!has(pending, "pitLane.exited")) return;

  slice.trip = null;

  if (!trip.stoodStill) return;

  emit({
    event: "pitStop.completed",
    data: {
      refuelled: answer(trip.refuelled, trip.fuelMissed),
      tiresChanged: answer(trip.tiresChanged, trip.requestsMissed),
    },
  });
}
