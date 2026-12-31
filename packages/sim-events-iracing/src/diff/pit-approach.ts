/**
 * The player's pit-entry signal, `pitLane.approaching` (issues #476, #1728):
 * published once per pit entry, track-type aware.
 *
 * - **Every track but a dirt oval** (road course, unknown, future types):
 *   driving into the approach zone opens an episode (`pit-approach-episode.ts`),
 *   and the event is published there and then: the readback's limiter reminder
 *   helps only before the driver reaches for the limiter, a second or two
 *   short of the pit-road line. Where cars were seen clipping the zone on the
 *   racing line (Oran Park, `pit-zone-clips.ts`) it waits until the episode is
 *   confirmed at the pit-road line, or, sooner, until the driver slows for the
 *   pits where they usually speed up (#2066): the distance driven in the zone
 *   confirms nothing there (#2227). In a race every track waits for the
 *   confirmation until the first racing lap is done. Which of these counts
 *   on a tick is track-data's to say (`PitEntrySigns`). A clip closes the episode and
 *   publishes nothing. A car that arrives with its pit-road flag already up is
 *   an entry there and then: it ran wide on its way in, or was never read in
 *   the zone short of the line. An arrival opens an episode only when the car
 *   did not come from pit road (the way out reads as the same zone), was not
 *   placed there straight out of the garage (#1201), and has been back on
 *   track since the last confirmed entry. Out of the world, or in the stall
 *   without the pit-road line first, the car was placed, and the episode is
 *   over.
 * - **Dirt oval** (#634): iRacing takes the car straight to its stall without
 *   the approach zone, so the event fires on the `OnPitRoad` false→true
 *   drive-in edge instead, unless the car was put in its box (a tow, a reset)
 *   or came out of the garage (`NotInWorld` on the previous tick), even when
 *   the stall signals lag that edge by a tick (#1201). No episode opens there.
 *
 * Both paths share the re-entry cooldown (#650, {@link PIT_APPROACH_COOLDOWN_MS}),
 * which gates the publish only: a confirmed entry inside it still counts as
 * one. An episode closed unconfirmed leaves the rearm alone, and the cooldown
 * too unless it was called at the zone's edge.
 *
 * Only the call is early: whatever else the entry means waits for the
 * confirmation. The diff returns whether an episode is open, a same-tick value
 * (#1559) for the readers of the player's pit-lane test (`playerInPitLane`,
 * `track-surface.ts`): until the entry is confirmed the car is not in the pit
 * lane for them.
 *
 * It writes its slice last, after the publish.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import { isPlayerInPitStall, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { PIT_ENTRY_REJOIN_S, type PitEntrySigns } from "@iracedeck/track-data";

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
 * How long after the car comes off pit road the zone's edge is no entry by
 * itself (#1728): the call then waits for the confirmation, as it does at a
 * track whose racing line clips the zone. The one rejoin wait the usual speed
 * is learned by too.
 */
export const PIT_REJOIN_SETTLE_MS = PIT_ENTRY_REJOIN_S * 1000;

/** The events {@link diffPitApproach} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const PIT_APPROACH_EVENTS = ["pitLane.approaching"] as const satisfies readonly SimEventName[];

/**
 * Advance the player's pit approach by one tick and publish the entry
 * (see the module header).
 *
 * @param slice - The `pitApproach` slice, this diff's own
 * @param trackLengthM - The track length in metres (`resolveTrackLengthMeters`); `null` when unknown, and only the pit-road line confirms then
 * @param confirmDistanceM - The distance in the zone that confirms an entry (`pitEntryConfirmDistanceM`); `null` when none does
 * @param signs - Which signs of an entry count on this tick (`stepPitEntryPace`): with none of them the call waits for the confirmation
 * @returns Whether an unconfirmed approach is open after this tick
 */
