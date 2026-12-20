/**
 * The line-progress steps, live and replay (issues #1682, #1742).
 *
 * At the start/finish line, `CarIdxLapCompleted` can step a tick before or
 * after `CarIdxLapDistPct` wraps (#1572). The plain sum is then a lap off for
 * that tick, and a ranking on it moves a car a lap ahead or behind and back:
 * in the 2026-11-10 replay capture the camera car blinked P5 → P6 → P5 nine
 * times. Every reader of race progress reads the corrected scale instead, and
 * these two steps are where it is read, each car once per tick:
 *
 * - **`stepLiveProgress`**, the first step of every live tick, in every
 *   session and phase, against the `liveProgress` slice. The freeze, the
 *   canonical order, the standings and the opponent readers, the pair gap and
 *   the traces read its readings.
 * - **`stepReplayProgress`**, on every tick the translator's replay guard
 *   swallows, against the `replayProgress` slice. On a replay frame the
 *   canonical order cannot use the live freeze, because a scrubbed timeline
 *   breaks the forward-motion assumption it rests on (#603), and ranks by
 *   these readings.
 *
 * Both run the one per-tick loop, {@link readLineProgress}, through the one
 * per-car reading (`readCarLineProgress` in `car-progress.ts`), each under its
 * own policy: `LIVE_CAR_PROGRESS_POLICY` and {@link REPLAY_CAR_PROGRESS_POLICY}.
 * The policies differ in their span, since live telemetry never rewinds, and
 * possibly in their run's length, once a live capture measures it. The
 * translator pairs each tick's readings with the telemetry object they were
 * taken from, so a reader between ticks takes them only for that telemetry.
 *
 * This module keeps only the steps' ordering and their slices; every per-car
 * rule — validity, the correction, continuation, confirmation, the memory of a
 * car before its first crossing — is the core's, so the live and the replay
 * readings cannot drift apart except by the policy. It publishes nothing.
 */
import { readLapFraction, type TelemetryData } from "@iracedeck/iracing-sdk";

import type { LineProgressState } from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import {
  type CarProgressPolicy,
  type CarProgressTickContext,
  LIVE_CAR_PROGRESS_POLICY,
  plainCarProgress,
  type ProgressReadings,
  readCarLineProgress,
  withinCorrectionSpan,
} from "./car-progress.js";

/** Which line-progress step read a tick's readings: the live step or the replay step. */
export type LineProgressSource = "live" | "replay";

/**
 * One tick's line-progress readings and the step that read them, as the
 * canonical order takes them (`race-order.ts`): the replay step's are ranked
 * as a replay frame, the live step's go through the freeze. The translator
 * pairs them with the telemetry object they were read from and hands them
 * only for that telemetry.
 */
export type LineProgressReadings = {
  /** The step that read them. */
  readonly source: LineProgressSource;
  /** Each car's progress, by carIdx ({@link ProgressReadings}). */
  readonly progress: ProgressReadings;
};

/**
 * The replay step's policy (issue #1682), and why each choice is what it is:
 *
 * - **Both directions.** A replay rewinds as often as it plays (the capture
 *   steps `SessionTime` back 0.2 s a tick). The nine blinks are on forward
 *   ticks, but a forward-only span breaks every car's chain at each rewind
 *   tick, and the cars about to cross resume inside the band, where the
 *   band-exit rule never confirms them: under a forward span without a run 8
 *   of the 9 stay. This is the one choice the live policy does not share.
 * - **Confirmed by a run of three.** Car 4's crossing in the capture is on pit
 *   road at pit speed, inside the line guard band for the 400 ticks before it,
 *   so the band-exit rule never confirms it. Three continuing readings at
 *   distinct `SessionTime`s cannot all be a lap off when the disagreement lasts
 *   one tick; a repeated reading (a paused replay, or arrays standing still
 *   while the clock runs) adds nothing.
 * - **A hair below zero is the line.** Car 4 reads -0.00004 for a tick after
 *   its crossing; a `>= 0` test drops it from the order for that tick and
 *   moves every car behind it up. `readLapFraction` takes it as the line.
 */
