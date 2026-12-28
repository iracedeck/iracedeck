/**
 * Reads this tick's facts about the moment (`RaceMoment`, #2108) from the
 * telemetry and from what earlier steps of the tick settled.
 */
import {
  isPlayerInPitStall,
  isPostRace,
  isPreGreen,
  SessionState,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import type { RaceMoment } from "@iracedeck/race-model";

export type RaceMomentInput = {
  isRaceSession: boolean;
  /** `state.cautionPhase` is not `"none"`: `diffCaution` must have run this tick. */
  underCaution: boolean;
  /** The player has taken the chequered flag (`hasPlayerFinished`). */
  tookChequered: boolean;
  /** `isStartOrRestartLap`, which `diffGaps` must have run for; `null` without a progress reading. */
  startOrRestartLap: boolean | null;
};

export function readRaceMoment(
  telemetry: TelemetryData,
  { isRaceSession, underCaution, tookChequered, startOrRestartLap }: RaceMomentInput,
): RaceMoment {
  const beforeGreen = isRaceSession && isPreGreen(telemetry);
  const surface = telemetry.PlayerTrackSurface;

  return {
    greenRunning: isRaceSession && !beforeGreen && !underCaution,
    slowRunning: underCaution || beforeGreen,
    startOrRestartLap,
    // The chequered state covers the field from the leader's finish; the
    // player races on to their own.
    finished: isRaceSession ? tookChequered || telemetry.SessionState === SessionState.CoolDown : isPostRace(telemetry),
    playerOnRacingSurface: typeof surface === "number" ? surface === TrkLoc.OnTrack : null,
    playerOnPitRoad: telemetry.OnPitRoad === true || isPlayerInPitStall(telemetry),
  };
}
