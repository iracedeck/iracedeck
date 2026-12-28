import { forwardDistanceMeters } from "@iracedeck/race-model";

import { TrkLoc } from "./types.js";
import type { TelemetryData } from "./types.js";

export interface FindNearestCarOptions {
  /** Predicate to skip specific car indices (e.g., pace car, spectators) */
  skipIdx?: (idx: number) => boolean;
}

/**
 * How far below zero (lap fraction) a `CarIdxLapDistPct` may read and still be
 * a car at the start/finish line rather than a car out of the world (issue
 * #1682). iRacing's not-in-world sentinel is `-1`; a car that has just crossed
 * the line can read a float-noise fraction a hair below zero for a tick (car 4
 * read -0.00004 the tick after its pit-lane crossing in the 2026-11-10 replay
 * capture). A thousandth of a lap is far above that noise and far below the
 * sentinel.
 */
export const LAP_FRACTION_LINE_TOLERANCE = 0.001;

/**
 * A car's lap fraction (`CarIdxLapDistPct`) as a reading of where it is on the
 * lap, or `null` when it says the car is nowhere (issue #1682): the value when
 * it is a finite number above `-`{@link LAP_FRACTION_LINE_TOLERANCE}, else
 * `null`. A fraction in `(-0.001, 0)` is the line, returned as it stands (not
 * clamped), so `CarIdxLapCompleted + fraction` stays continuous across it:
 * 7 - 0.00004 = 6.99996, just short of 7.
 *
 * It is the one test of whether a lap fraction is a reading, and every reader
 * of one takes it (issue #1742): {@link carInWorld} and the reference-car
 * checks of {@link findNearestCarOnTrack} and {@link nearestCarGapMeters}
 * below, `calculateRacePositions` (`position-utils.ts`), and in
 * `sim-events-iracing` the line-progress reading every live and replay order
 * reads. A raw `>= 0` test drops a car at the line for a tick — out of the
 * order, a hole among its track neighbours — while taking the near-zero value
 * as the line costs nothing where it never occurs, since the sentinel is `-1`.
 *
 * A reader that measures round the lap rather than adding the fraction to a
 * lap count maps a reading into `[0, 1)` first ({@link lapPosition}), so the
 * circular arithmetic never sees a negative position.
 */
export function readLapFraction(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > -LAP_FRACTION_LINE_TOLERANCE ? value : null;
}

/**
 * Where a lap-fraction reading (one {@link readLapFraction} accepted) sits on
 * the lap, in `[0, 1)`: a fraction a hair below zero is just short of the line,
 * so -0.00004 sits at 0.99996, the same place `CarIdxLapCompleted + fraction`
 * puts it. The circular distances below assume both ends in `[0, 1)`; a raw
 * -0.00004 against 0.99999 would make `(x - y + 1) % 1` negative and
 * `|x - y|` greater than one.
 */
function lapPosition(fraction: number): number {
  return fraction < 0 ? fraction + 1 : fraction;
}

/**
 * Whether a car currently exists in the sim world — the one in-world test the
 * live-field consumers share (issue #968): the track-order primitive below, the
 * nearest-gap helper behind the spotter's clear confirmation, and the caution
 * lineup in `sim-events-iracing`.
 *
 * The number-ordered camera walks (Camera Controls' Cycle by Car # and Cycle
 * by Race Position on the dial, the keypad Cycle Car mode, Replay Control's
 * Number Order keys) do NOT use it any more (issue #1281): they used to
 * filter with it (#885) on the premise that iRacing ignores a camera switch
 * to a car no longer in the world; that premise was measured false (the
 * switch works, live and in a replay), and the per-car arrays this predicate
 * reads show the LIVE field during an in-session replay, so those walks now
 * cover every car the session has had instead.
 *
 * No camera path reaches this predicate any more. The last was Replay
 * Control's dormant dial rotation on the `jump-to-my-car` mode, through
 * `findNearestCarOnTrack` below — physical track order, not the number order
 * the walks above use — and #1316 deleted it when the action's dial was
 * rebuilt. A camera walk built on it again would skip a departed car in a
 * replay, because this predicate reads the live field there too.
 *
 * A car counts as present when it has a lap distance that is a reading
 * ({@link readLapFraction}: a hair below zero is the line, `-1` is nowhere;
 * #1742) AND a track surface other than `NotInWorld`. Both halves earn their
 * place: iRacing normally
 * clears a car's `CarIdxLapCompleted` / `CarIdxLapDistPct` /
 * `CarIdxTrackSurface` together as it leaves the world (dump-file inspection
 * recorded in `sim-events-iracing`'s `race-finish.ts`), but a despawned car can
 * be observed holding a stale, still-valid `CarIdxLapDistPct` for a tick — the
 * #885 report — and only the surface rejects that one.
 *
 * The translator keeps its OWN in-world tests (`race-finish.ts`,
 * `hasLiveProgress`) because position scoring genuinely needs the lap count;
 * this predicate is the shared rule for "is it on the live field right now".
 *
 * **There is deliberately NO `CarIdxLapCompleted` condition — do not add one.**
 * That field counts COMPLETED laps, so it reads `-1` for every active car until
 * its first start/finish crossing. A lap-count condition therefore marks the
 * entire formation lap as "nobody is here": it was removed from
 * `findNearestCarOnTrack` for that reason in issue #307 (snapshot
 * `20260417-081043`, every car at `laps = -1`), and re-adding it to the
 * predicate the camera / replay cycles then used silently killed those cycles
 * for a whole lap (issue #968). It also earns nothing — the surface check
 * already rejects every despawn it would.
 *
 * This is a per-tick snapshot with deliberately NO freeze/debounce, unlike the
 * translator's position tracking (`sim-events-iracing`'s `race-finish.ts`),
 * which starts from the same signals but remembers a last-known-good score: a
 * one-tick `NotInWorld` blink here at worst drops a live car from one tick's
 * answer, and the next tick recovers — which doesn't justify carrying per-car
 * history in a per-tick predicate.
 *
 * Callers get a per-car closure so the telemetry arrays are resolved once per
 * walk rather than per candidate. With no per-car arrays at all (out of
 * session) every car counts as present: there is nothing to judge absence by,
 * and the consumers' own fallbacks handle that case.
 */