export const REPLAY_CAR_PROGRESS_POLICY: CarProgressPolicy = {
  span: "both",
  confirmRun: 3,
  readLapFraction,
};

/**
 * What a car reads on a tick its unit threw on (#1742), each step's choice:
 *
 * - **`"plain"`, the live step.** The plain sum through the same core
 *   (`plainCarProgress`), as on a tick the whole step threw on. Live, a car
 *   with no reading is a car out of the world to every reader: the freeze
 *   would hold it at its anchor and release it on the next tick into
 *   `positionJustReleased`, which the overtake diff's retirement latch reads
 *   as a retirement, so a pass on that car would lose its "Nice pass".
 * - **`"absent"`, the replay step.** No reading (`null`): on a replay frame
 *   that only leaves the car out of that frame's ranking.
 */
export type LineProgressUnitFallback = "plain" | "absent";

/** The unit runner's emit: the steps publish nothing. */
const noEmit = (): void => {};

/**
 * Read this tick's progress for every car under `policy`, against the
 * slice's memory, and return it: the one loop both line-progress steps run.
 *
 * Returns `null` — and drops every car's memory — when either progress array
 * is missing: there is nothing to read, and every reader falls back to its
 * own reading. Otherwise every car up to the shorter of the two arrays gets an
 * entry: its progress, or `null` for a reading the core takes as no reading
 * (a non-finite value, a negative lap count, a fraction the policy rejects,
 * such as iRacing's `-1`), which also drops the car's memory.
 *
 * **Before the first crossing** (#1742, decision 1). A car in the world whose
 * counter is still −1 — a fraction the policy reads and a
 * `CarIdxTrackSurface` other than `NotInWorld` — keeps its reading as memory,
 * so its first crossing is corrected like any other, but its entry stays
 * `null`: the order leaves it unranked until that crossing, as before (#307).
 * Both steps keep this memory. Live it matters most, since a standing start's
 * first crossings come just after the green, inside the overtake hold; on a
 * replay it corrects the first crossings of a replayed start the same way,
 * and it costs nothing elsewhere, since such a car's entry is `null` either
 * way. A missing surface array, or an entry that is not a whole number, is no
 * evidence the car is in the world, and keeps no memory (the rule before
 * #1742), so neither step reads a car as in the world on the counter and the
 * fraction alone.
 *
 * A reading is corrected against the car's confirmed last progress only when
 * the tick lies within `CAR_PROGRESS_LINE_MAX_SPAN_S` of the last read, in the
 * policy's direction. A gap past that span, a tick the wrong way under a
 * forward span, a non-finite `SessionTime`, or a tick after one the loop did
 * not finish (it threw, or found no arrays) leaves every reading uncorrected
 * and unconfirmed: it continues nothing, and the run rebuilds from it.
 * `lastReadSessionTime` is cleared on entry and written only once the loop has
 * completed, which is what makes a throw read as "no previous tick".
 *
 * Each car runs as a unit (`runUnit`, #1559; the package's per-car rule): its
 * memory is dropped before the unit and written last inside it, so a car whose
 * unit throws starts again as a first reading on the next tick, while every
 * other car keeps its reading. What the car reads this tick is `onUnitThrow`'s
 * choice ({@link LineProgressUnitFallback}).
 */
