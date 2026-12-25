/**
 * Pit lane transitions.
 *
 * Emits:
 *   - pitLane.entered / exited — onPitRoad off→on / on→off transitions.
 *   - pitStall.entered / departed — inPitStall off→on / on→off transitions.
 *     Departed only fires while still on pit road (distinguishes from teleport out).
 *
 * The pit-entry signal ahead of these, `pitLane.approaching`, is
 * `diffPitApproach`'s (`pit-approach.ts`, issue #1728).
 */
import type { SimEventName } from "@iracedeck/event-bus";
import { isPlayerInPitStall, type TelemetryData } from "@iracedeck/iracing-sdk";

import type { TranslatorState } from "../state.js";
import type { EmitFn } from "./types.js";

/** The events {@link diffPitLane} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const PIT_LANE_EVENTS = [
  "pitLane.entered",
  "pitLane.exited",
  "pitStall.departed",
  "pitStall.entered",
] as const satisfies readonly SimEventName[];

export function diffPitLane(
  state: TranslatorState,
  telemetry: TelemetryData,
  emit: EmitFn<(typeof PIT_LANE_EVENTS)[number]>,
): void {
  const onPitRoad = telemetry.OnPitRoad ?? false;
  const inPitStall = isPlayerInPitStall(telemetry);

  // First tick — seed from the current snapshot and bail. A translator that
  // boots while the car is already on pit road or in the stall would otherwise
  // synthesize `pitLane.entered` and `pitStall.entered` on the first tick even
  // though no transition happened.
  if (!state.pitLaneInitialized) {
    state.pitLaneInitialized = true;
    state.lastOnPitRoad = onPitRoad;
    state.lastInPitStall = inPitStall;

    return;
  }

  // ── Pit road on/off transitions ────────────────────────────────────────
  if (!state.lastOnPitRoad && onPitRoad) {
    emit({ event: "pitLane.entered", data: {} });
  } else if (state.lastOnPitRoad && !onPitRoad) {
    emit({ event: "pitLane.exited", data: {} });
    // Flag the now-current lap as "from pits" so the qualifying
    // lap-invalidation snapshot (issue #567) suppresses the callout there.
    // Cleared by `diffLifecycle` at the next `lap.started` (S/F crossing).
    state.lapStartedFromPits = true;
  }

  // ── Pit stall on/off transitions ───────────────────────────────────────
  if (!state.lastInPitStall && inPitStall) {
    emit({ event: "pitStall.entered", data: {} });
  } else if (state.lastInPitStall && !inPitStall && onPitRoad) {
    // Departed only when still on pit road (ignore stall exit from teleport/reset)
    emit({ event: "pitStall.departed", data: {} });
  }

  state.lastOnPitRoad = onPitRoad;
  state.lastInPitStall = inPitStall;
}
