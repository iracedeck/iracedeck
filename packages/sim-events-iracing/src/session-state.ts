/** The neutral state's `session` group (#2142): the laps and the clock, the flag, the incidents and the weather. */
import { TrackWetness } from "@iracedeck/event-bus";
import {
  getAllCarNumbers,
  SessionState as IRacingSessionState,
  IRSDK_UNLIMITED_LAPS,
  resolveActiveFlag,
  resolveLapsRemaining,
  resolveShownTimeRemainingS,
  splitDriverName,
} from "@iracedeck/iracing-sdk";
import { sessionEndsOn } from "@iracedeck/race-model";
import type { SessionEntry, SessionKind, SessionState, TrackWetnessLevel } from "@iracedeck/sim-contract";

import { resolveReportedTrackWetness } from "./diff/track-wetness.js";
import { numberOrNull } from "./number-or-null.js";
import { classifySession, resolveSessionType } from "./session-type.js";
import { type RaceReadings, readLeaderPace } from "./translator.js";

const WETNESS_LEVELS: Readonly<Record<Exclude<TrackWetness, TrackWetness.Unknown>, TrackWetnessLevel>> = {
  [TrackWetness.Dry]: "dry",
  [TrackWetness.MostlyDry]: "mostly-dry",
  [TrackWetness.VeryLightlyWet]: "very-lightly-wet",
  [TrackWetness.LightlyWet]: "lightly-wet",
  [TrackWetness.ModeratelyWet]: "moderately-wet",
  [TrackWetness.VeryWet]: "very-wet",
  [TrackWetness.ExtremelyWet]: "extremely-wet",
};

const NONE: SessionState = {
  kind: null,
  hasStarted: null,
  entries: null,
  lap: null,
  currentLapTime: null,
  lastLapTime: null,
  bestLapTime: null,
  lapsTotal: null,
  lapsRemaining: null,
  timeRemaining: null,
  endsOn: null,
  flag: null,
  incidentCount: null,
  trackWetness: null,
  trackTemperature: null,
  airTemperature: null,
  windSpeed: null,
  windBearing: null,
};

/** iRacing counts from 0 up, and says -1 or more laps than a session can have where there is no count. */
function lapCountOrNull(value: unknown): number | null {
  const laps = numberOrNull(value);

  return laps !== null && laps >= 0 && laps < IRSDK_UNLIMITED_LAPS ? laps : null;
}

/** A lap time in seconds; iRacing says 0 or -1 where there is none. */
function lapTimeOrNull(value: unknown): number | null {
  const seconds = numberOrNull(value);

  return seconds !== null && seconds > 0 ? seconds : null;
}

/** A compass bearing iRacing reports in radians, as degrees from 0 up to 360. */
export function bearingOrNull(radians: unknown): number | null {
  const value = numberOrNull(radians);

  return value === null ? null : ((((value * 180) / Math.PI) % 360) + 360) % 360;
}

function wetnessLevel(value: unknown): TrackWetnessLevel | null {
  const wetness = resolveReportedTrackWetness(value);

  return wetness === null || wetness === TrackWetness.Unknown ? null : WETNESS_LEVELS[wetness];
}

function sessionKind(sessionType: string): SessionKind | null {
  if (sessionType === "Warmup") return "warmup";

  const session = classifySession(sessionType);

  return session?.testing ? "test" : (session?.category ?? null);
}

/** iRacing sends a new session info, as a new object, whenever it changes, and every tick asks for it. */
const entriesOf = new WeakMap<object, readonly SessionEntry[] | null>();

function sessionEntries(sessionInfo: unknown): readonly SessionEntry[] | null {
  if (typeof sessionInfo !== "object" || sessionInfo === null) return null;

  const known = entriesOf.get(sessionInfo);

  if (known !== undefined) return known;

  const { DriverInfo } = sessionInfo as { DriverInfo?: { Drivers?: unknown } };
  const entries = Array.isArray(DriverInfo?.Drivers)
    ? getAllCarNumbers(sessionInfo, true, true).map(({ carIdx, carNumber, userName }) => ({
        id: carIdx,
        number: carNumber,
        lastName: splitDriverName(userName).lastName || null,
      }))
    : null;

  entriesOf.set(sessionInfo, entries);

  return entries;
}

export function readSessionState(readings: RaceReadings | null): SessionState {
  if (!readings) return NONE;

  const { telemetry, sessionInfo, order, isInReplay } = readings;
  const sessionType = resolveSessionType(sessionInfo, telemetry);
  const isRace = sessionType === "Race";
  const phase = numberOrNull(telemetry.SessionState);
  const lapsRemaining = resolveLapsRemaining(telemetry);
  const timeRemaining = resolveShownTimeRemainingS(telemetry);

  return {
    kind: sessionKind(sessionType),
    entries: sessionEntries(sessionInfo),
    hasStarted: phase === null ? null : phase >= IRacingSessionState.Racing,
    lap: lapCountOrNull(telemetry.Lap),
    currentLapTime: telemetry.IsOnTrack === true && !isInReplay ? lapTimeOrNull(telemetry.LapCurrentLapTime) : null,
    lastLapTime: lapTimeOrNull(telemetry.LapLastLapTime),
    bestLapTime: lapTimeOrNull(telemetry.LapBestLapTime),
    lapsTotal: lapCountOrNull(telemetry.SessionLapsTotal),
    lapsRemaining,
    timeRemaining,
    // The shown clock reads 0 before it starts too, until the leader's first
    // crossing: no leader's pace is known then, so it doesn't count as run out.
    endsOn: sessionEndsOn({
      isRace,
      lapsLeft: lapsRemaining,
      secondsLeft: timeRemaining,
      leader: readLeaderPace(telemetry, order),
      hasLapAfterClock: true,
    }),
    flag: resolveActiveFlag(telemetry.SessionFlags),
    // A replay on screen makes iRacing report -1, not the driver's count.
    incidentCount: isInReplay ? null : lapCountOrNull(telemetry.PlayerCarMyIncidentCount),
    trackWetness: wetnessLevel(telemetry.TrackWetness),
    trackTemperature: numberOrNull(telemetry.TrackTempCrew),
    airTemperature: numberOrNull(telemetry.AirTemp),
    windSpeed: numberOrNull(telemetry.WindVel),
    // Clockwise from true north, where the wind blows from, checked in the sim
    // for #947: a wind set to north read 0 and one set to east 1.5708.
    // `TrackNorthOffset` has no part in it.
    windBearing: bearingOrNull(telemetry.WindDir),
  };
}
