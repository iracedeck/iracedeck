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
 * 1. **A move no car can drive is a placement**: judged from the last tick the
 *    car had a position on, by the landmark learner's speed
 *    ({@link PIT_LANE_MAX_PLAUSIBLE_SPEED_MPS}) over the time between the two,
 *    plus {@link PIT_APPROACH_POSITION_SLACK_M}; into the stall, where the car
 *    has slowed for the pits, by {@link PIT_APPROACH_MAX_STALL_SPEED_MPS}. The
 *    time runs from when the position last changed, so a car whose position
 *    froze is judged over the freeze, by at most
 *    {@link PIT_APPROACH_MAX_FREEZE_S}: a car standing still reads the same. One that ends in the stall or
 *    on pit road (a tow, a reset) closes the episode. One that ends still in
 *    the zone starts the distance again from there: the car is where a pitting
 *    car is, but the jump proves nothing driven.
 * 2. **The pit-road line confirms it**: the car's own pit-road flag.
 * 3. **The stall confirms it**: the backstop for a remote car that blinked out
 *    of the world across the line. The player's reader never gets here with
 *    one: its flag turns true first, and a box without it is a placement.
 * 4. **{@link PIT_APPROACH_CONFIRM_M} along the lap confirms it**, still in the
 *    zone. Without a track length or a readable position this clause is off.
 * 5. **The racing surface, or a surface that cannot be read, closes it**: the
 *    clip.
 *
 * A tick out of the world (`NotInWorld`) holds the episode, since a remote car
 * blinks out on pit road (#1212), and the speed check judges where it comes
 * back. After {@link PIT_APPROACH_MAX_ABSENCE_S} the car left rather than
 * blinked, and the episode closes, on the tick it comes back at the latest (one
 * back in the zone starts again there): a car towed from the zone is back in
 * its stall later, and by then any distance reads as driven. The player's
 * reader closes on the first one instead.
 *
 * Decision record:
 * `docs/superpowers/specs/2026-11-21-issue-1728-pit-entry-on-racing-line.md`.
 */
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { pitLaneSignedDeltaPct } from "@iracedeck/track-data";

import type { PitApproachEpisode, PitApproachPosition } from "../state.js";
import { elapsedSeconds, PIT_LANE_MAX_PLAUSIBLE_SPEED_MPS } from "./pit-lane-landmarks.js";

/**
 * How far along the lap a car drives inside the approach zone before the
 * distance alone confirms its entry, in metres, the same for the player and
 * every other car (spec decision 4). Chosen to outlast a clip, some tens of
 * metres, and to leave most of a long approach still ahead (443 m at Bathurst,
 * 502 m at Misano); on the short ones, 39 to 89 m, the pit-road line comes
 * first. So it does at Oran Park (82 m), where a recorded race has clips of 12
 * to 78 m: no clip there can reach this. No clip on a long approach is recorded
 * yet; one longer than half of this would call for a longer distance.
 *
 * A known limit: iRacing paints the zone past some pit exits too, and a car
 * that drives on in it for this far is taken for a pitting one. One car did in
 * the Spa capture (`__fixtures__/pit-lane-landmarks-spa-20261109.json`, car
 * 14): some 500 m beyond the blend line, without pitting.
 */
export const PIT_APPROACH_CONFIRM_M = 100;

/**
 * How much further than the plausible speed allows a car may move between two
 * ticks, in metres. A remote car's lap position repeats and catches up, and a
 * corrected one hops a few metres: at 60 Hz the speed alone allows 2.5 m, so
 * either would read as a tow. Far below the way from an approach to a stall.
 */
export const PIT_APPROACH_POSITION_SLACK_M = 25;

/**
 * The fastest a car gets from the approach zone to its stall on average, in
 * metres a second, pit road at the limit included. A tow puts a car there
 * sooner.
 */
export const PIT_APPROACH_MAX_STALL_SPEED_MPS = 35;

/** How much of a frozen lap position counts as time the car was moving, in seconds. */
export const PIT_APPROACH_MAX_FREEZE_S = 1;

/**
 * How long a car may be out of the world and still be on the approach it left,
 * in seconds: a blink, not a tow or a disconnect. A judgement, no capture
 * measures it. Too short loses the call for one car that blinked longer; too
 * long announces a towed car as pitting.
 */
export const PIT_APPROACH_MAX_ABSENCE_S = 5;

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
  | {
      readonly outcome: "closed";
      /** The car was moved here, not driven: no clip. */
      readonly placed?: true;
    };

const CONFIRMED: PitApproachStep = Object.freeze({ outcome: "confirmed" });
const CLOSED: PitApproachStep = Object.freeze({ outcome: "closed" });
const PLACED: PitApproachStep = Object.freeze({ outcome: "closed", placed: true });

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

/** The reading's position; `null` when it has none. */
export function readPitApproachPosition(reading: PitApproachReading): PitApproachPosition | null {
  const { pct, sessionTime, sessionTick } = reading;

  return pct === null ? null : { pct, sessionTime, sessionTick };
}

/**
 * Whether the car could have driven from `last` to where the reading has it in
 * `elapsed` seconds at `fastest`; `null` when that cannot be judged.
 */
export function couldHaveDriven(
  last: PitApproachPosition | null,
  reading: PitApproachReading,
  elapsed: number,
  fastest: number = PIT_LANE_MAX_PLAUSIBLE_SPEED_MPS,
): boolean | null {
  const { pct, trackLengthM } = reading;

  if (last === null || pct === null || trackLengthM === null) return null;

  const moved = Math.abs(pitLaneSignedDeltaPct(last.pct, pct)) * trackLengthM;

  if (Number.isNaN(moved) || Number.isNaN(elapsed)) return null;

  return moved <= fastest * elapsed + PIT_APPROACH_POSITION_SLACK_M;
}

/** Open an episode on the tick the car arrives in the approach zone. */
export function openPitApproachEpisode(reading: PitApproachReading): PitApproachEpisode {
  const { pct, sessionTime, sessionTick } = reading;

  return {
    startPct: pct,
    last: readPitApproachPosition(reading),
    present: { sessionTime, sessionTick },
    seen: { sessionTime, sessionTick },
    away: false,
  };
}

/**
 * Advance an open episode by one tick (the module header has the rules, in
 * the order they are asked). Pure: the caller keeps the episode it returns.
 */
export function stepPitApproachEpisode(episode: PitApproachEpisode, reading: PitApproachReading): PitApproachStep {
  const { surface, onPitRoad, pct, sessionTime, sessionTick, trackLengthM } = reading;

  // Placed rather than driven here: closed, or started again where it is.
  const placed = (): PitApproachStep =>
    surface === TrkLoc.AproachingPits && !onPitRoad
      ? { outcome: "open", episode: openPitApproachEpisode(reading) }
      : PLACED;
  // `NaN` (no clock moved) is no time that can be judged: held.
  const sinceSeen = elapsedSeconds(episode.seen, sessionTime, sessionTick);

  const absent = elapsedSeconds(episode.present, sessionTime, sessionTick);

  if ((surface === TrkLoc.NotInWorld || episode.away) && absent > PIT_APPROACH_MAX_ABSENCE_S) return placed();

  if (surface === TrkLoc.NotInWorld) return { outcome: "open", episode: { ...episode, away: true } };

  const last = episode.last;
  // Whether the car could have driven here from its last position; `null` when
  // that cannot be judged.
  const driven = couldHaveDriven(
    last,
    reading,
    last === null
      ? Number.NaN
      : Math.min(elapsedSeconds(last, sessionTime, sessionTick), sinceSeen + PIT_APPROACH_MAX_FREEZE_S),
    surface === TrkLoc.InPitStall ? PIT_APPROACH_MAX_STALL_SPEED_MPS : PIT_LANE_MAX_PLAUSIBLE_SPEED_MPS,
  );

  if (driven === false) return placed();

  if (onPitRoad || surface === TrkLoc.InPitStall) return CONFIRMED;

  if (surface !== TrkLoc.AproachingPits) return CLOSED;

  const seen = { sessionTime, sessionTick };

  // The first position seen in the zone starts the distance. A tick without one
  // is no frozen position, so `seen` stays: the next move has all that time.
  if (pct === null) return { outcome: "open", episode: { ...episode, present: seen, away: false } };

  // As does the first one with a clock, when the ones before it had none, and
  // each one while the track length is unknown: nothing before it was judged.
  const timeable = last !== null && (Number.isFinite(last.sessionTime) || Number.isFinite(last.sessionTick));

  if (episode.startPct === null || last === null || !timeable || trackLengthM === null)
    return { outcome: "open", episode: openPitApproachEpisode(reading) };

  // A move that could not be judged proves no distance, and the next tick is
  // judged from the last one that could.
  if (driven === null) return { outcome: "open", episode: { ...episode, present: seen, seen, away: false } };

  if (pitLaneSignedDeltaPct(episode.startPct, pct) * trackLengthM >= PIT_APPROACH_CONFIRM_M) {
    return CONFIRMED;
  }

  return {
    outcome: "open",
    episode: {
      startPct: episode.startPct,
      last: pct === last.pct ? last : { pct, sessionTime, sessionTick },
      present: seen,
      seen,
      away: false,
    },
  };
}
