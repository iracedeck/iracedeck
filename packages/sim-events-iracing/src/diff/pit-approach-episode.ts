/**
 * The approach episode (issue #1728): when a car that drove into the pit
 * approach zone is confirmed to be entering the pits.
 *
 * iRacing reports the approach zone (`TrkLoc.AproachingPits`) by painted area,
 * and at some tracks the racing line runs through it: at Oran Park every car
 * leaving the last corner clips it. The zone edge is therefore the same edge
 * for a pitting car and a clipping one. What separates them comes later, so an
 * arrival opens an episode and only its confirmation is a pit entry.
 *
 * {@link stepPitApproachEpisode} is the one statement of the rule. Its two
 * readers keep their own episodes: `diffPitApproach` (`pit-approach.ts`) for
 * the player and the pit-place tracker (`car-pit-place.ts`) for every car, as
 * the readers of `pit-lap.ts` keep their own latches. Each decides when an
 * episode opens; this module decides how it goes on:
 *
 * 1. **A move no car can drive closes it**: a tow or a reset, judged from the
 *    last tick the car had a position on, by the landmark learner's speed
 *    ({@link PIT_LANE_MAX_PLAUSIBLE_SPEED_MPS}) over the time between the two.
 * 2. **The pit-road line confirms it**: the car's own pit-road flag.
 * 3. **The stall confirms it**: the backstop for a remote car that blinked out
 *    of the world across the line. The player's reader never gets here with
 *    one: its flag turns true first, and a box without it is a placement.
 * 4. **{@link PIT_APPROACH_CONFIRM_M} along the lap confirms it**, still in the
 *    zone. Without a track length or a readable position this clause is off.
 * 5. **The racing surface, or a surface that cannot be read, closes it**: the
 *    clip.
 *
 * A tick out of the world (`NotInWorld`) holds the episode as it is, since a
 * remote car blinks out on pit road (#1212); the speed check judges where it
 * comes back. The player's reader closes on one instead.
 *
 * Decision record:
 * `docs/superpowers/specs/2026-11-21-issue-1728-pit-entry-on-racing-line.md`.
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { pitLaneSignedDeltaPct } from "@iracedeck/track-data";

import type { PitApproachEpisode } from "../state.js";
import { elapsedSeconds, PIT_LANE_MAX_PLAUSIBLE_SPEED_MPS } from "./pit-lane-landmarks.js";

/**
 * How far along the lap a car drives inside the approach zone before the
 * distance alone confirms its entry, in metres, the same for the player and
 * every other car (spec decision 4). Chosen to outlast a clip, some tens of
 * metres, and to leave most of a long approach still ahead (443 m at Bathurst,
 * 502 m at Misano); on the short ones, 39 to 89 m, the pit-road line comes
 * first. No capture of a clip exists yet: if one shows a clip longer than half
 * of this, it becomes twice the longest clip.
 */
export const PIT_APPROACH_CONFIRM_M = 100;

/** What one tick says about one car, as {@link stepPitApproachEpisode} reads it. */
export type PitApproachReading = {
  /** The car's track surface (`TrkLoc`), as the sim sent it. */
  readonly surface: unknown;
  /** The car's own pit-road flag. */
  readonly onPitRoad: boolean;
  /** The car's lap fraction, `null` when it has none this tick (`readPitApproachPct`). */
  readonly pct: number | null;
  /** `SessionTime` in seconds, `NaN` when missing. */
  readonly sessionTime: number;
  /** `SessionTick`, `NaN` when missing: the clock when `SessionTime` repeats. */
  readonly sessionTick: number;
  /** The track length in metres, `null` when unknown. */
  readonly trackLengthM: number | null;
};

/** What a tick made of an open episode: still open, a pit entry, or over without one. */
export type PitApproachStep =
  | { readonly outcome: "open"; readonly episode: PitApproachEpisode }
  | { readonly outcome: "confirmed" }
  | { readonly outcome: "closed" };

const CONFIRMED: PitApproachStep = Object.freeze({ outcome: "confirmed" });
const CLOSED: PitApproachStep = Object.freeze({ outcome: "closed" });

/** A raw lap fraction as an episode reads it: iRacing's -1, and anything that is not a number, is `null`. */
export function readPitApproachPct(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/** The tick's two clocks, as an episode reads them. */
export function readPitApproachClock(telemetry: Pick<TelemetryData, "SessionTime" | "SessionTick">): {
  sessionTime: number;
  sessionTick: number;
} {
  return {
    sessionTime: typeof telemetry.SessionTime === "number" ? telemetry.SessionTime : Number.NaN,
    sessionTick: typeof telemetry.SessionTick === "number" ? telemetry.SessionTick : Number.NaN,
  };
}

/** Open an episode on the tick the car arrives in the approach zone. */
export function openPitApproachEpisode(reading: PitApproachReading): PitApproachEpisode {
  const { pct, sessionTime, sessionTick } = reading;

  return { startPct: pct, last: pct === null ? null : { pct, sessionTime, sessionTick } };
}

/**
 * Advance an open episode by one tick (the module header has the rules, in
 * the order they are asked). Pure: the caller keeps the episode it returns.
 */
export function stepPitApproachEpisode(episode: PitApproachEpisode, reading: PitApproachReading): PitApproachStep {
  const { surface, onPitRoad, pct, trackLengthM } = reading;

  if (surface === TrkLoc.NotInWorld) return { outcome: "open", episode };

  const last = episode.last;
  // Metres a second since the last position; `null` when it cannot be judged.
  let speed: number | null = null;

  if (last !== null && pct !== null && trackLengthM !== null) {
    speed =
      (Math.abs(pitLaneSignedDeltaPct(last.pct, pct)) * trackLengthM) /
      elapsedSeconds(last, reading.sessionTime, reading.sessionTick);

    if (Number.isNaN(speed)) speed = null;
  }

  if (speed !== null && speed > PIT_LANE_MAX_PLAUSIBLE_SPEED_MPS) return CLOSED;

  if (onPitRoad || surface === TrkLoc.InPitStall) return CONFIRMED;

  if (surface !== TrkLoc.AproachingPits) return CLOSED;

  // The first position seen in the zone starts the distance.
  if (pct === null) return { outcome: "open", episode };

  if (episode.startPct === null || last === null) return { outcome: "open", episode: openPitApproachEpisode(reading) };

  // A move that could not be judged proves no distance, and the next tick is
  // judged from the last one that could.
  if (speed === null) return { outcome: "open", episode };

  if (pitLaneSignedDeltaPct(episode.startPct, pct) * (trackLengthM as number) >= PIT_APPROACH_CONFIRM_M) {
    return CONFIRMED;
  }

  return {
    outcome: "open",
    episode: {
      startPct: episode.startPct,
      last: { pct, sessionTime: reading.sessionTime, sessionTick: reading.sessionTick },
    },
  };
}