export function diffPitApproach(
  slice: PitApproachState,
  telemetry: TelemetryData,
  trackType: TrackType,
  trackLengthM: number | null,
  confirmDistanceM: number | null,
  signs: PitEntrySigns,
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

  let { alertFired, cooldownUntil, calledAtZone } = slice;
  const leftPitRoadAt = slice.lastOnPitRoad && !onPitRoad ? now : slice.leftPitRoadAt;
  let episode: PitApproachEpisode | null = slice.episode;
  const placedInZone = inZone && slice.lastTrackSurface === TrkLoc.NotInWorld;
  const fromPits = slice.lastOnPitRoad || slice.exitingSuppressed || placedInZone;
  // In the zone but not driven in from the circuit: held until the car has left it.
  let exitingSuppressed = inZone ? fromPits : slice.exitingSuppressed && onPitRoad;

  // Whether it was published: the cooldown keeps it back.
  const announce = (): boolean => {
    if (now < cooldownUntil) return false;

    emit({ event: "pitLane.approaching", data: {} });
    cooldownUntil = now + PIT_APPROACH_COOLDOWN_MS;

    return true;
  };

  if (trackType === TrackType.DirtOval) {
    episode = null;

    if (!slice.lastOnPitRoad && onPitRoad && !inBox && slice.lastTrackSurface !== TrkLoc.NotInWorld) announce();
  } else {
    if (surface === TrkLoc.OnTrack) {
      alertFired = false;
      calledAtZone = false;
    }

    const reading: PitApproachReading = {
      surface,
      onPitRoad,
      pct: readPitApproachPct(telemetry.LapDistPct),
      ...readPitApproachClock(telemetry),
      trackLengthM,
      confirmDistanceM,
    };

    // Out of the world or in its box, the player's car was placed (a tow, a
    // reset): a drive into the box crosses the pit-road line first.
    const placed = surface === TrkLoc.NotInWorld || inBox;

    // Its next drive in is another entry.
    if (placed) calledAtZone = false;

    // Out of its box the car is on its way out, until it has left pit road.
    if (inBox && onPitRoad) exitingSuppressed = true;

    const arrivedOnPitRoad = onPitRoad && surface === TrkLoc.AproachingPits && isRacingSurface(slice.lastTrackSurface);

    // Called before the confirmation, on one of the signs. iRacing paints the
    // zone past some pit exits too, so a car just off pit road waits for it.
    const callEarly = (): void => {
      const justLeftPits = leftPitRoadAt !== null && now - leftPitRoadAt < PIT_REJOIN_SETTLE_MS;

      if (!justLeftPits && !calledAtZone) calledAtZone = announce();
    };

    const confirm = (): void => {
      // Set even when the cooldown keeps the publish back: the cooldown gates
      // the audio, not whether this was an entry.
      alertFired = true;

      if (!calledAtZone) announce();
    };

    if (episode === null) {
      // Its box flag up while its surface still reads the zone: no arrival.
      if (inZone && placed) exitingSuppressed = true;
      else if (inZone && !alertFired && !fromPits) {
        episode = openPitApproachEpisode(reading);

        if (signs.atZoneEdge || signs.slowing) callEarly();
      } else if (arrivedOnPitRoad && !alertFired && !placed && !exitingSuppressed) confirm();
    } else {
      const step: PitApproachStep = placed ? { outcome: "closed" } : stepPitApproachEpisode(episode, reading);

      episode = step.outcome === "open" ? step.episode : null;

      if (step.outcome === "confirmed") confirm();
      else if (step.outcome === "open" && signs.slowing) callEarly();
      // Put in its box while its surface still reads the zone: no arrival.
      else if (step.outcome === "closed" && inZone) exitingSuppressed = true;
    }
  }

  slice.lastOnPitRoad = onPitRoad;
  slice.lastTrackSurface = surface;
  slice.exitingSuppressed = exitingSuppressed;
  slice.alertFired = alertFired;
  slice.cooldownUntil = cooldownUntil;
  slice.episode = episode;
  slice.calledAtZone = calledAtZone;
  slice.leftPitRoadAt = leftPitRoadAt;

  return episode !== null;
}