export function carInWorld(telemetry: TelemetryData | null): (carIdx: number) => boolean {
  const lapDistPct = telemetry?.CarIdxLapDistPct as number[] | undefined;

  if (!Array.isArray(lapDistPct)) return () => true;

  const trackSurface = telemetry?.CarIdxTrackSurface as number[] | undefined;

  return (carIdx) => readLapFraction(lapDistPct[carIdx]) !== null && trackSurface?.[carIdx] !== TrkLoc.NotInWorld;
}

/**
 * Find the physically closest car on track ahead or behind a reference car.
 * Uses circular track distance based on CarIdxLapDistPct (0.0–1.0), regardless of lap count.
 *
 * When the reference car has no valid track position (e.g., disconnected), falls back to
 * the car closest to the start/finish line for both directions.
 *
 * @param telemetry - Current telemetry data
 * @param referenceCarIdx - The car index to measure from (e.g., CamCarIdx or PlayerCarIdx)
 * @param direction - "ahead" or "behind" on the physical track
 * @param options - Optional filters (e.g., skip pace car)
 * @returns The carIdx of the nearest car, or null if no candidates
 */
export function findNearestCarOnTrack(
  telemetry: TelemetryData | null,
  referenceCarIdx: number,
  direction: "ahead" | "behind",
  options?: FindNearestCarOptions,
): number | null {
  if (!telemetry?.CarIdxLapDistPct) return null;

  if (referenceCarIdx < 0) return null;

  const lapDistPct = telemetry.CarIdxLapDistPct as number[];
  const inWorld = carInWorld(telemetry);
  const skipIdx = options?.skipIdx;

  // The reference car's position is a reading by the same test every lap
  // fraction takes (`readLapFraction`, #1742): a hair below zero is the line.
  const currentReading = readLapFraction(lapDistPct[referenceCarIdx]);
  const currentDist = currentReading === null ? null : lapPosition(currentReading);

  let bestIdx: number | null = null;
  let bestDist = Infinity;

  for (let idx = 0; idx < lapDistPct.length; idx++) {
    if (idx === referenceCarIdx) continue;

    // Skip disconnected/empty slots and cars that have left the world (a lap
    // distance that is no reading fails `inWorld` on its own). Lap count is
    // deliberately not part of this test — see `carInWorld` (#307, #968).
    if (!inWorld(idx)) continue;

    if (skipIdx?.(idx)) continue;

    const pos = lapPosition(lapDistPct[idx]);

    if (currentDist !== null) {
      const dist = direction === "ahead" ? (pos - currentDist + 1.0) % 1.0 : (currentDist - pos + 1.0) % 1.0;

      if (dist > 0 && dist < bestDist) {
        bestDist = dist;
        bestIdx = idx;
      }
    } else {
      // No reference position — fall back to car closest to start/finish line
      const distToSF = Math.min(pos, 1.0 - pos);

      if (distToSF < bestDist) {
        bestDist = distToSF;
        bestIdx = idx;
      }
    }
  }

  return bestIdx;
}

