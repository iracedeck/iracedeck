/**
 * Where the replay is, as the neutral state says it (#714): the session, the
 * viewed car's lap (`12/25`, #801) and whether there is one to step to. Design:
 * `docs/superpowers/specs/2026-10-12-issue-801-replay-control-dial-stepping.md`
 * ("The display").
 *
 * The lap on screen comes from the record first, not from `CarIdxLap`: in a
 * replay watched inside a live session the per-car arrays read the live
 * field, and four snapshots scrubbed back to the camera car racing all read
 * −1 there. A recorded lap of the car's counts only in the session on screen:
 * the record spans every session of the file, so a race watched before the
 * car's first race lap crossing would otherwise show its last qualifying lap.
 * Without a recorded lap for the car at the cursor — no record file, as for a
 * saved replay of a session iRaceDeck never recorded, no laps of that car, or
 * none of it by then in that session — the lap is the camera car's
 * `CarIdxLapCompleted` + 1, the record's own numbering (the recorder stores
 * the lap a crossing starts, `completed + 1`), but only where the per-car
 * arrays are the replay's own (`replay-car-arrays.ts`: a saved replay, or the
 * live edge of an in-session one) and on a reading that is the replay's, not
 * while a jump is under way. Otherwise it is unknown (`--`). A recorded lap
 * the record doesn't hold the end of is not trusted alone: see `lapAt`. Where
 * the session record places the cursor in an instance of that session, only
 * that instance's laps count: a restarted offline event numbers its sessions
 * from 0 again, and the first instance's laps are not the second's. The laps
 * in the session are `replay-lap-count.ts`'s.
 */
import type { LapStartListEntry, ReplaySessionStart } from "@iracedeck/replay-store";
import type { ReplayState, StepsEitherWay } from "@iracedeck/sim-contract";

import { areCarArraysOnScreen } from "./replay-car-arrays.js";
import { findSession, sessionLapCount } from "./replay-lap-count.js";
import type { SimReading } from "./replay-moment.js";
import type { ReplayPosition } from "./replay-position-state.js";
import {
  type IncidentTarget,
  LAP_SPANS,
  listIncidents,
  listRecord,
  NO_CAR_IDX,
  type RecordListing,
  type RecordStepSource,
  stepRecordListing,
} from "./replay-record-step.js";

/**
 * @internal Exported for testing
 *
 * The session the record says `frame` is in, from the session list already
 * read (`listRecord("session", source)`): the last recorded session start at
 * or before it. Null when the list could not be read or holds no start by
 * then.
 */
export function recordedSessionAt(frame: number, listing: RecordListing): number | null {
  return recordedSessionStartAt(frame, listing)?.sessionNum ?? null;
}

/** The recorded session start {@link recordedSessionAt} reads, its instance included. */
function recordedSessionStartAt(frame: number, listing: RecordListing): ReplaySessionStart | null {
  if (!listing.hit || listing.list !== "session") return null;

  let found: ReplaySessionStart | null = null;

  for (const start of listing.entries) {
    if (start.frame > frame) break;

    found = start;
  }

  return found;
}

/** The session on screen, and its instance (`SessionUniqueID`) when the session record can say. */
interface SessionOnScreen {
  readonly sessionNum: number;
  readonly sessionUniqueId: number | null;
}

/**
 * The recorded lap start of the camera car that is on screen at `frame`, from
 * its lap list already read: the last whose landing — the frame a lap step
 * jumps to, a second before the line — is at or before it, and only when it
 * is in `sessionNum` and, when known, its instance `sessionUniqueId`. See
 * {@link recordedLapAt}.
 */
function recordedLapStartAt(
  frame: number,
  listing: RecordListing,
  sessionNum: number | null,
  sessionUniqueId: number | null,
): LapStartListEntry | null {
  if (!listing.hit || listing.list !== "lap" || sessionNum === null) return null;

  let found: LapStartListEntry | null = null;

  for (const start of listing.entries) {
    if (listing.landing(start.frame) > frame) break;

    found = start;
  }

  if (found === null || found.sessionNum !== sessionNum) return null;

  return sessionUniqueId === null || found.sessionUniqueId === sessionUniqueId ? found : null;
}

