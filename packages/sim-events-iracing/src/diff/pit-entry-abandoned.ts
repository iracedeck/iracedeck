/**
 * A pit entry that was announced and not taken, `pitLane.entryAbandoned`
 * (issue #2034). race-model decides when it is off (`pit-entry-abandoned.ts`
 * there); this reads iRacing's side: where the car is, how fast it goes and
 * what time it is.
 *
 * It takes the announcement from the tick's `pending` events and nothing of
 * how `diffPitApproach` came to it, so it works the same for an entry called
 * at the zone's edge, by the driver slowing, or by the distance driven in it.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import { isPlayerInPitStall, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { type PitEntryAbandonedState, type PitEntryPlace, stepPitEntryAbandoned } from "@iracedeck/race-model";

import { readPitApproachClock } from "./pit-approach-episode.js";
import { IRACING_SESSION_TICKS_PER_S } from "./pit-lane-landmarks.js";
import type { EmitFn, PendingEvent } from "./types.js";

/** The events {@link diffPitEntryAbandoned} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const PIT_ENTRY_ABANDONED_EVENTS = ["pitLane.entryAbandoned"] as const satisfies readonly SimEventName[];

/** Follow an announced entry by one tick and publish when it is off. Writes its own slice alone. */
export function diffPitEntryAbandoned(
  slice: PitEntryAbandonedState,
  telemetry: TelemetryData,
  emit: EmitFn<(typeof PIT_ENTRY_ABANDONED_EVENTS)[number]>,
  pending: readonly PendingEvent[],
): void {
  const speed = telemetry.Speed;
  const isOff = stepPitEntryAbandoned(slice, {
    wasCalled: pending.some((ev) => ev.event === "pitLane.approaching"),
    place: readPlace(telemetry),
    speedMps: typeof speed === "number" && Number.isFinite(speed) ? speed : null,
    sessionTimeS: readSessionTimeS(telemetry),
  });

  if (isOff) emit({ event: "pitLane.entryAbandoned", data: {} });
}

function readPlace(telemetry: TelemetryData): PitEntryPlace {
  if (telemetry.OnPitRoad === true || isPlayerInPitStall(telemetry)) return "in-pits-or-gone";

  switch (telemetry.PlayerTrackSurface) {
    case TrkLoc.OnTrack:
      return "track";
    case TrkLoc.AproachingPits:
      return "entry-zone";
    case TrkLoc.OffTrack:
      return "off-track";
    default:
      return "in-pits-or-gone";
  }
}

/** The session time, or the session's tick count as seconds when it is missing. */
function readSessionTimeS(telemetry: TelemetryData): number | null {
  const { sessionTime, sessionTick } = readPitApproachClock(telemetry);

  if (Number.isFinite(sessionTime)) return sessionTime;

  return Number.isFinite(sessionTick) ? sessionTick / IRACING_SESSION_TICKS_PER_S : null;
}
