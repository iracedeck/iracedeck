/**
 * One reading of the replay, taken whole (#714): what the neutral state's
 * `replay` and `camera` groups are worked out from, so that both say the same
 * moment, and a change of any of it is a new object. Not in it are the record
 * of the laps and sessions, and the race order, which each group looks up.
 */
import { replaySpeedFromTelemetry, type TelemetryData } from "@iracedeck/iracing-sdk";

import { now } from "./engine-clock.js";
import { isRaceStartUnavailable, lastListedSessionNum } from "./green-flag-target.js";
import { readSessionInfo } from "./lap-press.js";
import { readReplayPosition } from "./replay-command-gate.js";
import { engineReads } from "./replay-engine-env.js";
import { type ReplaySpeed, speedMultiplier } from "./replay-jump-speed.js";
import { createMarkersReader, type MarkersReading } from "./replay-markers-view.js";
import type { ReplayPosition } from "./replay-position-state.js";
import { pendingReplaySearch, type ReplaySearchTarget } from "./replay-search-queue.js";
import { rememberedSpeed } from "./replay-speed-state.js";
import { shownReplaySpeed } from "./replay-speed-view.js";

/** What the sim said, and whether a replay is what it said it of. */
export interface SimReading {
  readonly telemetry: TelemetryData | null;
  readonly sessionInfo: unknown;
  /** Whether a replay is on screen: the controller's debounced answer (#1324). */
  readonly isOnScreen: boolean;
  /** Whether the loaded session is a saved replay. */
  readonly isSavedReplay: boolean;
}

/** A {@link SimReading} and what the engine knows beside it. */
export interface ReplayMoment extends SimReading {
  /** Where the replay is or is headed. `null` outside a replay, and on a tick read mid-seek. */
  readonly position: ReplayPosition | null;
  /** How fast it plays: 1 as it was driven, negative backwards. `null` when nothing says. */
  readonly speed: number | null;
  readonly resumeSpeed: number;
  /** Whether the event has a race, or `null` with no session listed. */
  readonly hasRace: boolean | null;
  readonly searchFor: ReplaySearchTarget | null;
  readonly searchStepsLeft: number;
  /** The session's markers, or `null` when they can't be told. */
  readonly markers: MarkersReading | null;
}

/** Whether a replay is on screen and the reading can't say where it is: a tick read mid-seek, which carries frame 0. */
export function isMidSeek({ isOnScreen, position }: Pick<ReplayMoment, "isOnScreen" | "position">): boolean {
  return isOnScreen && position === null;
}

/** Whether a move of the plugin's is on its way, so that the per-car arrays are not yet those of where it leads. */
export function isMoving({ isOnScreen, position }: Pick<ReplayMoment, "isOnScreen" | "position">): boolean {
  return isOnScreen && position?.seeking === true;
}

/** Whether the reading is of a replay that stands still. iRacing ticks no more then, whatever moves in it. */
export function isPausedReplay({ isOnScreen, speed }: Pick<ReplayMoment, "isOnScreen" | "speed">): boolean {
  return isOnScreen && speed === 0;
}

const isSamePosition = (a: ReplayPosition | null, b: ReplayPosition | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.frame === b.frame &&
    a.time === b.time &&
    a.endFrame === b.endFrame &&
    a.seeking === b.seeking);

function isSameMoment(a: ReplayMoment, b: ReplayMoment): boolean {
  const { position, ...rest } = a;

  return (
    isSamePosition(position, b.position) &&
    Object.entries(rest).every(([key, value]) => Object.is(value, b[key as keyof ReplayMoment]))
  );
}

/**
 * Returns what reads the moment it is now: the same object while nothing in it
 * has changed. The race and the speed are looked up again only when what they
 * are read from is another object, so a read costs next to nothing while
 * iRacing has written nothing.
 */
export function createReplayMomentReader(): () => ReplayMoment {
  const readMarkers = createMarkersReader();
  let last: ReplayMoment | null = null;
  let sampled: ReplaySpeed | null = null;

  return () => {
    const reads = engineReads();
    const telemetry = reads.readTelemetry();
    const sessionInfo = readSessionInfo();
    const isOnScreen = reads.inReplay();

    if (telemetry !== last?.telemetry) sampled = telemetry && replaySpeedFromTelemetry(telemetry);

    // Before the speed: it settles what is under way, which a speed may be waiting for.
    const position = isOnScreen ? readReplayPosition(telemetry) : null;
    const shown = shownReplaySpeed(sampled, now());
    const search = pendingReplaySearch();
    const moment: ReplayMoment = {
      telemetry,
      sessionInfo,
      isOnScreen,
      isSavedReplay: reads.isSavedReplay(),
      position,
      // With nothing sent and nothing reported, "paused" would be a guess.
      speed: sampled === null && shown.speed === 0 ? null : speedMultiplier(shown),
      resumeSpeed: speedMultiplier(rememberedSpeed()),
      hasRace: last !== null && last.sessionInfo === sessionInfo ? last.hasRace : readHasRace(sessionInfo),
      searchFor: search?.target ?? null,
      searchStepsLeft: search?.count ?? 0,
      markers: readMarkers(),
    };

    if (last === null || !isSameMoment(last, moment)) last = moment;

    return last;
  };
}

function readHasRace(sessionInfo: unknown): boolean | null {
  return lastListedSessionNum(sessionInfo) === null ? null : !isRaceStartUnavailable(sessionInfo);
}
