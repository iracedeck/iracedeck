/**
 * How the car reached its pit stall (issues #1108, #254).
 *
 * A car placed in its stall — a garage "Drive", a tow, a reset — enters and
 * leaves the box on the same stall edges as one that stopped there, so those
 * edges alone cannot tell a pit stop from a placement. This module tells them
 * apart by where the car came from: a stall visit is a **drive-in** only when
 * the car was last seen driving on the circuit and reached its box down pit
 * road. A garage start and a tow both reach the box from a not-on-track /
 * not-in-world state, so neither is a stop (maintainer ruling on #1108).
 *
 * The rule was `diffTireWear`'s own until #254 hoisted it here:
 * `updateStallVisit` runs once per tick and a consumer is handed the
 * {@link StallVisit} it returns. The last-stop tire temperatures
 * (`diff/tire-temps.ts`) do not ask whether a visit is a stop — a tow is a
 * reading for them — and share only this module's definition of driving on the
 * circuit, `isDrivingOnCircuit`.
 *
 * The pit-stop position diff (#1756) asks a second question: when the car was
 * last on the circuit, did it come down the pit lane from there, or was it put
 * in its box, a tow or a reset? It cannot answer that itself, since it can miss
 * the drive down the lane (a run of `Invalid` session states, an order that
 * threw), while this step runs on every live tick: {@link StallVisit.arrival}.
 * It is not `driveIn`: that also reads false while the stall flag lags the box
 * surface, about half a second of every stop, and for a reset from the pit
 * lane, which is still that visit.
 *
 * One step per tick, keyed off the per-tick `pending` queue (so it runs after
 * `diffPitLane`, whose edges it reads):
 *
 *   1. `droveOnCircuit` — set on a tick the car is driving on the
 *      circuit, cleared when the driver is out of the car or the car is out of
 *      the world, untouched on pit road so it survives the drive down the lane,
 *      and on a tick that does not say either, which is no sign of having left.
 *   2. `pitLane.entered` — clears the flag when the car arrived on pit road
 *      already in its box: a tow or a teleport, never a drive-in.
 *   3. `pitStall.entered` — latches whether this stall visit is a drive-in.
 *   4. `pitStall.departed` — the visit's last tick; the latch is released
 *      behind the answer of that tick.
 *   5. `place` and `arrival` — where the car was when last
 *      seen in the world, and how it got from the circuit to the pits. Decided
 *      on the first tick in the pits after the circuit and kept until the next
 *      one, whatever the car does between its box and the lane. Off the car's
 *      own place, not the pit edges.
 */