/**
 * @internal Exported for testing
 *
 * The recorded lap of the camera car that is on screen at `frame`, from its
 * lap list already read (`listRecord("lap", source)`): the last recorded lap
 * start whose landing — the frame a lap step jumps to, a second before the
 * line — is at or before it, so a turn that lands on a lap reads that lap at
 * once rather than the one it is a second from finishing. That lap counts
 * only when it is in `sessionNum`, the session on screen at `frame`: the list
 * spans every session of the file, and the last lap of an earlier session is
 * not the car's lap in a later one it has not yet crossed the line in. With
 * `sessionUniqueId`, it must be that instance's lap too. Null when the list
 * could not be read (no store, no car on camera, no car number), holds no lap
 * by then, the lap found is another session's or instance's, or the session
 * on screen is not known.
 */
export function recordedLapAt(
  frame: number,
  listing: RecordListing,
  sessionNum: number | null,
  sessionUniqueId: number | null = null,
): number | null {
  return recordedLapStartAt(frame, listing, sessionNum, sessionUniqueId)?.lap ?? null;
}

/**
 * @internal Exported for testing
 *
 * The highest lap the record holds for the camera car in instance
 * `sessionUniqueId` of session `sessionNum`, from its lap list already read:
 * a restarted offline event numbers its sessions from 0 again, so the session
 * number alone would count an earlier instance's laps. Null when the instance
 * is not known (nothing is counted then), the list could not be read, or it
 * holds none.
 */
export function recordedMaxLap(
  listing: RecordListing,
  sessionNum: number,
  sessionUniqueId: number | null,
): number | null {
  if (sessionUniqueId === null || !listing.hit || listing.list !== "lap") return null;

  let max: number | null = null;

  for (const start of listing.entries) {
    if (start.sessionNum !== sessionNum || start.sessionUniqueId !== sessionUniqueId) continue;

    if (max === null || start.lap > max) max = start.lap;
  }

  return max;
}

/**
 * The session on screen: on a reading that is the replay's, its
 * `ReplaySessionNum`; while a jump is under way, the session the record puts
 * the pending landing in. Its instance is that of the recorded session start
 * at the cursor, when that start is of the same session, and otherwise
 * unknown. Null when neither can say which session.
 */
function sessionOnScreen(
  { telemetry }: SimReading,
  position: ReplayPosition,
  sessionListing: RecordListing,
): SessionOnScreen | null {
  const start = recordedSessionStartAt(position.frame, sessionListing);

  if (position.seeking) {
    return start === null ? null : { sessionNum: start.sessionNum, sessionUniqueId: start.sessionUniqueId };
  }

  const sessionNum = telemetry?.ReplaySessionNum;

  if (typeof sessionNum !== "number" || sessionNum < 0) return null;

  return { sessionNum, sessionUniqueId: start?.sessionNum === sessionNum ? start.sessionUniqueId : null };
}

/**
 * @internal Exported for testing
 *
 * The camera car's lap on screen from telemetry, for when the record has
 * none: its `CarIdxLapCompleted` + 1, the lap under way in the record's own
 * numbering (`replay-laps.ts` records a crossing as the start of lap
 * `completed + 1`). Only on a reading that is the replay's (`position` not
 * seeking) where the per-car arrays are the replay's own
 * ({@link areCarArraysOnScreen}); null otherwise, and when there is no camera car
 * or its count is missing or negative (−1: not yet on the lap).
 */
export function telemetryLapAt(reading: SimReading, position: ReplayPosition): number | null {
  if (position.seeking || !areCarArraysOnScreen(reading)) return null;

  const { telemetry } = reading;

  const carIdx = telemetry?.CamCarIdx;

  if (typeof carIdx !== "number" || !Number.isInteger(carIdx) || carIdx < 0 || carIdx === NO_CAR_IDX) return null;

  const completed = Array.isArray(telemetry?.CarIdxLapCompleted) ? telemetry.CarIdxLapCompleted[carIdx] : undefined;

  return typeof completed === "number" && Number.isInteger(completed) && completed >= 0 ? completed + 1 : null;
}

/**
 * The lap on screen: the recorded one while the next one is recorded too.
 * Where the record then leaves laps out, or ends, the car may be laps further
 * on, which telemetry says if it can. With neither, the lap is unknown from
 * the line on, since an old one would pass for the right one; at the very end
 * of what is recorded of a session the last lap stands.
 */
