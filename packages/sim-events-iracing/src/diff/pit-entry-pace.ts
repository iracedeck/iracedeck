/**
 * How the player usually drives past the pit entry (issue #2066): iRacing's
 * half of it, which is reading the values and saying when not to judge. The
 * stretch, the usual speed, both judgements and every number are track-data's
 * (`pit-entry-pace.ts` there).
 *
 * It runs directly before `diffPitApproach`, which takes the signs it returns,
 * and publishes nothing. The memory lives on the translator beside
 * `pitZone`, not in `TranslatorState`, so a session change and a replay
 * glance keep it: a practice teaches the race that follows on the same
 * connection. Another track or another car empties it here, a disconnect in
 * the translator.
 *
 * **When it says "don't judge now"** ({@link mustNotJudge}): a car alongside or
 * close ahead, a blue flag, any yellow or caution, the checkered flag, before
 * the green and after the finish, off the track, a new incident, or a value of
 * those missing. A clear road is a value, not a missing one: `CarLeftRight`
 * reads `Off` and `CarDistAhead` 500000 with nobody there.
 *
 * Design: `docs/superpowers/specs/2026-12-27-issue-2066-pit-entry-by-pace.md`.
 */
import { Flags, hasFlag, readTrackId, SessionState, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import {
  createPitEntryPace,
  PIT_ENTRY_CLEAR_AHEAD_M,
  type PitEntryPace,
  type PitEntrySigns,
  type PitLaneLandmarkLearner,
  resolvePublishedLandmark,
  stepPitEntryPace,
} from "@iracedeck/track-data";

import { findPlayerDriver } from "../session-descriptor.js";
import type { PitApproachState } from "../state.js";
import { resolveRadarState } from "./radar.js";

/** The usual speed past the pit entry, with what this half needs to keep it. */
export type PitEntryPaceMemory = {
  /** The track and the car it was learned in; `null` until both are known. */
  learnedIn: string | null;
  /** The key last read, with the session-info object it was read from, which the SDK hands back until it changes. */
  readFrom: { sessionInfo: Record<string, unknown> | null; key: string | null } | null;
  /** `PlayerCarMyIncidentCount` on the last tick that had one. */
  incidentCount: number | null;
  pace: PitEntryPace;
};

/** Nothing known: a new connection. */
export function createPitEntryPaceMemory(): PitEntryPaceMemory {
  return { learnedIn: null, readFrom: null, incidentCount: null, pace: createPitEntryPace() };
}

/** The flags in whose company a car slows for something other than the pits. */
const HOLDING_FLAGS = [
  Flags.Blue,
  Flags.Yellow,
  Flags.YellowWaving,
  Flags.Caution,
  Flags.CautionWaving,
  Flags.Checkered,
] as const;

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Whether the player has completed the first racing lap (#2066): outside a
 * race always, and in one from `LapCompleted` 1 on. The pace lap is lap 0. A
 * session whose type is not read yet may be a race, so a lap count below 1
 * says no there too; a missing one says nothing.
 *
 * @param isRaceSession - `null` while the session type cannot be read
 */
export function isFirstRacingLapDone(telemetry: TelemetryData, isRaceSession: boolean | null): boolean {
  return isRaceSession === false || (finite(telemetry.LapCompleted) ?? (isRaceSession === null ? 1 : 0)) >= 1;
}

/** Whether anything on this tick says the car may be slowing for something other than the pits (the module header). */
export function mustNotJudge(telemetry: TelemetryData, lastIncidents: number | null): boolean {
  const beside = finite(telemetry.CarLeftRight);
  const ahead = finite(telemetry.CarDistAhead);
  const flags = finite(telemetry.SessionFlags);
  const incidents = finite(telemetry.PlayerCarMyIncidentCount);

  if (beside === null || ahead === null || flags === null || incidents === null) return true;

  return (
    resolveRadarState(beside) !== "clear" ||
    ahead < PIT_ENTRY_CLEAR_AHEAD_M ||
    HOLDING_FLAGS.some((flag) => hasFlag(flags, flag)) ||
    telemetry.SessionState !== SessionState.Racing ||
    // The approach zone is a paved way: anything else, a missing surface included, is off the track.
    (telemetry.PlayerTrackSurface !== TrkLoc.OnTrack && telemetry.PlayerTrackSurface !== TrkLoc.AproachingPits) ||
    (lastIncidents !== null && incidents > lastIncidents)
  );
}

/** The track and the player's car as one key, read once per session-info object; `null` while either is unknown. */
function readTrackAndCar(memory: PitEntryPaceMemory, sessionInfo: Record<string, unknown> | null): string | null {
  if (memory.readFrom === null || memory.readFrom.sessionInfo !== sessionInfo) {
    const trackId = readTrackId(sessionInfo);
    const carId = finite(findPlayerDriver(sessionInfo)?.CarID);

    memory.readFrom = { sessionInfo, key: trackId === null || carId === null ? null : `${trackId}|${carId}` };
  }

  return memory.readFrom.key;
}

/** Where a landmark of the pit entry is by what was learned at this track length; `null` until enough cars agree. */
export function readPitEntryLandmark(
  learner: PitLaneLandmarkLearner,
  name: "approachStart" | "pitRoadStart",
): number | null {
  const landmark = resolvePublishedLandmark(learner.section?.landmarks[name], learner.track?.trackLengthM ?? null);

  return landmark?.source === "current" ? landmark.pct : null;
}

/** What the tick's other values say, for {@link readPitEntrySigns}. */
export type PitEntryPaceValues = {
  /** The pit approach as `diffPitApproach` left it on the last tick. */
  approach: Readonly<PitApproachState>;
  learner: PitLaneLandmarkLearner;
  trackLengthM: number | null;
  /** Whether the racing line is known to run through the zone (`PitZoneClips.clipped`). */
  zoneClipped: boolean;
  /** {@link isFirstRacingLapDone} on this tick. */
  firstRacingLapDone: boolean;
  /** The wall clock, epoch ms: the one `PitApproachState.leftPitRoadAt` is on. */
  now: number;
};

/** Take in one live tick, and say which signs of a pit entry count on it, for `diffPitApproach`. */
export function readPitEntrySigns(
  memory: PitEntryPaceMemory,
  telemetry: TelemetryData,
  sessionInfo: Record<string, unknown> | null,
  values: PitEntryPaceValues,
): PitEntrySigns {
  const { approach, learner, trackLengthM, zoneClipped, firstRacingLapDone, now } = values;
  const key = readTrackAndCar(memory, sessionInfo);

  if (key !== null && key !== memory.learnedIn) {
    if (memory.learnedIn !== null) memory.pace = createPitEntryPace();

    memory.learnedIn = key;
  }

  const onPitRoad = telemetry.OnPitRoad === true;
  const surface = telemetry.PlayerTrackSurface;
  // The exit tick itself is not in the slice yet.
  const leftAt = approach.lastOnPitRoad && !onPitRoad ? now : approach.leftPitRoadAt;
  const pct = finite(telemetry.LapDistPct);
  const hold = mustNotJudge(telemetry, memory.incidentCount);

  memory.incidentCount = finite(telemetry.PlayerCarMyIncidentCount) ?? memory.incidentCount;

  return stepPitEntryPace(memory.pace, {
    pct: pct !== null && pct >= 0 ? pct : null,
    speedMps: finite(telemetry.Speed),
    timeS: finite(telemetry.SessionTime),
    trackLengthM,
    zoneStartPct: readPitEntryLandmark(learner, "approachStart"),
    pitRoadStartPct: readPitEntryLandmark(learner, "pitRoadStart"),
    onTrack: surface === TrkLoc.OnTrack,
    inZone: surface === TrkLoc.AproachingPits && !onPitRoad,
    entered: onPitRoad || surface === TrkLoc.InPitStall || approach.alertFired,
    sincePitRoadS: leftAt === null ? null : (now - leftAt) / 1000,
    zoneClipped,
    firstRacingLapDone,
    hold,
  });
}