export function readLineProgress(
  slice: LineProgressState,
  telemetry: TelemetryData,
  policy: CarProgressPolicy,
  runUnit: UnitRunner,
  onUnitThrow: LineProgressUnitFallback,
): (number | null)[] | null {
  const previousSessionTime = slice.lastReadSessionTime;

  slice.lastReadSessionTime = null;

  const lc = telemetry.CarIdxLapCompleted as unknown[] | undefined;
  const pct = telemetry.CarIdxLapDistPct as unknown[] | undefined;

  if (!Array.isArray(lc) || !Array.isArray(pct)) {
    slice.lastProgress.length = 0;
    slice.lastProgressConfirmed.length = 0;
    slice.continuingRun.length = 0;

    return null;
  }

  // Read only for a car whose counter is still -1; missing = no memory for one.
  const rawSurface = telemetry.CarIdxTrackSurface as unknown;
  const surface = Array.isArray(rawSurface) ? (rawSurface as unknown[]) : undefined;
  const rawSessionTime = telemetry.SessionTime;
  const sessionTime = typeof rawSessionTime === "number" && Number.isFinite(rawSessionTime) ? rawSessionTime : null;
  const tick: CarProgressTickContext = {
    inSpan: sessionTime !== null && withinCorrectionSpan(previousSessionTime, sessionTime, policy.span),
    distinctSessionTime: sessionTime !== previousSessionTime,
  };
  const carCount = Math.min(lc.length, pct.length);
  const progress = new Array<number | null>(carCount).fill(null);

  for (let i = 0; i < carCount; i++) {
    const last = {
      progress: slice.lastProgress[i],
      confirmed: slice.lastProgressConfirmed[i] === true,
      run: slice.continuingRun[i] ?? 0,
    };

    // Withheld until the unit completes: a car whose unit throws has no
    // memory on the next tick, so its next reading is a first one.
    slice.lastProgress[i] = undefined;
    slice.lastProgressConfirmed[i] = false;
    slice.continuingRun[i] = 0;

    const read = runUnit<never>(noEmit, () => {
      const reading = readCarLineProgress(lc[i], pct[i], last, tick, policy, surface?.[i]);

      if (reading === null) return;

      // Memory only for a car before its first crossing: never ranked.
      if (!reading.beforeFirstCrossing) progress[i] = reading.progress;

      slice.lastProgress[i] = reading.progress;
      slice.lastProgressConfirmed[i] = reading.confirmed;
      slice.continuingRun[i] = reading.run;
    });

    // The car's own fallback, a unit of its own: one that throws too leaves
    // the car with no reading, and every other car keeps its own.
    if (!read && onUnitThrow === "plain") {
      runUnit<never>(noEmit, () => {
        progress[i] = plainCarProgress(telemetry, i);
      });
    }
  }

  // A car the arrays no longer reach has no reading either.
  if (slice.lastProgress.length > carCount) slice.lastProgress.length = carCount;

  if (slice.lastProgressConfirmed.length > carCount) slice.lastProgressConfirmed.length = carCount;

  if (slice.continuingRun.length > carCount) slice.continuingRun.length = carCount;

  slice.lastReadSessionTime = sessionTime;

  return progress;
}

/**
 * Read this replay frame's progress for every car ({@link readLineProgress}
 * under {@link REPLAY_CAR_PROGRESS_POLICY}), against the `replayProgress`
 * slice. The translator runs it on every tick its replay guard swallows.
 */
export function stepReplayProgress(
  slice: LineProgressState,
  telemetry: TelemetryData,
  /** The translator hands `steps.runUnit`; the default catches nothing, so these tests stay loud. */
  runUnit: UnitRunner = runUnitsDirectly,
  /**
   * @internal The policy, for the tests that show each of its choices is
   * load-bearing; the translator never passes one.
   */
  policy: CarProgressPolicy = REPLAY_CAR_PROGRESS_POLICY,
): (number | null)[] | null {
  return readLineProgress(slice, telemetry, policy, runUnit, "absent");
}

/**
 * Read this live tick's progress for every car ({@link readLineProgress}
 * under `LIVE_CAR_PROGRESS_POLICY`), against the live slice (#1742,
 * decision 1). It has no gate but the data: it reads in every session and
 * phase, so its memory runs on through ticks the trace step's gate refuses.
 * The slice has the replay slice's shape (`LineProgressState`); the two are
 * separate slices, so neither step's memory ever reads the other's frames.
 */
export function stepLiveProgress(
  slice: LineProgressState,
  telemetry: TelemetryData,
  /** The translator hands `steps.runUnit`; the default catches nothing, so these tests stay loud. */
  runUnit: UnitRunner = runUnitsDirectly,
  /**
   * @internal The policy, for the tests that show each of its choices is
   * load-bearing; the translator never passes one.
   */
  policy: CarProgressPolicy = LIVE_CAR_PROGRESS_POLICY,
): (number | null)[] | null {
  return readLineProgress(slice, telemetry, policy, runUnit, "plain");
}