function lapAt(
  reading: SimReading,
  position: ReplayPosition,
  laps: RecordListing,
  { sessionNum, sessionUniqueId }: SessionOnScreen,
): number | null {
  const start = recordedLapStartAt(position.frame, laps, sessionNum, sessionUniqueId);
  const counted = telemetryLapAt(reading, position);

  if (start === null || !laps.hit || laps.list !== "lap") return counted;

  const next = laps.entries[laps.entries.indexOf(start) + 1];

  if (next !== undefined && LAP_SPANS.adjacent(start, next)) return start.lap;

  // Up to a second before the line, telemetry still counts the lap before.
  if (counted !== null) return Math.max(start.lap, counted);

  const hasGap = next?.sessionNum === start.sessionNum && next.sessionUniqueId === start.sessionUniqueId;

  return hasGap && position.frame > start.frame ? null : start.lap;
}

/** What {@link replayPlaceAt} says of where the replay is. */
export interface ReplayPlace {
  readonly time: number | null;
  readonly sessionName: string | null;
  readonly lap: number | null;
  readonly lapsTotal: number | null;
  readonly canStep: ReplayState["canStep"];
}

/** The name the session info gives session `sessionNum`, or `S2` when it lists none. */
function sessionNameOf(sessionInfo: unknown, sessionNum: number): string {
  const type = findSession(sessionInfo, sessionNum)?.SessionType;

  return typeof type === "string" && type.trim() !== "" ? type.trim() : `S${sessionNum}`;
}

/**
 * Whether a step each way leads anywhere from `frame`, from the list already
 * read. It leads nowhere only when the record has entries and none lies that
 * way. Every other miss — no store, no car on camera, outside the record, a
 * gap — is left to iRacing's search, which may still move.
 */
function canStepFrom(frame: number, listing: RecordListing): StepsEitherWay {
  const leads = (direction: "next" | "previous"): boolean => {
    const found = stepRecordListing(listing, frame, direction);

    return found.hit || found.reason !== "nothing that way";
  };

  return { back: leads("previous"), forward: leads("next") };
}

/**
 * Whether a step each way leads to an incident of `target`'s car from `frame`
 * (#1641). Every miss is a no, unlike {@link canStepFrom}'s: nothing searches
 * for one car's incidents.
 */
function canStepToIncident(frame: number, target: IncidentTarget, source: RecordStepSource): StepsEitherWay {
  const listing = listIncidents(target, source);
  const leads = (direction: "next" | "previous"): boolean => stepRecordListing(listing, frame, direction).hit;

  return { back: leads("previous"), forward: leads("next") };
}

/**
 * Where the replay is at `position`, or is headed while a jump is under way,
 * by the record `source` holds and by telemetry.
 * `last` is what it said before: the session's name is kept from it while the
 * record can't say which session a jump lands in.
 */
export function replayPlaceAt(
  reading: SimReading,
  position: ReplayPosition,
  source: RecordStepSource,
  last: Pick<ReplayPlace, "sessionName"> | null = null,
): ReplayPlace {
  const { telemetry, sessionInfo } = reading;
  const laps = listRecord("lap", source);
  const sessions = listRecord("session", source);
  const session = sessionOnScreen(reading, position, sessions);
  const place = {
    time: position.time ?? null,
    canStep: {
      lap: canStepFrom(position.frame, laps),
      session: canStepFrom(position.frame, sessions),
      viewedCar: { incident: canStepToIncident(position.frame, "viewed-car", source) },
      myCar: { incident: canStepToIncident(position.frame, "my-car", source) },
    },
  };

  if (session === null) {
    return { ...place, sessionName: position.seeking ? (last?.sessionName ?? null) : null, lap: null, lapsTotal: null };
  }

  const { sessionNum, sessionUniqueId } = session;

  return {
    ...place,
    sessionName: sessionNameOf(sessionInfo, sessionNum),
    lap: lapAt(reading, position, laps, session),
    lapsTotal: sessionLapCount(
      sessionInfo,
      sessionNum,
      telemetry?.CamCarIdx,
      recordedMaxLap(laps, sessionNum, sessionUniqueId),
    ),
  };
}
