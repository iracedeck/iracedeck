/**
 * The session the player is in, described in the catalog's sim-neutral terms
 * (#1814): iRacing's half of `@iracedeck/event-bus`'s `SessionDescriptor`,
 * answered through the translator's `getSessionDescriptor()` and read by usage
 * data through `iracing-runtime`'s `UsageSim`. Pure: every function here reads
 * the session YAML (and, for the current session, the tick's `SessionNum`) it
 * is handed. Spec: `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md`,
 * section 5.4.
 *
 * **The event type** ({@link resolveSessionEventType}) is decided from
 * `WeekendInfo`, first rule that matches:
 *
 * | Rule | Event type |
 * | --- | --- |
 * | `Official` is 1 | `official` |
 * | `LeagueID` above 0 | `league` |
 * | the session is `Offline Testing`, or `EventType` is `Test` | `test` |
 * | `SubSessionID` is 0 (offline) and an opponent is AI | `ai` |
 * | `SubSessionID` above 0 (online) | `hosted` |
 * | anything else | `null` |
 *
 * Three rulings shape it (Niklas, 2026-11-28). A hosted online session with
 * AI cars in it is `hosted`, not `ai`: `ai` means racing the AI offline, so
 * the AI rule reads only an offline session (`SubSessionID` 0, the id an
 * offline session reads, `readSubSessionId`) and never sees an online one.
 * Official practice, and the practice before an official race, are
 * `official`: `WeekendInfo.Official` is 1 for every session of an official
 * event, a standalone official practice and the practice before an official
 * race included, in every capture (105 snapshots; `SeriesID` above 0 occurs
 * only with it). Whether one session's results count is a different flag,
 * `SessionInfo.Sessions[].ResultsOfficial`, which this module does not read.
 * Spectating is not a rule here: it is a session the
 * player never drove, which usage data drops by its on-track time, and its
 * descriptor has no car ({@link resolvePlayerCar}).
 *
 * The AI test is `resolveIsAiRace` (`start-lights.ts`), the one reading of
 * "an opponent is an AI driver": `CarIsAI` in `DriverInfo.Drivers`, the pace
 * car excluded.
 *
 * The descriptor carries no iRacing id but the track's and the car's: the
 * event's ids are read to classify it and go no further.
 */
