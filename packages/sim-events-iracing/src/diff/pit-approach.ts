/**
 * The player's pit-entry signal, `pitLane.approaching` (issues #476, #1728):
 * published once the car is confirmed to be entering the pits, track-type
 * aware.
 *
 * - **Every track but a dirt oval** (road course, unknown, future types):
 *   driving into the approach zone opens an episode (`pit-approach-episode.ts`),
 *   and the event is published when it is confirmed: at the pit-road line, or
 *   `PIT_APPROACH_CONFIRM_M` into the zone where the approach is longer than
 *   that. A racing line that clips the zone (Oran Park) closes the episode and
 *   publishes nothing, unless the car crosses the pit-road line within
 *   {@link PIT_APPROACH_LATE_LINE_MS}: it ran wide over the grass on its way
 *   in, and that is the entry. An arrival opens one only when the car did not come
 *   from pit road (the way out reads as the same zone), was not placed there
 *   straight out of the garage (#1201), and has been back on track since the
 *   last confirmed entry. Out of the world, or in the stall without the
 *   pit-road line first, the car was placed, and the episode is over.
 * - **Dirt oval** (#634): iRacing takes the car straight to its stall without
 *   the approach zone, so the event fires on the `OnPitRoad` false→true
 *   drive-in edge instead, unless the car was put in its box (a tow, a reset)
 *   or came out of the garage (`NotInWorld` on the previous tick), even when
 *   the stall signals lag that edge by a tick (#1201). No episode opens there.
 *
 * Both paths share the re-entry cooldown (#650, {@link PIT_APPROACH_COOLDOWN_MS}),
 * which gates the publish only: a confirmed entry inside it still counts as
 * one. An episode closed unconfirmed touches neither the cooldown nor the
 * rearm.
 *
 * It returns whether an episode is open, a same-tick value (#1559) for the
 * readers of the player's pit-lane test (`playerInPitLane`,
 * `track-surface.ts`): until the entry is confirmed the car is not in the pit
 * lane for them either.
 *
 * It writes its slice last, after the publish.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import { isPlayerInPitStall, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";

import type { PitApproachEpisode, PitApproachState } from "../state.js";
import { TrackType } from "../track-type.js";
import {
  openPitApproachEpisode,
  type PitApproachReading,
  type PitApproachStep,
  readPitApproachClock,
  readPitApproachPct,
  stepPitApproachEpisode,
} from "./pit-approach-episode.js";
import { isRacingSurface } from "./track-surface.js";
import type { EmitFn } from "./types.js";

/**
 * Re-entry cooldown for the `pitLane.approaching` pit-entry callout (issue
 * #650). After the callout fires, a fresh approach within this window is
 * suppressed so an accidental drive-out / drive-back-in (easy on dirt ovals)
 * doesn't re-announce. Gates BOTH emission paths (dirt-oval drive-in edge and
 * confirmed approach), so the guard is track-type-agnostic.
 */
export const PIT_APPROACH_COOLDOWN_MS = 10_000;

/**
 * How long after leaving the approach zone for the circuit or the grass a car
 * that crosses the pit-road line is still making that entry, in ms: a late turn
 * in over the grass, not a clip followed by a later stop.
 */
export const PIT_APPROACH_LATE_LINE_MS = 5_000;

/** The events {@link diffPitApproach} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const PIT_APPROACH_EVENTS = ["pitLane.approaching"] as const satisfies readonly SimEventName[];

/**
 * Advance the player's pit approach by one tick and publish a confirmed entry
 * (see the module header).
 *
 * @param slice - The `pitApproach` slice, this diff's own
 * @param trackLengthM - The track length in metres (`resolveTrackLengthMeters`); `null` when unknown, and only the pit-road line confirms then
 * @returns Whether an unconfirmed approach is open after this tick
 */
export function diffPitApproach(
  slice: PitApproachState,
  telemetry: TelemetryData,
  trackType: TrackType,
  trackLengthM: number | null,
  now: number,
  emit: EmitFn<(typeof PIT_APPROACH_EVENTS)[number]>,
): boolean {
  const onPitRoad = telemetry.OnPitRoad ?? false;
  const surface: TrkLoc = telemetry.PlayerTrackSurface ?? TrkLoc.NotInWorld;
  const inBox = isPlayerInPitStall(telemetry) || surface === TrkLoc.InPitStall;
  const inZone = surface === TrkLoc.AproachingPits && !onPitRoad;

  // First tick — seed from the current snapshot. A translator that boots with
  // the car already in the zone or on pit road saw no arrival: it is treated as
  // an entry already announced, on its way out.
  if (!slice.initialized) {
    slice.initialized = true;
    slice.lastOnPitRoad = onPitRoad;
    slice.lastTrackSurface = surface;
    slice.alertFired = inZone;
    slice.exitingSuppressed = onPitRoad || inZone;

    return false;
  }

  let { alertFired, cooldownUntil, leftZoneAt } = slice;
  let episode: PitApproachEpisode | null = slice.episode;
  const placedInZone = inZone && slice.lastTrackSurface === TrkLoc.NotInWorld;
  const fromPits = slice.lastOnPitRoad || slice.exitingSuppressed || placedInZone;
  // In the zone but not driven in from the circuit: held until the car has left it.
  let exitingSuppressed = inZone ? fromPits : slice.exitingSuppressed && onPitRoad;

  const announce = (): void => {
    if (now < cooldownUntil) return;

    emit({ event: "pitLane.approaching", data: {} });
    cooldownUntil = now + PIT_APPROACH_COOLDOWN_MS;
  };

  if (trackType === TrackType.DirtOval) {
    episode = null;

    if (!slice.lastOnPitRoad && onPitRoad && !inBox && slice.lastTrackSurface !== TrkLoc.NotInWorld) announce();
  } else {
    if (surface === TrkLoc.OnTrack) alertFired = false;

    const reading: PitApproachReading = {
      surface,
      onPitRoad,
      pct: readPitApproachPct(telemetry.LapDistPct),
      ...readPitApproachClock(telemetry),
      trackLengthM,
    };

    // Out of the world or in its box, the player's car was placed (a tow, a
    // reset): a drive into the box crosses the pit-road line first.
    const placed = surface === TrkLoc.NotInWorld || inBox;

    if (placed) leftZoneAt = null;

    const confirm = (): void => {
      // Set even when the cooldown keeps the publish back: the cooldown gates
      // the audio, not whether this was an entry.
      alertFired = true;
      leftZoneAt = null;
      announce();
    };

    if (episode === null) {
      if (inZone && !alertFired && !fromPits) episode = openPitApproachEpisode(reading);
      else if (onPitRoad && leftZoneAt !== null) {
        if (now - leftZoneAt <= PIT_APPROACH_LATE_LINE_MS) confirm();
        else leftZoneAt = null;
      }
    } else {
      const step: PitApproachStep = placed ? { outcome: "closed" } : stepPitApproachEpisode(episode, reading);

      episode = step.outcome === "open" ? step.episode : null;

      if (step.outcome === "confirmed") confirm();
      else if (step.outcome === "closed") {
        // Put in its box while its surface still reads the zone: no arrival.
        if (inZone) exitingSuppressed = true;
        else if (isRacingSurface(surface) && !onPitRoad) leftZoneAt = now;
      }
    }
  }

  slice.lastOnPitRoad = onPitRoad;
  slice.lastTrackSurface = surface;
  slice.exitingSuppressed = exitingSuppressed;
  slice.alertFired = alertFired;
  slice.cooldownUntil = cooldownUntil;
  slice.episode = episode;
  slice.leftZoneAt = leftZoneAt;

  return episode !== null;
}
