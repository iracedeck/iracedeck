/**
 * Pit limiter warnings.
 *
 * Emits:
 *   - limiter.missing — car on pit road, not in stall, not creeping, and
 *     either just entered pit road without the limiter engaged or got going
 *     after leaving the stall with the limiter off (issue #1993). A car leaves
 *     its stall creeping, so that departure is remembered until it is up to
 *     speed: `@iracedeck/race-model`'s `stepBoxDeparture`.
 *   - limiter.dropped — limiter was engaged while on pit road and just
 *     turned off (driver disengaged it between the cones).
 *   - limiter.speeding — car is over the posted pit speed limit by more
 *     than SPEEDING_MARGIN_MPS, subject to a 5-second cooldown so the
 *     event doesn't stutter while the driver slows down.
 *
 * All three are suppressed while in the pit stall (limiter state is noisy
 * during service) and while the car is creeping (<5 m/s, into/out of box).
 */
import type { SimEventName } from "@iracedeck/event-bus";
import { isPitLimiterEngaged, isPlayerInPitStall, type TelemetryData } from "@iracedeck/iracing-sdk";
import { PIT_CRAWL_SPEED_MPS, stepBoxDeparture } from "@iracedeck/race-model";

import type { TranslatorState } from "../state.js";
import type { EmitFn } from "./types.js";

const SPEEDING_COOLDOWN_MS = 5000;
const SPEEDING_MARGIN_MPS = 1.0;

/** The events {@link diffLimiter} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const LIMITER_EVENTS = [
  "limiter.dropped",
  "limiter.missing",
  "limiter.speeding",
] as const satisfies readonly SimEventName[];

export function diffLimiter(
  state: TranslatorState,
  telemetry: TelemetryData,
  pitSpeedLimitMps: number,
  now: number,
  emit: EmitFn<(typeof LIMITER_EVENTS)[number]>,
): void {
  const onPitRoad = telemetry.OnPitRoad ?? false;
  const inPitStall = isPlayerInPitStall(telemetry);
  const isOnTrack = telemetry.IsOnTrack ?? false;
  const limiter = isPitLimiterEngaged(telemetry);
  const speed = telemetry.Speed ?? 0;

  // On every tick, so a departure is forgotten when the driver leaves the car or pit road.
  const gotGoingWithoutLimiter = stepBoxDeparture(state.boxDeparture, {
    isDriving: isOnTrack,
    isOnPitRoad: onPitRoad,
    isInBox: inPitStall,
    isLimiterOn: limiter,
    speed,
  });

  if (!isOnTrack) {
    state.lastOnPitRoadForLimiter = onPitRoad;
    state.lastLimiterOnPitRoad = limiter;

    return;
  }

  if (!onPitRoad) {
    state.limiterInitialized = true;
    state.lastOnPitRoadForLimiter = onPitRoad;
    state.lastLimiterOnPitRoad = limiter;

    return;
  }

  // First on-track tick already on pit road — seed without firing. This
  // covers mid-session reconnects and replays that start in pit lane.
  if (!state.limiterInitialized) {
    state.limiterInitialized = true;
    state.lastOnPitRoadForLimiter = onPitRoad;
    state.lastLimiterOnPitRoad = limiter;

    return;
  }

  const isCreeping = speed < PIT_CRAWL_SPEED_MPS;

  if (gotGoingWithoutLimiter) {
    emit({ event: "limiter.missing", data: {} });
    state.lastOnPitRoadForLimiter = onPitRoad;
    state.lastLimiterOnPitRoad = limiter;

    return;
  }

  if (inPitStall) {
    state.lastOnPitRoadForLimiter = onPitRoad;
    state.lastLimiterOnPitRoad = limiter;

    return;
  }

  const justEnteredPitRoad = !state.lastOnPitRoadForLimiter && onPitRoad;

  if (justEnteredPitRoad && !limiter && !isCreeping) {
    emit({ event: "limiter.missing", data: {} });
    state.lastOnPitRoadForLimiter = onPitRoad;
    state.lastLimiterOnPitRoad = limiter;

    return;
  }

  const limiterJustDropped = state.lastLimiterOnPitRoad && !limiter;

  if (limiterJustDropped && !isCreeping) {
    emit({ event: "limiter.dropped", data: {} });
    state.lastOnPitRoadForLimiter = onPitRoad;
    state.lastLimiterOnPitRoad = limiter;

    return;
  }

  if (
    pitSpeedLimitMps > 0 &&
    speed > pitSpeedLimitMps + SPEEDING_MARGIN_MPS &&
    now - state.speedingWarnedAt > SPEEDING_COOLDOWN_MS
  ) {
    state.speedingWarnedAt = now;
    emit({ event: "limiter.speeding", data: {} });
  }

  state.lastOnPitRoadForLimiter = onPitRoad;
  state.lastLimiterOnPitRoad = limiter;
}