import type { CarIdentity, SessionDescriptor, SessionKind } from "@iracedeck/event-bus";
import {
  IRSDK_UNLIMITED_LAPS,
  IRSDK_UNLIMITED_TIME,
  isReplayOnlySession,
  readSubSessionId,
  readTrackConfigName,
  readTrackDisplayName,
  readTrackId,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";

import { resolvePlayerCarIdx } from "./diff/pace-lineup.js";
import { classifySessionKind } from "./session-kind.js";
import { resolveCurrentSession, resolveSessionType } from "./session-type.js";
import { IRACING_SIM_ID } from "./sim-id.js";
import { resolveIsAiRace } from "./start-lights.js";

/** The event types a {@link SessionDescriptor} names, without its unknown `null`. */
export type SessionEventType = NonNullable<SessionDescriptor["eventType"]>;

/** A whole number written in decimal digits, surrounding whitespace allowed. */
const DECIMAL_WHOLE = /^\s*\d+\s*$/;

/** iRacing's scheduled session time, `"1800.0000 sec"`; `"unlimited"` does not match. */
const SCHEDULED_SECONDS = /^\s*(\d+(?:\.\d+)?)\s*sec\s*$/;

/** A whole number of zero or more from a number or a string of decimal digits; `null` for anything else. */
function readWholeNumber(raw: unknown): number | null {
  const value = typeof raw === "number" ? raw : typeof raw === "string" && DECIMAL_WHOLE.test(raw) ? Number(raw) : NaN;

  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** A YAML scalar as trimmed text: a string trimmed, a finite number in decimal, anything else empty. */
function scalarText(raw: unknown): string {
  if (typeof raw === "string") return raw.trim();

  return typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "";
}

/** `sessionInfo[key]` when it is an object, else `null`. */
function readSection(sessionInfo: Record<string, unknown> | null, key: string): Record<string, unknown> | null {
  const section = sessionInfo?.[key];

  return section !== null && typeof section === "object" ? (section as Record<string, unknown>) : null;
}

/**
 * The kind of the session `telemetry.SessionNum` names: its raw type through
 * {@link classifySessionKind}, a saved replay (`WeekendInfo.SimMode` of
 * `"replay"`, `isReplayOnlySession`) winning over the type. The translator's
 * `getSessionKind()` answers with this too, so the profile switch and the
 * descriptor never disagree on a kind.
 */
export function resolveSessionKind(
  sessionInfo: Record<string, unknown> | null,
  telemetry: TelemetryData,
): SessionKind | null {
  return classifySessionKind(
    resolveSessionType(sessionInfo, telemetry),
    isReplayOnlySession(sessionInfo) ? "replay" : undefined,
  );
}

/**
 * The event type of the session, by the rule table in the module header, or
 * `null` when session info has no `WeekendInfo` or fits no rule.
 *
 * @param sessionType - The current session's raw `SessionType`
 *   (`resolveSessionType`), which names an offline test session.
 */
export function resolveSessionEventType(
  sessionInfo: Record<string, unknown> | null,
  sessionType: string,
): SessionEventType | null {
  const weekend = readSection(sessionInfo, "WeekendInfo");

  if (weekend === null) return null;

  if (readWholeNumber(weekend.Official) === 1) return "official";

  if ((readWholeNumber(weekend.LeagueID) ?? 0) > 0) return "league";

  if (sessionType === "Offline Testing" || weekend.EventType === "Test") return "test";

  const subSessionId = readSubSessionId(sessionInfo);

  if (subSessionId === null) return null;

  if (subSessionId > 0) return "hosted";

  return resolveIsAiRace(sessionInfo) ? "ai" : null;
}

/**
 * A session's scheduled time in seconds, from its `SessionTime`
 * (`"1800.0000 sec"`, or a plain number), or `null` for no time limit:
 * `"unlimited"`, iRacing's week-long unlimited sentinel or more
 * (`IRSDK_UNLIMITED_TIME`), zero, or anything that does not read as a time.
 */
export function parseScheduledSeconds(raw: unknown): number | null {
  const text = typeof raw === "string" ? SCHEDULED_SECONDS.exec(raw)?.[1] : undefined;
  const value = typeof raw === "number" ? raw : text !== undefined ? Number(text) : NaN;

  return Number.isFinite(value) && value > 0 && value < IRSDK_UNLIMITED_TIME ? value : null;
}

/**
 * A session's scheduled laps, from its `SessionLaps` (a number, or a string of
 * digits), or `null` for no lap limit: `"unlimited"`, iRacing's unlimited-laps
 * sentinel or more (`IRSDK_UNLIMITED_LAPS`), zero, or anything that is not a
 * whole number.
 */
export function parseScheduledLaps(raw: unknown): number | null {
  const value = readWholeNumber(raw);

  return value !== null && value > 0 && value < IRSDK_UNLIMITED_LAPS ? value : null;
}

/**
 * The `SessionTime` iRacing gives a session set in laps alone: a race against
 * the AI set to 3, 4, 10, 15 or 20 laps reads `"86400.0000 sec"` beside its
 * lap count in every capture, where an official lap race reads `"unlimited"`
 * (#1933). It is a filler, not a time limit, so {@link resolveScheduledLimits}
 * reads it as none when a lap limit stands beside it.
 */
const LAP_SESSION_FILLER_SECONDS = 86_400;

/**
 * A session's scheduled limits, from its `SessionTime` and `SessionLaps`
 * ({@link parseScheduledSeconds}, {@link parseScheduledLaps}), each `null`
 * when it has none. A session with a lap limit whose time is exactly
 * {@link LAP_SESSION_FILLER_SECONDS} has no time limit: that is iRacing's
 * filler beside a lap count. A 24-hour session without a lap limit keeps its
 * time, and so does a lap session with any other time limit.
 */
export function resolveScheduledLimits(session: Record<string, unknown> | null | undefined): {
  scheduledSeconds: number | null;
  scheduledLaps: number | null;
} {
  const scheduledSeconds = parseScheduledSeconds(session?.SessionTime);
  const scheduledLaps = parseScheduledLaps(session?.SessionLaps);
  const filler = scheduledLaps !== null && scheduledSeconds === LAP_SESSION_FILLER_SECONDS;

  return { scheduledSeconds: filler ? null : scheduledSeconds, scheduledLaps };
}

/**
 * The player's own `DriverInfo.Drivers` entry: the one whose `CarIdx` is
 * `DriverCarIdx` (`resolvePlayerCarIdx`). `null` when the player has no car: no
 * `DriverCarIdx`, no entry for it, an entry marked `IsSpectator` (spectating)
 * or `CarIsPaceCar`.
 */
export function findPlayerDriver(sessionInfo: Record<string, unknown> | null): Record<string, unknown> | null {
  const carIdx = resolvePlayerCarIdx(sessionInfo);
  const drivers = readSection(sessionInfo, "DriverInfo")?.Drivers;

  if (carIdx === null || !Array.isArray(drivers)) return null;

  const entry = drivers.find(
    (driver): driver is Record<string, unknown> =>
      driver !== null && typeof driver === "object" && (driver as Record<string, unknown>).CarIdx === carIdx,
  );

  return entry === undefined || entry.IsSpectator === 1 || entry.CarIsPaceCar === 1 ? null : entry;
}

/**
 * The player's car and its class, from their driver entry
 * ({@link findPlayerDriver}): its `CarID` and `CarScreenName` under
 * {@link IRACING_SIM_ID}, and its `CarClassShortName`. No car and an empty
 * class when the player has none.
 * The class is read even when the car's id or name is unreadable, which leaves
 * the car `null`.
 */
export function resolvePlayerCar(sessionInfo: Record<string, unknown> | null): {
  car: CarIdentity | null;
  carClass: string;
} {
  const entry = findPlayerDriver(sessionInfo);

  if (entry === null) return { car: null, carClass: "" };

  const carId = readWholeNumber(entry.CarID);
  const carName = scalarText(entry.CarScreenName);

  return {
    car: carId !== null && carId > 0 && carName !== "" ? { sim: IRACING_SIM_ID, carId, carName } : null,
    carClass: scalarText(entry.CarClassShortName),
  };
}

/**
 * The session described ({@link SessionDescriptor}), or `null` when there is
 * none to describe: no session info, or one whose `WeekendInfo` names no
 * readable track (`readTrackId`), which a loaded session always does. The
 * current session is the one `telemetry.SessionNum` names, for its kind and
 * its scheduled length alike (`resolveCurrentSession`). The track's
 * `trackName` is the raw `WeekendInfo.TrackName`, the name every track
 * identity carries; the name iRacing shows (`TrackDisplayName`, falling back to
 * the raw one, `readTrackDisplayName`) is `trackDisplayName`. Frozen, its track
 * and car too, so a caller that keeps it can share it.
 */
export function resolveSessionDescriptor(
  sessionInfo: Record<string, unknown> | null,
  telemetry: TelemetryData,
): SessionDescriptor | null {
  const trackId = readTrackId(sessionInfo);

  if (sessionInfo === null || trackId === null) return null;

  const weekend = readSection(sessionInfo, "WeekendInfo");
  const current = resolveCurrentSession(sessionInfo, telemetry);
  const { car, carClass } = resolvePlayerCar(sessionInfo);
  const { scheduledSeconds, scheduledLaps } = resolveScheduledLimits(current);

  return Object.freeze({
    sim: IRACING_SIM_ID,
    kind: resolveSessionKind(sessionInfo, telemetry),
    eventType: resolveSessionEventType(sessionInfo, resolveSessionType(sessionInfo, telemetry)),
    team: readWholeNumber(weekend?.TeamRacing) === 1,
    scheduledSeconds,
    scheduledLaps,
    track: Object.freeze({
      sim: IRACING_SIM_ID,
      trackId,
      trackName: scalarText(weekend?.TrackName),
      trackConfigName: readTrackConfigName(sessionInfo),
    }),
    trackDisplayName: readTrackDisplayName(sessionInfo),
    car: car === null ? null : Object.freeze(car),
    carClass,
  });
}