/**
 * Smallest circular on-track gap (meters) from the reference car to any other
 * in-world car, using `CarIdxLapDistPct` (0.0–1.0) × `trackLengthMeters`.
 * Returns null when the data needed is unavailable. Used by the spotter's
 * "clear" confirmation buffer (issue #651) to confirm a car has actually pulled
 * away before announcing clear.
 */
export function nearestCarGapMeters(
  telemetry: TelemetryData | null,
  referenceCarIdx: number,
  trackLengthMeters: number,
): number | null {
  if (!telemetry?.CarIdxLapDistPct || referenceCarIdx < 0 || !(trackLengthMeters > 0)) return null;

  const lapDistPct = telemetry.CarIdxLapDistPct as number[];
  const inWorld = carInWorld(telemetry);
  // The reference car takes the same reading test as every lap fraction
  // (`readLapFraction`, #1742): a hair below zero is the line, -1 is nowhere.
  const myReading = readLapFraction(lapDistPct[referenceCarIdx]);

  if (myReading === null) return null;

  const me = lapPosition(myReading);

  let best = Infinity;

  for (let idx = 0; idx < lapDistPct.length; idx++) {
    if (idx === referenceCarIdx) continue;

    // Same in-world rule as every other consumer (`carInWorld`, #968) — it
    // already rejects a lap distance that is no reading.
    if (!inWorld(idx)) continue;

    let frac = Math.abs(lapPosition(lapDistPct[idx]) - me);

    if (frac > 0.5) frac = 1 - frac; // shortest way around the loop

    if (frac < best) best = frac;
  }

  if (!Number.isFinite(best)) return null;

  return best * trackLengthMeters;
}

/**
 * Where one car is on the lap, in `[0, 1)`, or `null` when it is not in the
 * world by the shared {@link carInWorld} rule or the tick carries no lap
 * distances. For a caller that hands places round the lap to sim-neutral code
 * (#1170) rather than asking for a gap here.
 */
export function carLapPosition(telemetry: TelemetryData | null, carIdx: number): number | null {
  if (!telemetry?.CarIdxLapDistPct || !carInWorld(telemetry)(carIdx)) return null;

  return lapPosition((telemetry.CarIdxLapDistPct as number[])[carIdx]);
}

/**
 * The distance (meters) from one named car FORWARD round the lap to another:
 * how far `fromIdx` must travel to reach where `toIdx` is now, from
 * `CarIdxLapDistPct` × `trackLengthMeters`. Always in `[0, trackLength)`, so
 * a car just behind reads as nearly a full lap ahead — the caller decides what
 * "more than half a lap" means to it.
 *
 * A PAIRWISE measurement between two cars the caller has already identified
 * some other way (issue #1168: the car the pace lineup tells the player to
 * follow), which is what separates it from the two helpers above. It walks
 * nothing and ranks nobody, so it is not a track-order primitive and
 * `.claude/rules/race-positions.md`'s "never sort cars by lap distance" rule
 * does not reach it; nor is it {@link nearestCarGapMeters}, which answers for
 * whichever car happens to be closest in either direction. Under a caution run
 * double file that nearest car is the one alongside in the other lane.
 *
 * `null` when it cannot be measured: no lap-distance array, no usable track
 * length, the same car twice, or either car not in the world by the shared
 * {@link carInWorld} rule — a car that has left keeps a stale lap distance for
 * a tick, and a distance to where it was is not a gap.
 *
 * `inWorld` is that rule's predicate for THIS telemetry, for a caller that
 * measures many pairs on one tick and has already built it (`carInWorld`
 * returns a closure over the tick's arrays, and one per pair adds up at tick
 * rate). Leave it out and it is built here; pass anything but
 * `carInWorld(telemetry)` and the answer is no longer this function's.
 */
export function forwardGapMeters(
  telemetry: TelemetryData | null,
  fromIdx: number,
  toIdx: number,
  trackLengthMeters: number | null,
  inWorld?: (carIdx: number) => boolean,
): number | null {
  if (!telemetry?.CarIdxLapDistPct || trackLengthMeters === null || !(trackLengthMeters > 0)) return null;

  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return null;

  const present = inWorld ?? carInWorld(telemetry);

  // `carInWorld` has already rejected a lap distance that is no reading; one a
  // hair below zero is the line, mapped onto the lap by `lapPosition`.
  if (!present(fromIdx) || !present(toIdx)) return null;

  const lapDistPct = telemetry.CarIdxLapDistPct as number[];

  return forwardDistanceMeters(lapPosition(lapDistPct[fromIdx]), lapPosition(lapDistPct[toIdx]), trackLengthMeters);
}
