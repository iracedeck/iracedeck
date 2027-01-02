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
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import type { SessionEntry, SessionKind, SessionState, TrackWetnessLevel } from "@iracedeck/sim-contract";

import { resolveReportedTrackWetness } from "./diff/track-wetness.js";
import { numberOrNull } from "./number-or-null.js";
import { classifySession, resolveSessionType } from "./session-type.js";
import { hasRacingLap, raceBindingLimit, type RaceReadings } from "./translator.js";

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

/**
 * Which limit ends the session first. A race answers as its distance calls do
 * (`raceBindingLimit`), and by its laps until the leader has a racing lap to
 * tell the clock by. Outside a race the laps stand: nobody leads there, and the
 * car furthest along may well be on a slow lap that says nothing of the clock.
 *
 * A lap count at 0 ends a race. It doesn't end a qualifying that still has a
 * clock: iRacing lets a driver go on after the counted laps (#776). A clock at
 * 0 has run out once the leader has a racing lap, and they are running to the
 * flag it brought out. Before that it has not started: iRacing says -1 until
 * the leader first crosses the line.
 */
function endsOn(
  telemetry: TelemetryData,
  isRace: boolean,
  order: readonly number[],
  lapsRemaining: number | null,
  timeRemaining: number | null,
): SessionState["endsOn"] {
  if (timeRemaining === null) return lapsRemaining === null ? null : "laps";

  if (lapsRemaining === null) return "time";

  if (lapsRemaining === 0) return isRace ? "laps" : "time";

  if (!isRace || !hasRacingLap(telemetry, order.indexOf(1))) return "laps";

  return timeRemaining === 0 || raceBindingLimit(telemetry, order) === "time" ? "time" : "laps";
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
    endsOn: endsOn(telemetry, isRace, order, lapsRemaining, timeRemaining),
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
