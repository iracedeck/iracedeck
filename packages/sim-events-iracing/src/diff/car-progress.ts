/**
 * The per-tick car-progress step (issue #1572).
 *
 * Reads every car's race progress (`CarIdxLapCompleted + CarIdxLapDistPct`)
 * once per live tick, records it in the car's crossing-time trace (issue
 * #933) and hands the tick's readings on as a value. It is the one place that
 * states when race progress is read at all — in a race, past the green, while
 * the player is racing — so the gap diff (`diffGaps`) and the sector timer,
 * which both take its result, cannot disagree about it, and neither re-derives
 * the gate.
 *
 * It also states once what a car's progress IS at the start/finish line,
 * where iRacing's two arrays can disagree for a tick ({@link readCarProgress}),
 * through the one per-car reading ({@link readCarLineProgress}) and its
 * policies. The per-tick loop over every car is `readLineProgress`
 * (`line-progress.ts`), which the live and the replay line-progress steps
 * share (issue #1742).
 *
 * It publishes nothing. All math on a trace lives in `@iracedeck/iracing-sdk`
 * `gap-utils.ts`; this module only sequences it against its slice.
 */
import {
  appendProgressSample,
  isPreGreen,
  readLapFraction,
  type ReadonlyProgressTrace,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";

import type { CarProgressState } from "../state.js";

/**
 * How close to the start/finish line (lap fraction, either side of it) a
 * car's `CarIdxLapDistPct` must be for {@link readCarProgress} to read a
 * whole-lap step as the two arrays disagreeing rather than as the car having
 * moved. The disagreement lasts a tick, so the fraction is within one tick's
 * travel of the line: 0.05 lap is the most a car can drive between two
 * recorded samples at all (`GAP_TRACE_MAX_STEP`), and far more than a tick.
 * A whole-lap step anywhere else on the lap is a real discontinuity.
 */
export const CAR_PROGRESS_LINE_GUARD_PCT = 0.05;

/**
 * The longest `SessionTime` gap (seconds) since the last read across which the
 * line correction still trusts the confirmed progress (CodeRabbit CLI,
 * #1572). The counter and the fraction disagree for a tick at the line, so
 * the correction is a tick-to-tick rule; after a longer gap (ticks the step
 * was never called on, telemetry that stalled) the car may have driven a whole
 * lap, and a reading near the line taken against the stale progress would
 * hide that lap as a 0.005 step. Past the bound the reading is taken as it
 * stands, so a real lap reads as the discontinuity it is. Half a second allows
 * a few dropped ticks.
 */
export const CAR_PROGRESS_LINE_MAX_SPAN_S = 0.5;

/**
 * Which way a tick may lie from the last read and still be corrected against
 * it (issue #1682). `"forward"` — `0 <= since <= CAR_PROGRESS_LINE_MAX_SPAN_S`
 * — is the live rule: live telemetry only moves forward, so a tick dated
 * before the last read is a break. `"both"` — `|since| <= …` — is the replay
 * rule: a replay rewinds as often as it plays (the 2026-11-10 capture steps
 * `SessionTime` back 0.2 s a tick), and `readCarProgress` is symmetric, so a
 * rewind across the line is corrected like a forward crossing.
 */
export type CarProgressSpan = "forward" | "both";

/**
 * Whether a reading at `sessionTime` may be corrected against progress last
 * read at `lastReadSessionTime`: the one span rule every reader applies (the
 * live progress step and the translator's pair-gap reading forwards, the
 * replay step both ways; {@link CarProgressSpan}). `null` is no read.
 */
export function withinCorrectionSpan(
  lastReadSessionTime: number | null,
  sessionTime: number,
  span: CarProgressSpan = "forward",
): boolean {
  if (lastReadSessionTime === null) return false;

  const since = sessionTime - lastReadSessionTime;

  if (span === "both") return Math.abs(since) <= CAR_PROGRESS_LINE_MAX_SPAN_S;

  return since >= 0 && since <= CAR_PROGRESS_LINE_MAX_SPAN_S;
}

/**
 * The furthest (laps) a corrected reading may be from the last progress: one
 * tick's travel, not the 0.05 lap that `GAP_TRACE_MAX_STEP` allows between
 * two recorded SAMPLES of a trace. The disagreement {@link readCarProgress}
 * reads through leaves the car where one tick of driving put it. At 60 Hz
 * even a 15 s lap is 0.0011 lap per tick, so 0.01 lap covers any car on any
 * track with several dropped ticks to spare, while a hop across the line
 * with the counter unchanged (5.98 to 5.02, a teleport that the trace's own
 * bound would pass as a 0.04 lap drive to 6.02) stays the discontinuity it
 * is.
 */
export const CAR_PROGRESS_LINE_MAX_TICK_STEP = 0.01;

/**
 * The furthest (laps) a reading may be from the last progress and still be
 * taken as continuing it. A lap counter and a lap fraction that disagree put
 * the sum a whole lap off, so half a lap separates "the car moved on" from
 * "a lap appeared or vanished": {@link readCarProgress} looks for the
 * disagreement only beyond it, and the step confirms a last progress only
 * within it.
 */
const CAR_PROGRESS_CONTINUOUS_LAPS = 0.5;

/**
 * A car's race progress this tick, from its `CarIdxLapCompleted` (finite;
 * non-negative, or the `-1` of a car in the world before its first crossing,
 * whose reading is kept as memory only, {@link readCarLineProgress}) and
 * `CarIdxLapDistPct` (finite, and a fraction by the reader's policy: above
 * `-LAP_FRACTION_LINE_TOLERANCE` through `readLapFraction`, live and replay
 * alike since #1742, so a hair below zero is the line and the sum stays
 * continuous across it) and the CONFIRMED progress last read for it
 * ({@link confirmedLastProgress}; `undefined` = none, and the reading is the
 * plain sum).
 *
 * Normally the plain sum. At the start/finish line the two arrays do not
 * always move on the same tick (issue #1572; a replay capture of 2026-11-10
 * showed it on 8 of 24 crossings, and `leader-finish.ts` records it in either
 * direction): the counter steps a tick before the fraction wraps (6.9999 →
 * 8.0 → 7.0001) or a tick after it (6.9999 → 6.0001 → 7.0002). The sum is
 * then a whole lap off for that tick, which reads as a discontinuity twice
 * over though the car drove on without a break.
 *
 * So when the sum is more than half a lap from the last progress, the lap
 * count is taken from the last progress instead: the fraction plus the whole
 * number of laps that puts it nearest the last progress. That candidate is
 * used only when its lap count is exactly one off the counter's (the arrays
 * disagree by one step of the counter, never more), it is within
 * {@link CAR_PROGRESS_LINE_MAX_TICK_STEP} of the last progress (the car could
 * have driven there in a tick) AND the fraction is within
 * {@link CAR_PROGRESS_LINE_GUARD_PCT} of the line (the only place the arrays
 * disagree). Anything else — a tow, a teleport to the pits, a hop across the
 * line, a counter rewound mid-lap or by several laps at the line — is returned
 * as the plain sum and stays the discontinuity it is.
 *
 * `previous` must be a confirmed progress, never merely the last one. A car's
 * first reading can itself be taken on a disagreeing tick (the player's is at
 * every race start where the counter leads: the gate opens on the tick
 * `LapCompleted` steps from -1 to 0), a whole lap off; correcting the next,
 * true reading against that would carry the wrong lap on until the car left
 * the guard band.
 */
export function readCarProgress(previous: number | undefined, lapCompleted: number, lapDistPct: number): number {
  const raw = lapCompleted + lapDistPct;

  if (previous === undefined || Math.abs(raw - previous) <= CAR_PROGRESS_CONTINUOUS_LAPS) return raw;

  if (!isNearLine(lapDistPct)) return raw;

  const laps = Math.round(previous - lapDistPct);

  // The arrays disagree by one lap, never more: a counter several laps off is rewound.
  if (Math.abs(laps - lapCompleted) !== 1) return raw;

  const candidate = lapDistPct + laps;

  return Math.abs(candidate - previous) <= CAR_PROGRESS_LINE_MAX_TICK_STEP ? candidate : raw;
}

/**
 * Whether a lap fraction is within {@link CAR_PROGRESS_LINE_GUARD_PCT} of the
 * start/finish line, on either side: the only stretch where a car's lap
 * counter and lap fraction can disagree. A fraction a hair below zero (a
 * replay reading through `readLapFraction`) is near the line too.
 */
function isNearLine(lapDistPct: number): boolean {
  return lapDistPct <= CAR_PROGRESS_LINE_GUARD_PCT || lapDistPct >= 1 - CAR_PROGRESS_LINE_GUARD_PCT;
}

/**
 * The progress last read for a car, when a reading may be corrected against
 * it: only once it is confirmed. A reading is confirmed when it continued the
 * reading before it (within half a lap) AND either that one was confirmed
 * already or this one was read clear of the line guard band. Agreement alone
 * is not enough near the line: a disagreement that lasts two ticks gives two
 * wrong readings that agree with each other, so a car first read inside the
 * band stays unconfirmed until it is read outside it, where the two arrays
 * cannot disagree. The cost is accepted: a car first read (after a blink,
 * say) within the band and crossing on a disagreeing tick is not corrected
 * there, and loses that crossing to a trace reset — a missing lap for the
 * sector timer, never a wrong one.
 *
 * `undefined` for a car with no reading on the last tick, for a first reading
 * after none, for one that did not continue the last, and for a run of
 * readings that began inside the band and has not left it.
 *
 * It reads the trace step's own memory (`carProgress`), which keeps no run:
 * there only a confirmed predecessor or a reading clear of the band confirms,
 * whatever the live policy's `confirmRun` says ({@link stepCarProgress}). Its
 * readers are that step and the translator's pair reading
 * (`getLiveGapBetween`). Both move to the live line-progress step's readings
 * (`stepLiveProgress`, issue #1742), which keep the run, and this reader goes
 * with the `carProgress` fields it reads once they do.
 */
export function confirmedLastProgress(slice: CarProgressState, carIdx: number): number | undefined {
  return slice.lastProgressConfirmed[carIdx] === true ? slice.lastProgress[carIdx] : undefined;
}

/**
 * How a reader applies the one line-progress reading (issues #1682, #1742):
 * the span it corrects across, how long a run confirms, and which lap
 * fractions are readings at all. The rules are this module's; a policy only
 * picks between them. {@link LIVE_CAR_PROGRESS_POLICY} is the live step's;
 * the replay step's is `REPLAY_CAR_PROGRESS_POLICY` (`line-progress.ts`).
 */
export type CarProgressPolicy = {
  /** Which way a tick may lie from the last read ({@link CarProgressSpan}). */
  readonly span: CarProgressSpan;
  /**
   * How many consecutive continuing readings confirm a reading inside the
   * line guard band ({@link confirmsCarProgress}); `0` = no run confirms, and
   * only a confirmed predecessor or a reading clear of the band does.
   *
   * A run counts readings each at a distinct `SessionTime` and each a
   * different progress from the one before, in the same direction. A run one
   * reading longer than the longest disagreement cannot be all wrong
   * readings. A repeated reading adds nothing, whatever the clock does: a
   * paused saved replay repeats its `SessionTime`, but arrays that stand still
   * while `SessionTime` runs on (an in-session replay paused at its live edge,
   * where the arrays are the replay's and the clock is live; a grid car
   * standing still) repeat the reading, and either way one frame, the
   * disagreeing one included, must not confirm itself. Nor does a reversal:
   * stepping back and forth between two frames (a frame-by-frame step one way,
   * then the other) restarts the run, so a run of n is always n distinct
   * frames in a row.
   */
  readonly confirmRun: number;
  /** A `CarIdxLapDistPct` as a reading, or `null` when it is none. */
  readonly readLapFraction: (value: unknown) => number | null;
};

/**
 * The live line-progress policy (issues #1572, #1742): forward span, since
 * live telemetry never rewinds; confirmed by a run of three continuing
 * readings as well as by a confirmed predecessor or a reading clear of the
 * band; and `readLapFraction`, which takes a fraction a hair below zero as the
 * line rather than as a car out of the world.
 *
 * Why a run live: a run of readings that begins inside the line guard band
 * (after a blink, a telemetry stall, a replay glance, a mid-race connect, or a
 * car released from a box beside the line) is otherwise corrected only once it
 * leaves the band, so its crossing reaches the canonical order uncorrected.
 *
 * Why 3: it is the replay's figure (`REPLAY_CAR_PROGRESS_POLICY`), set from
 * the 2026-11-10 replay capture, where every disagreement lasts one tick. The
 * live figure is the longest live disagreement plus one, and is unmeasured:
 * the capture that sets it is
 * `pnpm telemetry-watch --mode=all --vars=SessionState,SessionFlags,IsReplayPlaying,PlayerCarIdx,LapCompleted,CarIdxLapCompleted,CarIdxLapDistPct,CarIdxTrackSurface,CarIdxLastLapTime`
 * through an offline AI race and an online race with remote cars (#1742 spec,
 * *Sim facts*). Until an online segment is measured, this figure is validated
 * on AI cars only: remote cars reach the sim over the network, and their
 * arrays may disagree for longer.
 */
export const LIVE_CAR_PROGRESS_POLICY: CarProgressPolicy = {
  span: "forward",
  confirmRun: 3,
  readLapFraction,
};

/**
 * Whether a reading confirms its car's progress, so the next reading may be
 * corrected against it ({@link confirmedLastProgress}): it continues the last
 * reading (`continues`: inside the span and within half a lap) AND the last
 * was confirmed, or it was read clear of the line guard band, or — only under
 * a policy whose `confirmRun` is above 0 — `run` (the consecutive continuing
 * readings at distinct `SessionTime`s that each moved the same way, this one
 * included, signed by that direction) has reached `confirmRun` in size. The
 * one confirmation rule; a reader picks only how long a run must be.
 */
export function confirmsCarProgress(
  continues: boolean,
  previousConfirmed: boolean,
  lapDistPct: number,
  run: number,
  policy: CarProgressPolicy,
): boolean {
  return (
    continues &&
    (previousConfirmed || !isNearLine(lapDistPct) || (policy.confirmRun > 0 && Math.abs(run) >= policy.confirmRun))
  );
}

/** What the last read left for one car, as {@link readCarLineProgress} takes it. */
export type CarProgressMemory = {
  /** The progress last read, `undefined` = none. */
  readonly progress: number | undefined;
  /** Whether it was confirmed ({@link confirmsCarProgress}). */
  readonly confirmed: boolean;
  /**
   * The continuing run it ended, signed by its direction: +n for n readings
   * that each moved forward, -n for n that each moved back; 0 for a reading
   * that continued nothing, and for a reader that keeps no run.
   */
  readonly run: number;
};

/** What a tick says about every car's reading at once. */
export type CarProgressTickContext = {
  /** The tick lies within the policy's span of the last read ({@link withinCorrectionSpan}). */
  readonly inSpan: boolean;
  /** The tick's `SessionTime` differs from the last read's: a paused replay's repeat does not. */
  readonly distinctSessionTime: boolean;
};

/** One car's reading: its progress and the memory it leaves for the next tick. */
export type CarProgressReading = {
  /** `CarIdxLapCompleted + CarIdxLapDistPct`, corrected at the line ({@link readCarProgress}). */
  readonly progress: number;
  /** Whether it may be corrected against next tick ({@link confirmsCarProgress}). */
  readonly confirmed: boolean;
  /** The continuing run it ends ({@link CarProgressMemory.run}). */
  readonly run: number;
  /**
   * The car is in the world before its first crossing (`CarIdxLapCompleted`
   * −1): the reading is memory only, kept to correct the car's next reading,
   * and never handed out as the car's progress, so the order leaves the car
   * unranked as before (#307).
   */
  readonly beforeFirstCrossing: boolean;
};

/**
 * The `CarIdxLapCompleted` of a car before its first crossing of the line:
 * iRacing's −1 for a car that has not completed a lap of the session yet.
 * Paired with a fraction of −1 or a `NotInWorld` surface it is the
 * out-of-world sentinel instead.
 */
const LAP_COUNT_BEFORE_FIRST_CROSSING = -1;

/**
 * Whether a `CarIdxTrackSurface` entry puts the car in the world: a whole
 * number other than `TrkLoc.NotInWorld`. Anything else — the sentinel, a
 * missing array or entry, a non-number — is no evidence the car is in the
 * world, which keeps a pre-first-crossing reader on the rule it had before
 * #1742: no memory.
 */
function isSurfaceInWorld(trackSurface: unknown): boolean {
  return Number.isInteger(trackSurface) && trackSurface !== TrkLoc.NotInWorld;
}

/**
 * One car's line progress this tick (issues #1682, #1742): the ONE per-car
 * reading every progress step applies, the live step and the replay step
 * alike. A reading is valid when `CarIdxLapCompleted` is finite and
 * non-negative and the policy reads `CarIdxLapDistPct` as a fraction;
 * otherwise `null`, and the caller drops the car's memory. A valid one is
 * {@link readCarProgress} against the last progress when that is confirmed
 * and the tick is inside the span, then judged by {@link confirmsCarProgress}.
 * It continues the last reading when the tick is inside the span and it lies
 * within half a lap of it; the run grows by one only at a distinct
 * `SessionTime` AND a progress other than the last (a repeated reading is the
 * same frame again) AND in the direction the run was already going (a
 * reversal starts it again at that one move), and a reading that continues
 * nothing starts it again at 0.
 *
 * **Before the first crossing** (#1742, decision 1). A car whose counter is
 * still −1 while it is in the world — a fraction the policy reads AND a
 * `trackSurface` other than `NotInWorld` ({@link isSurfaceInWorld}) — is read
 * the same way, as progress −1 + fraction, corrected and confirmed by the same
 * rules, but flagged {@link CarProgressReading.beforeFirstCrossing}: the
 * caller keeps it as the car's memory and hands out no progress for it. So the
 * car's first crossing (−1 → 0), which at a standing start falls inside the
 * overtake hold, is corrected like any other. A counter of −1 with a fraction
 * of −1, or with a `NotInWorld` surface, is iRacing's out-of-world sentinel
 * and is `null`, as is −1 with no `trackSurface` given: a caller that passes
 * none (the trace step, `plainCarProgress`) keeps today's rule.
 */
export function readCarLineProgress(
  lapCompleted: unknown,
  lapDistPct: unknown,
  last: CarProgressMemory,
  tick: CarProgressTickContext,
  policy: CarProgressPolicy,
  /** The car's `CarIdxTrackSurface` entry; read only for a counter of −1. */
  trackSurface?: unknown,
): CarProgressReading | null {
  const fraction = policy.readLapFraction(lapDistPct);

  // Finite check first: `NaN < 0` is false, so a bare range guard lets a NaN
  // sample through — and a NaN in a trace is permanent, since every
  // comparison in `appendProgressSample` (backwards reset, dedupe, prune) is
  // false against it.
  if (typeof lapCompleted !== "number" || !Number.isFinite(lapCompleted) || fraction === null) return null;

  const beforeFirstCrossing = lapCompleted === LAP_COUNT_BEFORE_FIRST_CROSSING && isSurfaceInWorld(trackSurface);

  if (lapCompleted < 0 && !beforeFirstCrossing) return null;

  const progress = readCarProgress(tick.inSpan && last.confirmed ? last.progress : undefined, lapCompleted, fraction);
  // After a gap past the span the reading is a first reading again: it
  // continues nothing, and confirms only on a later one.
  const continues =
    tick.inSpan && last.progress !== undefined && Math.abs(progress - last.progress) <= CAR_PROGRESS_CONTINUOUS_LAPS;
  // The run, signed by its direction (`CarProgressMemory.run`): a repeated
  // reading leaves it as it is, a move the same way lengthens it, and a move
  // the other way starts it again at that one move, so stepping back and
  // forth between two frames never builds a run (CodeRabbit CLI, #1682).
  const direction = continues ? Math.sign(progress - last.progress!) : 0;
  let run: number;

  if (!continues) run = 0;
  else if (!tick.distinctSessionTime || direction === 0) run = last.run;
  else if (Math.sign(last.run) === -direction) run = direction;
  else run = last.run + direction;

  return {
    progress,
    confirmed: confirmsCarProgress(continues, last.confirmed, fraction, run, policy),
    run,
    beforeFirstCrossing,
  };
}

/** No memory: what a first reading is taken against. */
const NO_MEMORY: CarProgressMemory = { progress: undefined, confirmed: false, run: 0 };

/** A tick with no last read to correct against. */
const NO_LAST_READ: CarProgressTickContext = { inSpan: false, distinctSessionTime: true };

/**
 * A car's plain race progress this tick, `CarIdxLapCompleted +
 * CarIdxLapDistPct`, read through the one core ({@link readCarLineProgress})
 * with no last reading under {@link LIVE_CAR_PROGRESS_POLICY}: no line
 * correction, the policy's fraction test (a hair below zero is the line), and
 * `null` for a car with no reading — a missing array or entry, a non-finite
 * value, a counter below 0 (a car before its first crossing included, since no
 * surface is read) or a fraction the policy rejects, such as iRacing's −1.
 *
 * The fallback every live reader of race progress uses on a tick the live
 * line-progress step threw on, when there are no readings (#1742, decision 1):
 * the freeze and the order keep working on the plain scale rather than
 * skipping.
 */
export function plainCarProgress(telemetry: TelemetryData, carIdx: number): number | null {
  const lc = telemetry.CarIdxLapCompleted as unknown;
  const pct = telemetry.CarIdxLapDistPct as unknown;

  if (!Array.isArray(lc) || !Array.isArray(pct)) return null;

  return (
    readCarLineProgress(lc[carIdx], pct[carIdx], NO_MEMORY, NO_LAST_READ, LIVE_CAR_PROGRESS_POLICY)?.progress ?? null
  );
}

/**
 * The live line-progress step's per-car readings for one tick (#1742,
 * decision 1): each car's race progress, `CarIdxLapCompleted +
 * CarIdxLapDistPct` corrected at the start/finish line (`readCarProgress`),
 * or `null` for a car with no reading. Indexed by carIdx; an index past the
 * end reads no reading too.
 */
export type ProgressReadings = readonly (number | null)[];

/**
 * A car's race progress this tick: the ONE way every live reader of race
 * progress takes it (#1742, decision 2) — the freeze and the ranking
 * (`race-finish.ts`), the same-lap test (`standings.ts`), and the in-world screens of
 * opponent-pit and opponent-flags.
 *
 * With the tick's readings ({@link ProgressReadings}) it is the car's reading,
 * so every reader shares the line scale. Without them (`null` or omitted: a
 * tick the live step threw on, or a caller not yet handed them) it is the
 * plain sum through the same core with no memory ({@link plainCarProgress}), the
 * spec's fallback, which keeps today's scale.
 *
 * @returns The progress, or `null` when the car has no reading this tick — a
 * car out of the world (iRacing's `-1`), one before its first crossing, a
 * missing or non-finite entry — never a `0` stand-in, which could misread a
 * lapped car as on the same lap, and never a `NaN`, against which every lap
 * comparison is false
 */
export function carProgressThisTick(
  telemetry: TelemetryData,
  carIdx: number,
  readings?: ProgressReadings | null,
): number | null {
  if (readings === null || readings === undefined) return plainCarProgress(telemetry, carIdx);

  const reading = readings[carIdx];

  return typeof reading === "number" && Number.isFinite(reading) ? reading : null;
}

/**
 * One live tick's race progress for every car: what {@link stepCarProgress}
 * read and did.
 *
 * **Continuity across ticks.** A consumer that keeps a car's reading from one
 * tick to measure against the next (the sector timer's crossing
 * interpolation) may bridge from the tick it last consumed only when this
 * tick's {@link CarProgressTick.previousSessionTime} equals that tick's
 * `sessionTime`. Otherwise a tick in between broke the chain — the gate
 * refused it, the step threw on it, or the consumer skipped a tick the step
 * read — and EVERY car's continuity is broken, whatever `traceReset` says: a
 * reset proves a discontinuity, but no reset proves nothing about such a
 * tick.
 *
 * **What the rule does not see.** Only a tick the step was CALLED on and
 * refused or threw on breaks the chain. A tick on which the step was not
 * called at all (the canonical order threw, so the translator skipped every
 * step that consumes it, this one and its consumers alike) leaves
 * `lastReadSessionTime` standing, so the next tick names the tick before the
 * gap as its previous one and is bridged across it. That is the same as a
 * telemetry tick that never arrived: a wider tick pair, which the consumer
 * bounds for itself (the sector timer measures no crossing across a pair
 * more than `SECTOR_MAX_TICK_SPAN_S` apart).
 */
export type CarProgressTick = {
  /** The tick's `SessionTime`, finite. */
  sessionTime: number;
  /**
   * The `sessionTime` of the tick the step read directly before this one, or
   * null when it read none: the first tick, the tick after one the gate
   * refused, and the tick after one the step threw on. A tick the step was
   * not called on is not seen here, so the two may be further apart than one
   * tick (see the type's note).
   */
  previousSessionTime: number | null;
  /**
   * Per car: its progress ({@link readCarProgress}: `CarIdxLapCompleted +
   * CarIdxLapDistPct`, corrected at the line) when the lap count is finite
   * and non-negative and the live policy reads the lap fraction as one
   * (`readLapFraction`: a hair below zero is the line), else null. Sized to the shorter of the two arrays
   * (`min(CarIdxLapCompleted.length, CarIdxLapDistPct.length)`), so an index
   * past it reads `undefined`: no reading either.
   */
  progress: readonly (number | null)[];
  /** Per car: true when this tick's sample reset the car's trace. Sized as `progress` is. */
  traceReset: readonly boolean[];
  /**
   * The traces after this tick's samples, sparse-indexed by carIdx. Live: the
   * slice's own array, which the next tick's samples are appended to, so it
   * is valid only for the tick it came with — read it during that tick and
   * keep no reference to it or to a trace in it.
   */
  traces: readonly (ReadonlyProgressTrace | undefined)[];
};

/**
 * Read this tick's race progress and append each valid reading to its car's
 * trace.
 *
 * Returns `null` — nothing read, nothing appended — unless all of these hold:
 * a race session, both `CarIdx` progress arrays present, a finite
 * `SessionTime`, a player car index, a canonical order (`frozenPositions`),
 * past the green, and the player racing (not `LapCompleted < 0`). The traces
 * are kept on such a tick: a brief gate flicker must not wipe a lap of
 * history, and a session change recreates the whole state anyway. Every
 * car's last progress is dropped, though: the line correction never reads
 * across a tick that was not read.
 *
 * Otherwise every car up to the shorter of the two arrays gets an entry: its
 * progress, or `null` for a reading that is not finite, a negative lap count
 * or a fraction the live policy rejects (a car out of the world reads `-1`;
 * a car before its first crossing reads a lap count of `-1` and is not read
 * here, since this step passes no track surface), which leaves its trace untouched and drops
 * its last progress. A reading is corrected at the line only against a last
 * progress that is confirmed ({@link confirmedLastProgress}); a first reading
 * after none is taken as it stands, and if it was a lap off (taken on a
 * disagreeing tick) the next true reading replaces it at the cost of one
 * trace reset, rather than inheriting its lap. A run of readings that began
 * near the line confirms only once the car is read clear of it: this step
 * keeps no run, so the live policy's `confirmRun` never applies here (the
 * live line-progress step, `stepLiveProgress`, keeps one). The tick also says
 * which tick was read directly before it (`previousSessionTime`), null unless that one
 * read every car. `traceReset` is true only where `appendProgressSample`
 * answered `"reset"`: the reading was a discontinuity (a backwards step, or a
 * forward one past `GAP_TRACE_MAX_STEP`), so the car's motion since its last
 * sample was not continuous.
 */
export function stepCarProgress(
  slice: CarProgressState,
  telemetry: TelemetryData,
  isRaceSession: boolean,
  playerCarIdx: number,
  /** The canonical live order this tick (`race-positions.md`); `null` = none, which fails the gate. */
  frozenPositions: readonly number[] | null,
): CarProgressTick | null {
  // Cleared before anything can fail and written last, so it is null on the
  // next tick unless this one read every car: a refused gate and a throw in
  // the loop both read as "no previous tick".
  const previousSessionTime = slice.lastReadSessionTime;

  slice.lastReadSessionTime = null;

  const lc = telemetry.CarIdxLapCompleted as number[] | undefined;
  const pct = telemetry.CarIdxLapDistPct as number[] | undefined;
  // Finite, not merely numeric: `typeof NaN === "number"`, and a NaN session
  // time would be stamped into every trace and surface as a NaN gap.
  const rawSessionTime = telemetry.SessionTime;
  const sessionTime = typeof rawSessionTime === "number" && Number.isFinite(rawSessionTime) ? rawSessionTime : null;
  const playerRacing = !(typeof telemetry.LapCompleted === "number" && telemetry.LapCompleted < 0);

  if (
    !isRaceSession ||
    !Array.isArray(lc) ||
    !Array.isArray(pct) ||
    sessionTime === null ||
    playerCarIdx < 0 ||
    frozenPositions === null ||
    isPreGreen(telemetry) ||
    !playerRacing
  ) {
    slice.lastProgress.length = 0;
    slice.lastProgressConfirmed.length = 0;

    return null;
  }

  const carCount = Math.min(lc.length, pct.length);
  // The correction reads only across a short gap since the last read
  // (CAR_PROGRESS_LINE_MAX_SPAN_S); otherwise every reading stands as it is.
  const tick: CarProgressTickContext = {
    inSpan: withinCorrectionSpan(previousSessionTime, sessionTime, LIVE_CAR_PROGRESS_POLICY.span),
    distinctSessionTime: sessionTime !== previousSessionTime,
  };
  const progress = new Array<number | null>(carCount).fill(null);
  const traceReset = new Array<boolean>(carCount).fill(false);

  for (let i = 0; i < carCount; i++) {
    // An invalid reading never reaches a trace: a NaN there would be
    // permanent, the trace would grow unbounded and every crossing-time lookup
    // on it would return garbage. This step keeps no run (its slice has no
    // field for one, and it drops its memory on every tick its gate refuses),
    // so the run never reaches the live policy's `confirmRun`: only a
    // confirmed predecessor or a reading clear of the line confirms. The live
    // line-progress step (`stepLiveProgress`) keeps the run; once the
    // translator hands this step that step's readings (#1742) it reads
    // nothing itself.
    const reading = readCarLineProgress(
      lc[i],
      pct[i],
      { progress: slice.lastProgress[i], confirmed: slice.lastProgressConfirmed[i] === true, run: 0 },
      tick,
      LIVE_CAR_PROGRESS_POLICY,
    );

    if (reading === null) {
      slice.lastProgress[i] = undefined;
      slice.lastProgressConfirmed[i] = false;
      continue;
    }

    let trace = slice.traces[i];

    if (!trace) {
      trace = [];
      slice.traces[i] = trace;
    }

    progress[i] = reading.progress;
    traceReset[i] = appendProgressSample(trace, reading.progress, sessionTime) === "reset";
    slice.lastProgressConfirmed[i] = reading.confirmed;
    slice.lastProgress[i] = reading.progress;
  }

  // A car the arrays no longer reach has no reading either.
  if (slice.lastProgress.length > carCount) slice.lastProgress.length = carCount;

  if (slice.lastProgressConfirmed.length > carCount) slice.lastProgressConfirmed.length = carCount;

  slice.lastReadSessionTime = sessionTime;

  return { sessionTime, previousSessionTime, progress, traceReset, traces: slice.traces };
}