import { isPlayerInPitStall, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";

import type { StallArrival, StallVisitState } from "../state.js";
import { isRacingSurface, playerInPitLane } from "./track-surface.js";
import type { PendingEvent } from "./types.js";

/** What one tick's stall visit is — the answer `updateStallVisit` hands its consumers. */
export type StallVisit = {
  /**
   * The car is in a stall visit it drove into: true from the tick of
   * `pitStall.entered` through the tick of `pitStall.departed`, both included,
   * and on no other tick. False throughout a visit the car was placed into.
   */
  driveIn: boolean;
  /** The car left its box on this tick (`pitStall.departed`) — the last tick of the visit. */
  departed: boolean;
  /**
   * How the car in its box got from the circuit to the pits
   * ({@link StallArrival}); `null` out of the box, and when it was not seen on
   * the circuit since the session, a connection or a replay stretch began.
   */
  arrival: StallArrival | null;
};

function has(pending: ReadonlyArray<PendingEvent>, event: PendingEvent["event"]): boolean {
  return pending.some((p) => p.event === event);
}

/**
 * The driver is in the car and driving on the circuit: in the world, off pit
 * road and out of the box. The one definition of "on the circuit" the stall
 * visit and the tire temperature reading (#254) share: a drive-in comes from
 * there, and a tire temperature run is driven there.
 */
export function isDrivingOnCircuit(telemetry: TelemetryData): boolean {
  return (
    (telemetry.IsOnTrack ?? false) &&
    (telemetry.PlayerTrackSurface ?? TrkLoc.NotInWorld) !== TrkLoc.NotInWorld &&
    !(telemetry.OnPitRoad ?? false) &&
    !isPlayerInPitStall(telemetry)
  );
}

/**
 * Advance the stall-visit latch by one tick and answer what this tick's visit
 * is. Call it ONCE per tick: the departure tick releases the latch, so a second
 * call on that tick would answer "not a drive-in".
 *
 * @param approachUnconfirmed - Whether the player is in the approach zone with no pit entry confirmed (`diffPitApproach`'s return, #1728): such a tick claims no place, so a clipped zone is no arrival
 */
export function updateStallVisit(
  slice: StallVisitState,
  telemetry: TelemetryData,
  pending: ReadonlyArray<PendingEvent>,
  approachUnconfirmed: boolean,
): StallVisit {
  const isOnTrack = telemetry.IsOnTrack ?? false;
  const inPitStall = isPlayerInPitStall(telemetry);
  const surface = telemetry.PlayerTrackSurface ?? TrkLoc.NotInWorld;

  // 1. Where the car came from. Pit-road ticks match neither branch, so the
  //    flag rides unchanged from the circuit to the box, and neither does a tick
  //    with a reading missing (#1883).
  if (telemetry.IsOnTrack === false || telemetry.PlayerTrackSurface === TrkLoc.NotInWorld) {
    slice.droveOnCircuit = false;
  } else if (isDrivingOnCircuit(telemetry)) {
    slice.droveOnCircuit = true;
  }

  // 2. How the car arrived on pit road. One that arrives already in its box was
  //    put there (tow, reset, garage) — the same signature `diffPitLane`'s
  //    dirt-oval guard uses — so it did not drive in, even if the tick before it
  //    read "on the circuit".
  if (has(pending, "pitLane.entered")) {
    slice.driveIn = false;

    if (inPitStall || surface === TrkLoc.InPitStall) slice.droveOnCircuit = false;
  }

  // 3. This stall visit is a stop only if the car drove into it.
  if (has(pending, "pitStall.entered")) {
    slice.driveIn = slice.droveOnCircuit;
  }

  // 4. Leaving the box ends the visit. The latch alone would outlive a visit
  //    that ends with no departure edge (`diffPitLane` emits none when the car
  //    leaves its box and pit road on one tick), so the answer also asks that
  //    the car is in the box now, or leaving it on this tick.
  const departed = has(pending, "pitStall.departed");
  const driveIn = slice.driveIn && (inPitStall || departed);

  if (departed) slice.driveIn = false;

  // 5. Out of the car or out of the world claims nothing: the car is judged by
  //    where it was before. A circuit reading straight out of the box is only
  //    excused on the very next tick, so ticks away after it make it the circuit.
  //    A tick whose surface could not be read claims the circuit no more than it
  //    claims a place out of the world, but either pit read still counts.
  const place = slice.place;

  if (!isOnTrack || telemetry.PlayerTrackSurface === TrkLoc.NotInWorld) {
    if (place === "circuit" || place === "circuitFromStall") slice.place = "awayFromCircuit";
  } else if (inPitStall || surface === TrkLoc.InPitStall) {
    if (place === "circuit" || place === "awayFromCircuit") slice.arrival = "placed";
    else if (place === "circuitFromStall") slice.arrival = "neverLeft";

    slice.place = "stall";
  } else if (playerInPitLane(telemetry, approachUnconfirmed)) {
    if (place === "circuit" || place === "circuitFromStall") slice.arrival = "driven";
    else if (place === "awayFromCircuit") slice.arrival = "placed";

    slice.place = "pitLane";
  } else if (isRacingSurface(telemetry.PlayerTrackSurface)) {
    slice.place = place === "stall" ? "circuitFromStall" : "circuit";
  }

  return { driveIn, departed, arrival: slice.place === "stall" ? slice.arrival : null };
}
