/**
 * Which pace car the player follows at a rolling start, and when the green is
 * held for the player's own class.
 *
 * A multi-class rolling start has one pace car per class, each parked in front
 * of its class and released in turn, and iRacing publishes one `SessionState`
 * and one `GreenHeld` for all of them, timed by the FIRST. In the 2026-12-27
 * capture (`__fixtures__/rolling-start-multiclass-20261227.json`, four classes,
 * the player in the last) the session entered `ParadeLaps` while his own pace
 * car still stood parked 23 s later, and `GreenHeld` rose 69 s before his
 * green, against 29 s for the first class. `Green` itself needs nothing here:
 * iRacing shows each driver his own.
 *
 * **Nothing happens with one pace car.** The slice stays inactive and every
 * reader does what it does without it.
 *
 * **The player's pace car is the nearest one ahead of him on the road**, not
 * `DriverInfo.PaceCarIdx`: that read 67, his own, in the capture, but he was in
 * the last class and it is the last index, so one capture cannot say which of
 * the two it means. The nearest is looked up every tick until it has driven
 * {@link START_PACE_CAR_MOVED_M}, and is then kept to the end of the start: a
 * front-row car overlaps its pace car as that one peels off, and the nearest
 * ahead is then the next class's.
 *
 * **The green is held for the player's class at the place it was held for the
 * first.** When `GreenHeld` rises, the first class's pace car marks a place on
 * the track; the player's own reaching it is his moment, which gives him the
 * notice the first class had. The first pace car is found as the player's is,
 * from the first car of the lineup. A pace car that heads for the pits before
 * the mark holds the green at once, and so does anything that leaves the mark
 * unreadable: a call at iRacing's own moment beats none.
 *
 * **The start lasts until the player's own green**, which is after the session
 * has gone to `Racing` for the first class.
 */
import {
  carInWorld,
  Flags,
  forwardGapMeters,
  hasFlag,
  SessionState,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";

import { resolveStandingStart } from "../start-lights.js";
import { createStartPaceCarState, type FollowedPaceCar, type StartPaceCarState } from "../state.js";
import { resolvePaceCars } from "./pace-cars.js";
import { isPitLaneSurface } from "./track-surface.js";

/** How far (m) a parked pace car drives before it counts as moving. */
export const START_PACE_CAR_MOVED_M = 5;

/** The same as a share of the lap, for a track whose length is unknown. */
const START_PACE_CAR_MOVED_PCT = 0.001;

/** What this tick knows of a start behind several pace cars, for the diffs that ask. */
export type StartPaceCarTick = {
  /** The player's own pace car; `null` while it cannot be found. */
  carIdx: number | null;
  /** That car has just driven off. */
  droveOff: boolean;
  /** The green is held for the player's class. */
  greenHeld: boolean;
};

/** The player's own pace car during a start behind several; `null` otherwise. */
export function startPaceCarIdx(slice: StartPaceCarState): number | null {
  return slice.active ? slice.own.carIdx : null;
}

/** Whether the green is held for the player: iRacing's bit, and behind several pace cars (`start`) his own class's turn. */
export function isGreenHeldForPlayer(start: StartPaceCarTick | null, telemetry: TelemetryData): boolean {
  return start !== null ? start.greenHeld : hasFlag(telemetry.SessionFlags ?? 0, Flags.GreenHeld);
}

/** The pace car nearest ahead of a car on the road; `null` when none can be read. */
function nearestPaceCarAhead(
  telemetry: TelemetryData,
  carIdx: number,
  paceCars: ReadonlySet<number>,
  inWorld: (carIdx: number) => boolean,
): number | null {
  let nearest: number | null = null;
  let nearestGap = Number.POSITIVE_INFINITY;

  for (const paceCarIdx of paceCars) {
    // Over a track length of 1 the gap is in laps.
    const gap = forwardGapMeters(telemetry, carIdx, paceCarIdx, 1, inWorld);

    if (gap !== null && gap < nearestGap) {
      nearest = paceCarIdx;
      nearestGap = gap;
    }
  }

  return nearest;
}

/** The first car of the lineup that is in the world and `matches`: the lowest row, line 0 before line 1. */
function firstInLineup(
  telemetry: TelemetryData,
  inWorld: (carIdx: number) => boolean,
  matches: (carIdx: number) => boolean = () => true,
): number | null {
  const lines = telemetry.CarIdxPaceLine;
  const rows = telemetry.CarIdxPaceRow;

  if (!Array.isArray(lines) || !Array.isArray(rows)) return null;

  let first: number | null = null;
  let firstKey = Number.POSITIVE_INFINITY;

  for (let carIdx = 0; carIdx < rows.length; carIdx++) {
    const line = lines[carIdx];
    const row = rows[carIdx];

    if (
      typeof line !== "number" ||
      typeof row !== "number" ||
      line < 0 ||
      row < 0 ||
      !inWorld(carIdx) ||
      !matches(carIdx)
    )
      continue;

    const key = 2 * row + line;

    if (key < firstKey) {
      first = carIdx;
      firstKey = key;
    }
  }

  return first;
}

/**
 * The car whose nearest pace car ahead is the player's: himself in the lineup,
 * the first of his class when he starts from the pit lane, where his place
 * beside the grid says nothing about his class.
 */
function carToLookFrom(
  telemetry: TelemetryData,
  playerCarIdx: number,
  inWorld: (carIdx: number) => boolean,
): number | null {
  const row = telemetry.CarIdxPaceRow?.[playerCarIdx];

  if (typeof row !== "number" || row >= 0) return playerCarIdx;

  const carClass = telemetry.CarIdxClass?.[playerCarIdx];

  return carClass === undefined
    ? playerCarIdx
    : (firstInLineup(telemetry, inWorld, (carIdx) => telemetry.CarIdxClass?.[carIdx] === carClass) ?? playerCarIdx);
}

/**
 * Whether the start is over, asked outside `ParadeLaps`: the session is not
 * racing either, or the player's green has come. A green that came while he
 * watched a replay is known by its absence on the tick back, or by his pace
 * car being parked again.
 */
function isOver(
  slice: StartPaceCarState,
  telemetry: TelemetryData,
  sessionState: SessionState,
  greenHeld: boolean,
  firstTickBack: boolean,
  inWorld: (carIdx: number) => boolean,
): boolean {
  if (sessionState !== SessionState.Racing) return true;

  if (greenHeld) return false;

  const own = slice.own.carIdx;
  const parkedAgain =
    slice.held && own !== null && (!inWorld(own) || telemetry.CarIdxTrackSurface?.[own] === TrkLoc.InPitStall);

  return slice.greenSeen || parkedAgain || (firstTickBack && !hasFlag(telemetry.SessionFlags ?? 0, Flags.Green));
}

/** Follow the pace car nearest ahead of `carIdx` until it has driven off, then keep it. */
function follow(
  followed: FollowedPaceCar,
  carIdx: number | null,
  telemetry: TelemetryData,
  paceCars: ReadonlySet<number>,
  inWorld: (carIdx: number) => boolean,
  movedPct: number,
): void {
  if (followed.moved || carIdx === null) return;

  const nearest = nearestPaceCarAhead(telemetry, carIdx, paceCars, inWorld);

  // A tick that cannot be read changes nothing.
  if (nearest === null) return;

  const pct = telemetry.CarIdxLapDistPct![nearest]!;

  if (nearest !== followed.carIdx) {
    followed.carIdx = nearest;
    followed.parkedPct = pct;

    return;
  }

  followed.moved = forwardLaps(followed.parkedPct, pct) >= movedPct;
}

/** Laps driven from one lap distance to a later one; a step back is none. */
function forwardLaps(from: number, to: number): number {
  const delta = to - from;

  if (delta >= 0) return delta;

  return delta <= -0.5 ? delta + 1 : 0;
}

/** Whether the player's pace car is at the first one's mark, or cannot be waited for. */
function reachedMark(
  slice: StartPaceCarState,
  telemetry: TelemetryData,
  inWorld: (carIdx: number) => boolean,
): boolean {
  const own = slice.own.carIdx;
  const first = slice.first.carIdx;

  if (own === null || first === null || own === first) return true;

  if (isPitLaneSurface(telemetry.CarIdxTrackSurface?.[own])) return true;

  if (slice.toMark === null) {
    const gap = forwardGapMeters(telemetry, own, first, 1, inWorld);

    if (gap === null) return true;

    slice.toMark = gap;
    slice.lastPct = telemetry.CarIdxLapDistPct![own]!;

    return false;
  }

  if (!inWorld(own)) return false;

  const pct = telemetry.CarIdxLapDistPct![own]!;

  slice.toMark -= forwardLaps(slice.lastPct, pct);
  slice.lastPct = pct;

  return slice.toMark <= 0;
}

/**
 * Advance the start behind several pace cars. Runs ahead of every diff that
 * asks about the pace car or the held green, and publishes nothing.
 *
 * @returns what the tick knows; `null` with one pace car or outside a start
 */
export function stepStartPaceCar(
  slice: StartPaceCarState,
  telemetry: TelemetryData,
  sessionInfo: Record<string, unknown> | null,
  playerCarIdx: number,
  trackLengthMeters: number | null,
): StartPaceCarTick | null {
  const sessionState = telemetry.SessionState ?? SessionState.Invalid;

  // A state iRacing has not reported is no news.
  if (sessionState === SessionState.Invalid) return tickOf(slice, false);

  const greenHeld = hasFlag(telemetry.SessionFlags ?? 0, Flags.GreenHeld);
  const paceCars = resolvePaceCars(sessionInfo);
  const inParade = sessionState === SessionState.ParadeLaps;
  const wasParade = slice.wasParade;

  slice.wasParade = inParade;

  const inWorld = carInWorld(telemetry);

  if (!slice.active) {
    if (!inParade || paceCars.size < 2 || playerCarIdx < 0 || resolveStandingStart(sessionInfo)) return null;

    // Only the entry is a start seen to begin. One already running when it can
    // first be read is taken over silently.
    Object.assign(slice, createStartPaceCarState(), {
      active: true,
      wasParade: true,
      driveOffDue: wasParade === false,
    });
  } else if (!inParade && isOver(slice, telemetry, sessionState, greenHeld, wasParade === null, inWorld)) {
    Object.assign(slice, createStartPaceCarState(), { wasParade: false });

    return null;
  }

  const movedPct =
    trackLengthMeters !== null && trackLengthMeters > 0
      ? START_PACE_CAR_MOVED_M / trackLengthMeters
      : START_PACE_CAR_MOVED_PCT;

  follow(slice.own, carToLookFrom(telemetry, playerCarIdx, inWorld), telemetry, paceCars, inWorld, movedPct);

  if (!slice.first.moved) {
    follow(slice.first, firstInLineup(telemetry, inWorld), telemetry, paceCars, inWorld, movedPct);
  }

  // One that cannot be found as the start begins is not waited for: the
  // rolling-start diff speaks at once.
  if (slice.own.carIdx === null) slice.driveOffDue = false;

  const droveOff = slice.driveOffDue && slice.own.moved;

  if (droveOff) slice.driveOffDue = false;

  if (hasFlag(telemetry.SessionFlags ?? 0, Flags.Green)) slice.greenSeen = true;

  // From his green on there is nothing left to hold for him. Once the bit has
  // set the mark it is not asked again: it speaks for the first class.
  if ((greenHeld || slice.toMark !== null) && !slice.held && !slice.greenSeen)
    slice.held = reachedMark(slice, telemetry, inWorld);

  return tickOf(slice, droveOff);
}

function tickOf(slice: StartPaceCarState, droveOff: boolean): StartPaceCarTick | null {
  return slice.active ? { carIdx: slice.own.carIdx, droveOff, greenHeld: slice.held } : null;
}
