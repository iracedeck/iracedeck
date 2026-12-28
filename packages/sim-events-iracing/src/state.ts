/**
 * Translator state struct — carries the "previous tick" data needed to
 * detect transitions. Held by the translator singleton and passed to each
 * diff module on every tick.
 *
 * Initial state uses sentinel values (negative / null / empty sets) so the
 * first tick after connect seeds without firing spurious transition events.
 */
import {
  type IncidentType,
  type PitBoxMark,
  type RadarState,
  type TireCorner,
  type TireWearReport,
  TrackWetness,
} from "@iracedeck/event-bus";
import { type GapTrendDirection, type ProgressTrace, TrkLoc } from "@iracedeck/iracing-sdk";
import type { CornerMarker } from "@iracedeck/track-data";

import type { CarPitPlace } from "./diff/car-pit-place.js";
import type { CrossingCause } from "./diff/crossing-cause.js";
import { createPitLapLatch, type PitLapFacts, type PitLapLatch } from "./diff/pit-lap.js";
import type { TrafficReferenceSourceName } from "./diff/traffic-arrival.js";

/**
 * How far the current full-course caution has got (issue #1127): thrown and
 * waving, static with the field caught behind the pace car, or running its last
 * lap. `"none"` when no full-course caution is out.
 */
export type CautionPhase = "none" | "waving" | "caught" | "one-to-go";

/**
 * The fastest lap of the race in the player's class and who holds it (issue
 * #1571): the time, the holder's carIdx, whether the holder is the player,
 * and the holder's car number as the session info spelt it when the record
 * fell (`null` when it had no row), kept so a later record can name the
 * beaten holder without a session-info read at that moment.
 */
export type FastestLapRecord = {
  lapTime: number;
  carIdx: number;
  isPlayer: boolean;
  carNumber: string | null;
};

/**
 * The player's new record, as the judge `diffLaps` calls leaves it for
 * `diffFastestLap` to publish later in the same tick (issue #1571): the lap
 * `lap.completed` reports, the record it set, and the record it beat. Whole,
 * so the publish reads nothing that a later stage of the tick could change.
 */
export type FastestLapClaim = {
  lap: number;
  record: FastestLapRecord;
  previous: FastestLapRecord | null;
};

/**
 * The fastest lap of the race in the player's class (issues #1571, #1588):
 * the record, the per-car baselines the remote scan reads it from, the
 * player's claim for this tick, and the scan's hold while the player's lap
 * awaits its judgement. Written by `diff/fastest-lap.ts` alone: by
 * `diffFastestLap`, and by the judge `createFastestLapJudge` builds over this
 * slice and `handleTick` hands to `diffLaps`, the one sanctioned cross-step
 * writer. Reset per session and at a disconnect with the rest of the state;
 * a replay glance keeps the part {@link resetFastestLapBaselines} returns.
 */
export type FastestLapState = {
  /**
   * The race's class record: the fastest lap run in the player's class so
   * far in this race, and who holds it. `null` until the first eligible lap.
   * Written by the scan over the remote cars' `CarIdxBestLapTime` and by the
   * player's judge. Survives a replay glance ({@link resetFastestLapBaselines}
   * carries it): re-deriving it from the sim would lose a holder that left
   * the world meanwhile, whose value then reads `-1`.
   */
  record: FastestLapRecord | null;
  /**
   * Whether this race's record has had its first seed — the one seed that
   * reads the player's own `CarIdxBestLapTime` too. Rides with the record
   * across a replay glance, so the re-seed on the way back reads only the
   * remote cars: the player's laps reach the record through `lap.completed`'s
   * judge alone after the first seed.
   */
  raceSeeded: boolean;
  /**
   * Per-car baseline of `CarIdxBestLapTime`, indexed by carIdx; `0` for a car
   * never seen with a positive value. Every positive value a tick carries
   * goes in, eligible or not, so a lap seen while the car's count was still
   * 0 (a rolling start's parade lap, should the sim carry it into lap 1) is
   * never read as new once the car becomes eligible. Wiped by the replay
   * glance and re-seeded silently on the first live tick back.
   */
  baselines: number[];
  /** Whether the baselines above have been seeded since the last wipe. */
  baselinesSeeded: boolean;
  /**
   * The player's claim for THIS tick: left by the judge `diffLaps` calls when
   * the player's `lap.completed` set a new record, and published or cleared
   * by `diffFastestLap` later in the same tick, before any gate of its own.
   * Never survives a tick, so a claim can never be published for a lap it no
   * longer belongs to.
   */
  claim: FastestLapClaim | null;
  /**
   * The hold on the remote scan while the player's just-completed lap awaits
   * its judgement: the player's `LapCompleted` the hold is for, and when (ms,
   * the tick's `now`) `diff/fastest-lap.ts` first saw that count ahead of the
   * one `diffLaps` last emitted for. `null` while no crossing is pending.
   * The scan holds until the lap is judged or `FASTEST_LAP_HOLD_MAX_MS` has
   * passed since, so a remote best that moves inside `lap.completed`'s wait is
   * compared against the record as the judge leaves it, never before. Wiped
   * by the replay glance: `diffLaps` re-seeds on the way back, so a crossing
   * pending at the flip is never emitted and there is nothing to wait for.
   */
  hold: { lap: number; since: number } | null;
};

/** A {@link FastestLapState} with no record and nothing seeded: the initial state, and the session-change reset. */
export function createFastestLapState(): FastestLapState {
  return {
    record: null,
    raceSeeded: false,
    baselines: [],
    baselinesSeeded: false,
    claim: null,
    hold: null,
  };
}

/**
 * The part of a {@link FastestLapState} a replay glance keeps (issue #1571,
 * as #1588 moves it here from the translator's wipe): the record, by
 * reference, and its first-seed mark survive; the per-car baselines and
 * their seeded mark come back fresh, so they re-seed, silently, on the first
 * live tick back. Re-deriving the record from the sim would lose a holder
 * that left the world meanwhile — its value then reads `-1` — and the
 * re-seeded, slower record would let a later lap that never beat the real
 * one be announced as the fastest of the race. The claim never outlives a
 * tick, so there is none to keep, and the hold is for a crossing `diffLaps`
 * never emits once it re-seeds, so there is nothing to wait for.
 */
export function resetFastestLapBaselines(slice: FastestLapState): FastestLapState {
  return { ...createFastestLapState(), record: slice.record, raceSeeded: slice.raceSeeded };
}

/**
 * One tire's carcass temperatures across the tread (issue #254), in °C and
 * unrounded. The zones are named from the car's centreline, as in the tire
 * wear report's `TireCornerWear`: on a left-side tire the sim's L is the
 * outside and R the inside, mirrored on the right side.
 */
export type TireCornerTemps = { inside: number; middle: number; outside: number };

/**
 * The tire temperatures from the last time the car came in from a run, as
 * `getLastStopTireTemps()` reports them (issue #254). iRacing refreshes these
 * values only as the car comes in — at a pit stop, at a tow or reset to the
 * pits, and when the driver leaves the car — and holds them through the whole
 * next stint, so this is a reading of the run that ended there — after a tire
 * change, of the set that came off — never a live temperature.
 */
export type LastStopTireTemps = { corners: Record<TireCorner, TireCornerTemps> };

/**
 * One full-course caution, as `getCautionEpisode()` reports it (issue #1286):
 * what a consumer that remembers something within one caution — the car the
 * engineer last named — scopes that memory to.
 */
export type CautionEpisode = {
  /**
   * Never repeats within the process — a later session's caution cannot match
   * an earlier one's, because the counter behind it outlives every state reset.
   */
  id: number;
  /**
   * The first readable follow car of this caution — the lineup `diffLineup`
   * does not report as a change. `null` until the lineup is readable.
   */
  firstFollowCarIdx: number | null;
};

/**
 * One rolling-start formation, as `getRollingStartFormation()` reports it
 * (issue #1167) — the formation's counterpart of {@link CautionEpisode}: what a
 * consumer that remembers something within one formation — the car the
 * engineer last named — scopes that memory to.
 */
export type RollingStartFormation = {
  /**
   * Never repeats within the process — a re-grid's formation, or a later
   * session's, cannot match an earlier one's, because the counter behind it
   * outlives every state reset.
   */
  id: number;
  /**
   * The first readable follow car of this formation — the lineup the
   * rolling-start diff does not report as a change. Read on the tick the
   * formation opens whenever the lineup is readable there, which the pace rows
   * of a formation are from the first `GetInCar` record; `null` until it is.
   */
  firstFollowCarIdx: number | null;
};

/** Live gap snapshot for one class-standings neighbor (issue #933). */
export type GapNeighborState = {
  /** The neighbor's car index. */
  carIdx: number;
  /** Crossing-time gap in seconds; null while the traces can't cover the lookup. */
  gapSeconds: number | null;
  /** Whole laps the pair is apart (0 = same racing lap); always 0 for track-order gaps (issue #1515). */
  lapDelta: number;
  /** Continuous display trend ("closing" | "opening" | "steady"), null without data. */
  trend: GapTrendDirection | null;
};

/**
 * One side's display-trend chain (issue #933 follow-up), DISPLAY ONLY: the
 * gap sampled every `GAP_CHECKPOINT_STEP` of the player's progress,
 * adjacent-sample deltas folded into an EMA of the gap rate in
 * seconds-per-lap. Maintained by `updateTrendChain` / `classifyTrendChain`
 * in `diff/gaps.ts`, shared by the race gaps and the track-order gaps (issue
 * #1515) so the key colour means the same rate in every session. The race
 * keeps its chain in flat `gapLastCheckpoint*` / `gapRateEma*` /
 * `gapRateSamples*` fields and adapts them per side; the track-order gaps
 * store the object itself.
 */
export type TrendChain = {
  /** The last checkpoint folded (`progress` on the caller's scale). */
  lastCheckpoint: { progress: number; gapSeconds: number } | null;
  /** Smoothed gap rate (s/lap; negative = closing). Null until seeded. */
  ema: number | null;
  /** Consecutive rate samples in the current chain. */
  samples: number;
};

/** One side of the track-order gaps (issue #1515): the car physically there, its trend, and its live snapshot. */
export type TrackGapSideState = {
  /** The car physically ahead / behind on track this tick; −1 = none. */
  carIdx: number;
  /** The side's display-trend chain, reset when `carIdx` changes. */
  trend: TrendChain;
  /** The live snapshot `getTrackGaps()` reads; null = no such car, or no track gaps this tick. */
  live: GapNeighborState | null;
};

/**
 * The track-order gaps outside a race (issue #1515, `diff/track-gaps.ts`):
 * the gaps to the cars physically ahead and behind on the road in practice,
 * warmup, testing and open qualifying. A store of its own, never shared with
 * the race's `carProgress.traces`: the two session gates are disjoint, so
 * only one of them ever grows in a session.
 *
 * Traces are keyed on a per-car odometer — the lap distance driven since the
 * car was last seen arriving on the road, folded across the start/finish
 * line — not on `CarIdxLapCompleted`, so a car's lap count (including the
 * `-1` before its first crossing) never matters. A car's odometer, its last
 * distance and its trace are cleared on any tick it is on pit road, and once
 * an absence from the world outlasts a short grace (a one-tick blink keeps
 * them), so no sample bridges a pit visit or a real absence.
 */
export type TrackGapsState = {
  /** Per-car odometer (laps), sparse-indexed by carIdx; undefined = not on the road last tick. */
  odometers: (number | undefined)[];
  /** Per-car `CarIdxLapDistPct` the odometer last advanced from. */
  lastDistPct: (number | undefined)[];
  /** Per-car progress→`SessionTime` traces keyed on the odometer, pruned to `GAP_TRACE_SPAN_LAPS`. */
  traces: (ProgressTrace | undefined)[];
  /**
   * Per-car `SessionTime` at which a remembered car went out of the world
   * (`NotInWorld` or an invalid lap distance); undefined while it is on the
   * road. Within `TRACK_GAP_ABSENCE_GRACE_S` the car keeps its odometer and
   * trace, so a one-tick blink costs nothing; past it the car is forgotten.
   */
  absentSince: (number | undefined)[];
  /** The player's odometer at the last display-trend checkpoint; null = none since the last break. */
  lastCheckpoint: number | null;
  ahead: TrackGapSideState;
  behind: TrackGapSideState;
};

/** An empty track-order gap store (issue #1515). */
export function createTrackGapsState(): TrackGapsState {
  return {
    odometers: [],
    lastDistPct: [],
    traces: [],
    absentSince: [],
    lastCheckpoint: null,
    ahead: { carIdx: -1, trend: { lastCheckpoint: null, ema: null, samples: 0 }, live: null },
    behind: { carIdx: -1, trend: { lastCheckpoint: null, ema: null, samples: 0 }, live: null },
  };
}

/** A car near the player on the road, as the cars-around-you step reads it (issue #1981). */
export type RoadCar = {
  carIdx: number;
  /** Which way round the lap the car is nearer to the player. */
  side: "ahead" | "behind";
  /** The road gap in seconds, however many laps apart the two are; null while the traces can't say. */
  gapSeconds: number | null;
  /** Whether the gap is shrinking, growing or holding; null until about a tenth of a lap has been measured. */
  trend: GapTrendDirection | null;
  /**
   * The car's approach, for a call made once in it. It changes when the car has
   * gone away again, possibly several times while it does, when either car has
   * been out of the world, or when the car has another driver. A pit stop ends
   * it only through the gap it costs; `diff/road-cars.ts` has the player's
   * exceptions. Never reused while the translator lives.
   */
  approachId: number;
  /** Whether the car is of the player's class; also true when either class is unknown. */
  isOwnClass: boolean;
  /**
   * The front car of the two is stopped or crawling, so `gapSeconds` is the
   * time the one behind needs to reach it at its pace now.
   */
  leaderCrawling: boolean;
};

/** A car of a faster class coming up behind (issue #1119). */
export type FasterCarBehind = RoadCar & {
  /** Always measured: a car without a gap is not listed. */
  gapSeconds: number;
  /** How much its class gains on the player's (s per s driven), from the two reference laps. */
  classClosingRate: number;
  /** The cars on the road between it and the player, of any class; none in the pit lane counts. */
  carsBetween: number;
};

/** The cars around the player on the road (issue #1981). */
export type RoadCars = {
  /** The nearest car ahead on the racing surface; null = none within half a lap. */
  ahead: RoadCar | null;
  /** The nearest car behind on the racing surface; null = none within half a lap. */
  behind: RoadCar | null;
  /** Every faster-class car up to `ROAD_FASTER_WINDOW_S` behind, or half a lap where that is less, nearest first. */
  fasterBehind: readonly FasterCarBehind[];
};

/** What the cars-around-you step remembers about one car (issue #1981). */
export type RoadCarMemory = {
  approachId: number;
  /** The smallest gap (s) that has held in this approach; null = none has yet. */
  closest: number | null;
  /** The run of readings nearer than `closest`: how many ticks, and the widest of them (s). */
  nearer: { ticks: number; widest: number };
  /** The car's `UserID` when last read; null = not read yet. */
  userId: number | null;
  /** Consecutive ticks the gap has read far enough to end the approach. */
  farTicks: number;
  /** `SessionTime` since which one of the pair has been off the road; null = both are on it. */
  absentSince: number | null;
  /** The car's progress when last on pit road, standing or crawling: its trace gives no gap from before it. */
  roadFrom: number | null;
  /** The side the trend was measured on; null = no trend. */
  side: "ahead" | "behind" | null;
  trend: TrendChain;
};

/** A car seen for the first time, or kept through a replay glance (issue #1981). */
export function createRoadCarMemory(
  approachId: number,
  closest: number | null = null,
  userId: number | null = null,
): RoadCarMemory {
  return {
    approachId,
    closest,
    nearer: { ticks: 0, widest: 0 },
    userId,
    farTicks: 0,
    absentSince: null,
    roadFrom: null,
    side: null,
    trend: { lastCheckpoint: null, ema: null, samples: 0 },
  };
}

/** The cars around the player on the road (issue #1981, `diff/road-cars.ts`). Holds no trace of its own. */
export type RoadCarsState = {
  /** Per car, sparse-indexed by carIdx. */
  cars: (RoadCarMemory | undefined)[];
  /** The player's progress and the `SessionTime` at the last trend checkpoint; null = none since the last break. */
  lastCheckpoint: { progress: number; time: number } | null;
  /** This tick's answer; null = the player is not on the road, or nothing could be measured. */
  live: RoadCars | null;
  /** Set by a replay glance until the player is next placed: on pit road then, they had left the car. */
  backFromReplay: boolean;
};

/** An empty cars-around-you slice (issue #1981). */
export function createRoadCarsState(): RoadCarsState {
  return { cars: [], lastCheckpoint: null, live: null, backFromReplay: false };
}

/**
 * The part of a {@link RoadCarsState} a replay glance keeps (issue #1981):
 * each car's approach, so looking at a replay does not make the car beside the
 * player new. A garage visit wipes the state too, and ends every approach when
 * the player is back on pit road (`backFromReplay`). The measurements go,
 * because the wipe empties the traces they were read from.
 */
export function resetRoadCarsForReplay(slice: RoadCarsState): RoadCarsState {
  return {
    ...createRoadCarsState(),
    backFromReplay: true,
    cars: slice.cars.map((car) => car && createRoadCarMemory(car.approachId, car.closest, car.userId)),
  };
}

/** What the faster-class call remembers about one car (issue #1119). */
export type FasterClassCarMemory = {
  /** The first call that covered it, on its own or in a group; null = none was made. */
  firstCallId: number | null;
  /** Whether its last call was made, or one just before it that covered it. */
  lastCalled: boolean;
  /** What the driver was last told: how many cars are in between. Null for a follower. */
  said: { carsBetween: number } | null;
  /** The smaller number of cars in between now, and the `SessionTime` since when; null = not fewer than said. */
  fewer: { count: number; since: number } | null;
  /** The first or last call that is due, and the `SessionTime` since when; null = neither. */
  due: { call: "first" | "last"; since: number } | null;
  /** `SessionTime` when it was last near enough to be called. */
  lastWithinAt: number;
  /** When it was last on its way: within reach, or closing from further back (`SessionTime`, s). */
  comingAt: number;
  /** Whether it was just behind the player when last placed, so that being just ahead next is a pass. */
  wasBehind: boolean;
  /** Whether its first call was left out because a car just ahead of it had been called: it belongs to that group. */
  held: boolean;
  /** Its last measured gap (s) behind the player and the `SessionTime` of it, which bridge a tick without one. */
  gap: { seconds: number; at: number } | null;
  /** Its gaps over the last half minute, about one a second, oldest first. */
  trace: { seconds: number; at: number }[];
};

/**
 * The faster-class cars met on this approach (issue #1119,
 * `diff/faster-class.ts`). Kept over a replay glance, so a car already called
 * is not called again after it. A garage visit looks the same until the player
 * is back on pit road, which forgets the cars (`backFromReplay`).
 */
export type FasterClassState = {
  /** Per car, sparse-indexed by carIdx; undefined = not met. */
  cars: (FasterClassCarMemory | undefined)[];
  /** `SessionTime` of the last tick judged, which tells a restarted session's clock; null = none yet. */
  lastTickAt: number | null;
  /** `SessionTime` of the last "right behind" call; null = none yet. */
  lastLastCallAt: number | null;
  /** `SessionTime` until which only a last call is made: the line before is still being said. */
  quietUntil: number;
  /** `SessionTime` when the field last ran at pace speed; null = not seen to. */
  slowRunningAt: number | null;
  /** Whether it did on the last tick judged: when it stopped unseen, the first tick back counts as slow too. */
  slowOnLastTick: boolean;
  /** Set by the wipe a replay glance and a garage visit make, until the first tick back. */
  backFromReplay: boolean;
};

/** No faster-class car met (issue #1119). */
export function createFasterClassState(): FasterClassState {
  return {
    cars: [],
    lastTickAt: null,
    lastLastCallAt: null,
    quietUntil: 0,
    slowRunningAt: null,
    slowOnLastTick: false,
    backFromReplay: false,
  };
}

/** One side of the closing-car step: the nearest car there and what has been offered about it (issue #1199). */
export type ClosingCarSide = {
  /** The nearest car's approach; null = none. */
  approachId: number | null;
  /** Its gap (s) on the last tick; null = unknown. */
  gapSeconds: number | null;
  /** Consecutive ticks it has been close, without a jump in the gap. */
  closeTicks: number;
  /** `SessionTime` when it was last published; null = not yet. */
  offeredAt: number | null;
};

/** The nearest car on each side, as `diff/closing-car.ts` follows it (issue #1199). */
export type ClosingCarState = { ahead: ClosingCarSide; behind: ClosingCarSide };

/** No car near yet (issue #1199). */
export function createClosingCarState(): ClosingCarState {
  const side = (): ClosingCarSide => ({ approachId: null, gapSeconds: null, closeTicks: 0, offeredAt: null });

  return { ahead: side(), behind: side() };
}

/**
 * Every car's crossing-time trace (issue #1572, `diff/car-progress.ts`): the
 * traces the gap model reads (issue #933), written by `stepCarProgress` alone,
 * once per live tick, in a race past the green while the player is racing.
 * The step reads no progress itself: it appends the live line-progress step's
 * readings (`stepLiveProgress`, issue #1742, whose memory is the
 * {@link TranslatorState.liveProgress} slice). `diffGaps` and the sector timer
 * take the step's returned tick; the translator's pair reading
 * (`getLiveGapBetween`, the opponent-flag range) reads the traces here. All
 * math on a trace lives in `@iracedeck/iracing-sdk` `gap-utils.ts`.
 *
 * Recreated with the state at a session change and a disconnect, and wiped
 * whole at the replay wipe: a replay-timeline reading must never sit in a
 * trace a live crossing time is interpolated on, so every car's trace starts
 * again on the first live tick back.
 */
export type CarProgressState = {
  /**
   * `SessionTime` of the last tick the step traced, or null: the step clears
   * it on entry and writes it only once it has appended every car's reading,
   * so it is null after a tick the gate refused, after a tick with no
   * readings (the live line-progress step threw), after a tick the step threw
   * on, and before the first. Handed on as the next tick's
   * `previousSessionTime`, which is how a consumer knows the tick it last
   * took is the one the step traced before this one. Nothing clears it on a
   * tick the step is not called on at all (the canonical order threw): that
   * tick is bridged like a telemetry tick that never arrived, a wider tick
   * pair the consumer bounds for itself.
   */
  lastTracedSessionTime: number | null;
  /**
   * Per-car crossing-time traces: a rolling ~1.15-lap history of
   * progress (`CarIdxLapCompleted + CarIdxLapDistPct`, corrected at the
   * line) against `SessionTime`, sparse-indexed by carIdx; undefined = no
   * valid reading yet.
   */
  traces: (ProgressTrace | undefined)[];
};

/** No car traced (issue #1572): the initial state. */
export function createCarProgressState(): CarProgressState {
  return { lastTracedSessionTime: null, traces: [] };
}

/**
 * The grid the field leaves from (issue #1758, `diff/start-grid.ts`): the
 * canonical order on the last tick whose order source was the qualifying grid
 * (`race-order.ts`'s `"grid"`), and which of its cars were starters on that
 * tick. Written by `stepStartGrid` alone, once per live tick in
 * `handleOrderSteps`, and only on a grid tick, so the last grid tick's record
 * is the one kept and every tick after the green keeps it. Read through the
 * view that step returns, never directly.
 *
 * Recreated with the state at a session change and a disconnect, and wiped
 * whole at the replay wipe (not in `preservedAcrossReplay`), so a grid seen
 * before a replay glance is not the one a later re-initialisation reads.
 */
export type StartGridState = {
  /**
   * The canonical order (1-based rank indexed by carIdx, `0` = not on the
   * grid) on the last grid tick, the frozen array the order step resolved;
   * `null` before any grid tick.
   */
  grid: readonly number[] | null;
  /**
   * Per car, by carIdx, on that same tick: whether it took the start — ranked
   * on the grid, in the world (`carInWorld`), on the circuit
   * (`isRacingSurface`) and not the pace car. Frozen, sized to `grid`; empty
   * before any grid tick.
   */
  starters: readonly boolean[];
};

/** No grid recorded (issue #1758): the initial state. */
export function createStartGridState(): StartGridState {
  return { grid: null, starters: [] };
}

/**
 * Where the start-settled diff is in the current start (issue #1924,
 * `diff/start-settled.ts`): waiting for a green edge, armed and measuring the
 * distance driven since it, or done with this start (published, or
 * abandoned).
 */
export type StartSettledPhase = "waiting" | "armed" | "done";

/**
 * The start-settled diff's memory (issue #1924, epic #623,
 * `diff/start-settled.ts`): the phase of the current start, whether the last
 * tick it saw was before the green, and, while armed, the green's session
 * time and the distance driven since it. Written by `diffStartSettled` alone.
 * It holds no grid and no starters: those are the start-grid step's
 * (`startGrid`), read through its view on the tick that needs them.
 *
 * Recreated with the state at a session change and a disconnect, and wiped
 * whole at the replay wipe (not in `preservedAcrossReplay`). Arming needs the
 * slice itself to have seen a pre-green tick ({@link lastTickPreGreen}), so a
 * replay glance on lap one leaves the start unmeasured rather than measured
 * against a broken accrual, whatever the start grid's own lifetime.
 */
export type StartSettledState = {
  /** See {@link StartSettledPhase}; `"waiting"` initially, and after a pre-green tick (an admin restart). */
  phase: StartSettledPhase;
  /**
   * Whether the last tick the diff ran on, in a race, was before the green
   * (`isPreGreen`). The green edge is a tick that is not, after one that was;
   * `false` initially, so a slice that never saw the grid never arms.
   */
  lastTickPreGreen: boolean;
  /** `SessionTime` on the green tick (seconds); `null` while not armed, or when the green tick had none. */
  greenSessionTime: number | null;
  /** Forward `LapDistPct` travel since the green (laps), the S/F wrap folded; `0` while not armed. */
  accrued: number;
  /** The player's `LapDistPct` on the last tick it was read while armed; `null` while not armed or before a usable reading. */
  lastLapDistPct: number | null;
};

/** Waiting for a start, nothing measured (issue #1924): the initial state. */
export function createStartSettledState(): StartSettledState {
  return { phase: "waiting", lastTickPreGreen: false, greenSessionTime: null, accrued: 0, lastLapDistPct: null };
}

/**
 * One limit of the race as `diff/race-distance.ts` follows it (issue #1974):
 * the lap counter in laps, or the clock in seconds.
 */
export type RaceDistanceSide = {
  /** The reading the side has been followed from; `null` before the first. Halfway is due only from above the midpoint. */
  from: number | null;
  /** The lowest reading since; `null` before the first. A mark at or above it has passed. */
  low: number | null;
  /** The session's total while followed, `null` until one was read. A higher lap total is laps added to the race. */
  total: number | null;
  /** Consecutive ticks that showed more race than the side was followed with; negative while they show less. */
  changedTicks: number;
};

/** One followed pace car: which, where it was first seen, and whether it has driven off from there. */
export type FollowedPaceCar = {
  carIdx: number | null;
  parkedPct: number;
  moved: boolean;
};

/** The start behind several pace cars. */
export type StartPaceCarState = {
  /** A rolling start with several pace cars is under way, up to the player's own green. */
  active: boolean;
  /** The player's own pace car. */
  own: FollowedPaceCar;
  /** The first class's pace car, whose place marks where the green is held. */
  first: FollowedPaceCar;
  /** How far (laps) the player's pace car still has to the mark; `null` until `GreenHeld` rises. */
  toMark: number | null;
  /** The player's pace car's lap distance on the last tick it was read, for {@link StartPaceCarState.toMark}. */
  lastPct: number;
  /** The green is held for the player's class. */
  held: boolean;
  /** The player's own green has been shown. */
  greenSeen: boolean;
  /** Whether the last live tick was in `ParadeLaps`; `null` before the first, and after a replay. */
  wasParade: boolean | null;
  /** The player's pace car driving off is still to be reported. */
  driveOffDue: boolean;
};

const unfollowed = (): FollowedPaceCar => ({ carIdx: null, parkedPct: 0, moved: false });

export function createStartPaceCarState(): StartPaceCarState {
  return {
    active: false,
    own: unfollowed(),
    first: unfollowed(),
    toMark: null,
    lastPct: 0,
    held: false,
    greenSeen: false,
    wasParade: null,
    driveOffDue: false,
  };
}

/**
 * Across a replay glance the start is still the same start, so it is kept. A
 * drive-off still to be reported is not: the pace car may have left meanwhile,
 * and a late "pace car's moving" is worse than none.
 */
export function resetStartPaceCarForReplay(slice: StartPaceCarState): StartPaceCarState {
  return { ...slice, wasParade: null, driveOffDue: false };
}

/**
 * What the race distance diff remembers (issue #1974, epic #939,
 * `diff/race-distance.ts`): how far each limit has come down, and whether
 * halfway has been published. Written by `diffRaceDistance` alone, which
 * clears it outside a race and before the green. Recreated with the state at a
 * session change and a disconnect; a replay glance keeps what
 * {@link resetRaceDistanceForReplay} returns.
 */
export type RaceDistanceState = {
  /** The lap counter's side, in laps. */
  laps: RaceDistanceSide;
  /** The clock's side, in seconds. */
  time: RaceDistanceSide;
  /** The unit `race.halfway.crossed` was published in for this race; `null` while it has not been, or the race was extended. */
  halfway: "laps" | "minutes" | null;
  /** Whether the next reading is the first after a replay view, which is taken without an event. */
  resuming: boolean;
};

/** Neither limit read yet (issue #1974): the initial state. */
export function createRaceDistanceState(): RaceDistanceState {
  const unread = (): RaceDistanceSide => ({ from: null, low: null, total: null, changedTicks: 0 });

  return { laps: unread(), time: unread(), halfway: null, resuming: false };
}

/**
 * What a replay glance keeps of {@link RaceDistanceState}: all of it, since it
 * describes the live race, so neither a mark nor halfway is published twice.
 * `resuming` makes the first reading back a silent one: a mark that passed
 * during the glance is not called late.
 */
export function resetRaceDistanceForReplay(slice: RaceDistanceState): RaceDistanceState {
  return { ...slice, resuming: true };
}

/**
 * Where the player's car was on a live tick of an open pit-stop window
 * (issue #1756, decision 4): on the circuit, in the pit lane or in its stall.
 */
export type PitStopPlace = "circuit" | "pitLane" | "stall";

/**
 * How the car got from the circuit to the pits (`updateStallVisit`,
 * `diff/stall-visit.ts`):
 *
 * - `"driven"`: down the pit lane.
 * - `"placed"`: a tow or a reset, in its box on the next tick, or anywhere in
 *   the pits after ticks out of the car or out of the world.
 * - `"neverLeft"`: one circuit reading straight out of the box, and the box
 *   again on the next tick. It is the visit from before that reading.
 */
export type StallArrival = "driven" | "placed" | "neverLeft";

/**
 * How the car reached its stall (issues #1108, #254, #1756). Written by
 * `updateStallVisit` only (`diff/stall-visit.ts`), which hands the tire wear
 * report, the pit-stop summary and the pit-stop position diff the tick's
 * answer; no other diff reads it. The replay wipe recreates it whole: what happened while the driver
 * watched a replay was not seen.
 */
export type StallVisitState = {
  /**
   * The car was last seen driving on the circuit: set on a tick with
   * `IsOnTrack`, off pit road, out of the stall and in the world; cleared when
   * `IsOnTrack` is false or the car is `NotInWorld`, and when the car arrives
   * on pit road already in its box. Pit-road ticks leave it alone, so it
   * survives the drive down the lane, which is what tells a stop the driver
   * drove into from a garage start or a tow.
   */
  droveOnCircuit: boolean;
  /** Whether the current stall visit is a drive-in, latched at `pitStall.entered`. */
  driveIn: boolean;
  /**
   * Where the car was on its last live tick with the player in it and the car
   * in the world, `null` before the first. `"circuitFromStall"` is the first
   * circuit reading straight after the box; `"awayFromCircuit"` is the circuit
   * with live ticks out of the car or out of the world since.
   */
  place: PitStopPlace | "circuitFromStall" | "awayFromCircuit" | null;
  /** How the car last got from the circuit to the pits; `null` before the first time (`StallVisit.arrival`). */
  arrival: StallArrival | null;
};

/** No visit and no place seen: the initial state. */
export function createStallVisitState(): StallVisitState {
  return { droveOnCircuit: false, driveIn: false, place: null, arrival: null };
}

/** What one trip through the pit lane has shown so far (issue #1883). */
export type PitStopTrip = {
  /** The car was in its box on the last tick, having driven there. */
  inBox: boolean;
  /** The car stood still in its box at some point of the trip: the trip holds a stop. */
  stoodStill: boolean;
  /** `PitSvFlags` on the last tick in the box, `null` before the first and once the car has left it. */
  lastRequests: number | null;
  /** A tire request was cleared while the car was in its box. */
  tiresChanged: boolean;
  /** `PitSvFlags` was missing on some tick in the box. */
  requestsMissed: boolean;
  /** The lowest fuel level (litres) read in the box on this trip, `null` before the first reading. */
  lowestFuel: number | null;
  /** The fuel level rose in the box. */
  refuelled: boolean;
  /** `FuelLevel` was missing on some tick in the box. */
  fuelMissed: boolean;
};

/**
 * What the pit stop under way has done (issue #1883): `diffPitStopSummary`'s
 * own, `diff/pit-stop-summary.ts`. The replay wipe recreates it whole: a stop
 * the driver opened a replay in was not seen to its end, so it is not published.
 */
export type PitStopSummaryState = {
  /** The trip through the pit lane under way, `null` outside one, and for the rest of one the driver got out in. */
  trip: PitStopTrip | null;
};

/** No trip seen: the initial state. */
export function createPitStopSummaryState(): PitStopSummaryState {
  return { trip: null };
}

/**
 * What the open incident chain has announced (issue #1883), part of
 * {@link IncidentsState}. It lives as long as the chain (`IncidentsState.chainTotal`)
 * and is forgotten wherever that ends; the replay wipe recreates it whole with it.
 */
export type AnnouncedIncidentState = {
  /** The points of the chain's last `incident.occurred`, `null` before the first. */
  points: number | null;
  /** `IncidentsState.chainTotal` when that was announced: how far the count has moved since says whether the next is the same incident. */
  chainTotal: number;
  /** What a heavy car contact is worth here, as the chain's last increment was read with, for a burst a wipe cuts short. */
  collisionCarValue: number;
};

/** Nothing announced: the initial state, and the state once a chain ends. */
export function createAnnouncedIncidentState(): AnnouncedIncidentState {
  return { points: null, chainTotal: 0, collisionCarValue: 0 };
}

/**
 * What `diffIncidents` (`diff/incidents.ts`) remembers: the player's incident
 * count, the off-track excursion under way, the report bytes waiting for an
 * increment, and the open chain and burst. The replay wipe recreates it whole.
 */
export type IncidentsState = {
  lastCount: number; // -1 = not seeded
  offTrackStartedAt: number; // 0 = on track
  offTrackWarnedThisExcursion: boolean;
  materialHistory: MaterialSample[];
  offTrackPending: boolean; // true between offTrack.started and offTrack.ended
  // History of the transient `PlayerIncidents` byte (issue #530; a list
  // since #1122). iRacing sets the IncidentFlags byte for ~one 16 ms tick
  // then clears it, usually ~200 ms BEFORE PlayerCarMyIncidentCount visibly
  // increments. The diff keeps every classified byte for
  // `PENDING_INCIDENT_STALENESS_MS` and an increment takes the worst one
  // consistent with the count (ties → latest) — a single slot let a later 0x contact byte
  // overwrite the off-track byte its increment belonged to (#1122).
  typeHistory: Array<{ type: IncidentType; at: number }>;
  // The incident CHAIN (#1122): count deltas summed while each increment
  // lands within `INCIDENT_SEQUENCE_GAP_MS` of the previous one. It spans
  // burst boundaries and bounds the type — a type is accepted only when
  // 0 < its value <= this total. `chainLatestAt` is 0 when no chain
  // is open.
  chainTotal: number;
  chainLatestAt: number;
  /** What the open chain has announced. */
  announced: AnnouncedIncidentState;
  // Burst-coalesce buffer (issue #530; value model #938). A single physical
  // incident in iRacing (one crash) often arrives as a stream of count
  // increments — each step the MARGINAL upgrade toward the sequence's worst
  // outcome. Without coalescing, each step fires a separate callout and the
  // engineer talks over himself. We hold the most recent classification +
  // accumulated raw delta in a buffer and only emit once
  // `INCIDENT_BURST_QUIET_MS` has passed without a new increment, or once
  // `INCIDENT_BURST_MAX_MS` has passed since the first increment (hard cap
  // so a sustained roll can't delay the announcement indefinitely). The
  // burst may be UNTYPED (the report byte can trail its count increment;
  // the late-type window retypes it) — an untyped burst flushes silently.
  // The emitted `points` value is the type's discipline-resolved Sporting
  // Code value, never the accumulated delta (#938). `burstFirstAt`
  // is 0 when no burst is pending.
  burstType: IncidentType | null;
  burstDelta: number;
  burstFirstAt: number; // 0 = no pending burst; >0 = ms timestamp of first increment
  burstLatestAt: number; // ms timestamp of most recent increment in this burst
};

/** Nothing seen: the initial state. */
export function createIncidentsState(): IncidentsState {
  return {
    lastCount: -1,
    offTrackStartedAt: 0,
    offTrackWarnedThisExcursion: false,
    materialHistory: [],
    offTrackPending: false,
    typeHistory: [],
    chainTotal: 0,
    chainLatestAt: 0,
    announced: createAnnouncedIncidentState(),
    burstType: null,
    burstDelta: 0,
    burstFirstAt: 0,
    burstLatestAt: 0,
  };
}

/**
 * A car of the field as a pit-stop window saw it at its entry (issue #1756,
 * decision 5a): which side of the player the canonical order ranked it on, and
 * the session-info identity in its slot. Two readings name the same car only
 * when the carIdx and all three identity fields match.
 */
export type PitStopEntryCar = {
  carIdx: number;
  /** Whether the canonical order ranked it ahead of the player on the entry tick. */
  ahead: boolean;
  /** `DriverInfo.Drivers[].TeamID` when non-zero, else `0`: a team car keeps its identity across a driver swap. */
  teamId: number;
  /** `UserID` when the slot has no team, else `null`: the team stands for the car then. */
  userId: number | null;
  /** `CarNumberRaw`. */
  carNumberRaw: number;
};

/**
 * The pit-stop position diff's memory (issue #1756, `diff/pit-stop-position.ts`):
 * the player's position on the last tick on the circuit, and the stop window
 * that is open from the pit-lane entry until the reading ten seconds after
 * the rejoin. Written by `diffPitStopPosition` alone, apart from the replay
 * wipe's marks (`keepPitStopPositionAcrossReplay`). Positions are the
 * canonical order's (`race-positions.md`), `0` when it did not rank the
 * player.
 *
 * Recreated with the state at a session change and a disconnect. Kept across
 * the replay wipe by {@link resetPitStopPositionForReplay}: a stop keeps its
 * window while the driver is away from the car, in the garage or watching a
 * replay, however long the stop takes (decision 4), and its places are
 * counted car by car, so a wipe that recreates the canonical order's memory
 * of its frozen cars leaves out only those cars (decision 5a).
 */
export type PitStopPositionState = {
  /** Whether a stop window is open: from the opening tick to the closing tick, both included, the diff holds the overtake diff. */
  open: boolean;
  /**
   * Whether the last tick the diff ran on, in a race past the green, had the
   * player in the car on the racing surface (`isRacingSurface`, `OnPitRoad`
   * false). A window opens on a pit-lane tick after one; `false` initially
   * and after a replay stretch.
   */
  lastTickRacing: boolean;
  /** Overall position on the last racing-surface tick; `0` when unranked or none seen. */
  lastRacingPosition: number;
  /** Class position (`playerClassPosition`) on the last racing-surface tick; `0` when unplaced or none seen. */
  lastRacingClassPosition: number;
  /**
   * The canonical order on the last racing-surface tick, the frozen array the
   * translator handed in (it builds a new one every tick and never writes
   * one), so keeping it costs a reference, not a copy. The window resolves
   * its entry cars from it when it opens; `null` when none was seen and after
   * a replay stretch.
   */
  lastRacingOrder: readonly number[] | null;
  /** The open window's entry position, overall: {@link lastRacingPosition} copied when it opened; `0` while closed. */
  entryPosition: number;
  /** The open window's entry class position; `0` while closed or unplaced. */
  entryClassPosition: number;
  /**
   * The open window's entry cars (decision 5a): every car the canonical order
   * ranked on the entry tick but the player's, that the roster could name,
   * with the side of the player it was on. Empty while closed.
   */
  entryCars: readonly PitStopEntryCar[];
  /**
   * Cars the open window leaves out of its count (decision 5a), by carIdx: a
   * car the order held at its last known score (`positionFrozen`) at a replay
   * wipe in the window, and, on the first live tick after a replay stretch, a
   * car the order holds then, a car out of the world and a car in its stall
   * that {@link entryPlacesBeforeReplay} does not put in the pit lane or the
   * stall before the stretch. Empty while closed.
   */
  excludedCars: readonly number[];
  /**
   * Where each entry car was last seen in the world before the replay stretch
   * now pending, aligned with {@link entryCars} (index for index): the
   * pit-place tracker's baseline (`CarPitPlaceState.places`), recorded by the
   * stretch's first wipe (`keepPitStopPositionAcrossReplay`), `null` for a car
   * the tracker had not seen. It tells a car towed to its stall during the
   * stretch (last seen on the circuit) from one that drove in (last seen in
   * the pit lane or the stall). The wipe at the stretch's far edge finds it
   * pending and keeps it, since the tracker it would read was recreated at
   * the first edge and has not stepped since. Applied and cleared by the next
   * tick the diff runs on; `null` while none is pending and while closed.
   */
  entryPlacesBeforeReplay: readonly (CarPitPlace | null)[] | null;
  /**
   * Whether the open window saw the car on pit road (`OnPitRoad`) or in its
   * stall, in the car and in the world: a stop or a drive-through, which count
   * alike (decision 2). `false` while closed.
   */
  reachedPitRoad: boolean;
  /** Tick clock (`now`, ms) of the open window's rejoin edge, the blend line; `null` before it and after a second pit entry. */
  rejoinedAt: number | null;
  /**
   * Where the car was on the open window's last live tick with the player in
   * the car and the car in the world; `"circuit"` when it opens, since the
   * tick before was on the racing surface. A stretch away from the car is
   * judged by it (decision 4). Meaningless while closed.
   */
  lastPlace: PitStopPlace;
  /**
   * The open window is in a stretch away from the car: live ticks out of the
   * car or out of the world, or a replay stretch (set by the wipe). Cleared
   * on the first live tick back in the car and in the world. `false` while
   * closed.
   */
  away: boolean;
  /**
   * Set by the replay wipe ({@link resetPitStopPositionForReplay}) and cleared
   * by the next tick the diff runs on: on that tick, the first live one after
   * a replay stretch, an open window leaves out the cars it can no longer
   * place (decision 5a), and judges a stretch begun on the circuit by where
   * the car is then (decision 4).
   */
  firstTickAfterReplay: boolean;
};

/** No window open and no position recorded (issue #1756): the initial state. */
export function createPitStopPositionState(): PitStopPositionState {
  return {
    open: false,
    lastTickRacing: false,
    lastRacingPosition: 0,
    lastRacingClassPosition: 0,
    lastRacingOrder: null,
    entryPosition: 0,
    entryClassPosition: 0,
    entryCars: [],
    excludedCars: [],
    entryPlacesBeforeReplay: null,
    reachedPitRoad: false,
    rejoinedAt: null,
    lastPlace: "circuit",
    away: false,
    firstTickAfterReplay: false,
  };
}

/**
 * What the pit-stop position slice keeps across the replay wipe (issue
 * #1756): every field, the open window with its entry cars, `reachedPitRoad`
 * latch, rejoin edge and last place included (decision 5, the #771 precedent
 * for a pending one-shot), with these changes:
 *
 * - {@link PitStopPositionState.firstTickAfterReplay} is set, so the first
 *   live tick back leaves out the cars the window can no longer place;
 * - an open window is marked {@link PitStopPositionState.away}, so that tick
 *   judges the stretch by the window's last place (decision 4);
 * - {@link PitStopPositionState.lastTickRacing} and
 *   {@link PitStopPositionState.lastRacingOrder} are cleared, since the live
 *   tick before the replay is not the tick before the next live one: a car
 *   placed in its box by the garage's "Drive" must never read as one that
 *   drove into the pit lane from the circuit.
 *
 * The translator calls it through `keepPitStopPositionAcrossReplay`
 * (`diff/pit-stop-position.ts`), which first marks the cars the order holds
 * and records where each entry car was last seen
 * ({@link PitStopPositionState.entryPlacesBeforeReplay}).
 */
export function resetPitStopPositionForReplay(slice: PitStopPositionState): PitStopPositionState {
  return {
    ...slice,
    lastTickRacing: false,
    lastRacingOrder: null,
    away: slice.open,
    firstTickAfterReplay: true,
  };
}

/** A car's lap fraction, and the clocks of the tick it was read on (issue #1728). */
export type PitApproachPosition = { readonly pct: number; readonly sessionTime: number; readonly sessionTick: number };

/**
 * One car's open approach episode (issue #1728, `diff/pit-approach-episode.ts`):
 * it drove into the pit approach zone and its pit entry is not confirmed yet.
 * Immutable: each tick that moves it makes a new one.
 */
export type PitApproachEpisode = {
  /** The lap fraction the confirm distance counts from: the first one read in the zone; `null` until one is. */
  readonly startPct: number | null;
  /**
   * The car's last position and the clocks of the tick it was first read on:
   * what the next move is judged from. `null` until it has one.
   */
  readonly last: PitApproachPosition | null;
  /** The clocks of the last tick the car was in the world: what an absence is timed from. */
  readonly present: { readonly sessionTime: number; readonly sessionTick: number };
  /** The same, of the last such tick its move could be judged on: how long a frozen position has had to move. */
  readonly seen: { readonly sessionTime: number; readonly sessionTick: number };
  /** Whether the car has been out of the world since {@link present}. */
  readonly away: boolean;
};

/**
 * The player's pit approach (issues #476, #1728, `diff/pit-approach.ts`): the
 * open episode, and what decides whether an arrival opens one and whether its
 * confirmation is announced. Written by `diffPitApproach` alone. The episode is
 * read between ticks too, by the translator's `getPlayerInPitLane`.
 *
 * Recreated with the state at a session change and a disconnect, and wiped
 * whole at the replay wipe (not in `preservedAcrossReplay`), so it re-seeds
 * silently on the first live tick back.
 */
export type PitApproachState = {
  /** Whether the first tick has seeded the baselines. */
  initialized: boolean;
  /** `OnPitRoad` on the previous tick. */
  lastOnPitRoad: boolean;
  /**
   * `PlayerTrackSurface` on the previous tick (issue #1201): tells a drive-in
   * from a car that came out of the garage (`NotInWorld`) straight into the
   * approach zone or onto pit road.
   */
  lastTrackSurface: TrkLoc;
  /** The car is in the approach zone coming from pit road, or was placed there: no arrival until it has left. */
  exitingSuppressed: boolean;
  /** An entry was confirmed and the car has not been back on track since: no new arrival until it has. */
  alertFired: boolean;
  /**
   * Re-entry cooldown deadline (ms timestamp) for `pitLane.approaching` (issue
   * #650), re-armed by each publish: a drive-out / drive-back-in within it does
   * not re-announce. Gates the dirt-oval path too. `0` before the first publish.
   */
  cooldownUntil: number;
  /** The open approach episode; `null` when none is. */
  episode: PitApproachEpisode | null;
  /** The entry was already called at the zone's edge, and the car has not been back on track since. */
  calledAtZone: boolean;
  /** When the car last came off pit road (epoch ms); `null` when not seen to. */
  leftPitRoadAt: number | null;
};

/** Nothing seen (issue #1728): the initial state, and the replay wipe's. */
export function createPitApproachState(): PitApproachState {
  return {
    initialized: false,
    lastOnPitRoad: false,
    lastTrackSurface: TrkLoc.NotInWorld,
    exitingSuppressed: false,
    alertFired: false,
    cooldownUntil: 0,
    episode: null,
    calledAtZone: false,
    leftPitRoadAt: null,
  };
}

/**
 * The pit-place tracker's baseline (issue #1926, `diff/car-pit-place.ts`):
 * every car's last in-world place relative to the pit lane, read from
 * `CarIdxTrackSurface`, with a pit entry counted once it is confirmed (issue
 * #1728). Written by `stepCarPitPlaces` alone, once per live
 * tick in `handleOrderSteps`, gated or not; read through the
 * `CarPitPlaceTick` view that step returns, never directly.
 *
 * Recreated with the state at a session change and a disconnect, and wiped
 * whole at the replay wipe (not in `preservedAcrossReplay`), so it re-seeds
 * on the first live tick back: replay-timeline surfaces are meaningless.
 */
export type CarPitPlaceState = {
  /**
   * Per car, by carIdx: its last in-world place, as of the last tick the step
   * completed. A `NotInWorld` tick leaves it; an unreadable surface clears it
   * to `null`; `null` too for a car not seen in the world since the seed.
   * Sized to the last tick's `CarIdxTrackSurface`.
   */
  places: (CarPitPlace | null)[];
  /**
   * Per car, by carIdx: its open approach episode (issue #1728), from its
   * arrival in the approach zone until its entry is confirmed or it is back on
   * the circuit; `null` when none is open. While one is open the car's place
   * in {@link places} stays "circuit".
   */
  episodes: (PitApproachEpisode | null)[];
  /**
   * Per car, by carIdx: where it was last read since its approach ended off the
   * track (issue #1728); `null` when it did not. Back on the track next, it
   * clipped the zone; back in the zone, it was on its way in.
   */
  strayed: (PitApproachPosition | null)[];
  /** Per car, by carIdx: the clocks of the tick it came back onto the circuit from the pits; `null` when not seen to. */
  rejoined: ({ readonly sessionTime: number; readonly sessionTick: number } | null)[];
  /**
   * Per car, by carIdx: the clocks of the tick it came back onto the track from
   * an approach never confirmed, until it is named as a clip, drives into the
   * pits after all or leaves the world (issue #1728); `null` otherwise.
   */
  leftZone: ({ readonly sessionTime: number; readonly sessionTick: number } | null)[];
  /** Whether the step has seeded {@link places}; its first tick seeds and reads no edge. */
  seeded: boolean;
};

/** Nothing seen (issue #1926): the initial state, and the replay wipe's. */
export function createCarPitPlaceState(): CarPitPlaceState {
  return { places: [], episodes: [], strayed: [], rejoined: [], leftZone: [], seeded: false };
}

/**
 * The opponent pit-entry diff's memory (issues #622, #1926,
 * `diff/opponent-pit.ts`): the per-car cooldowns, the aggregation window, the
 * episode's aggregate flag and the pending-edge list. Written by
 * `diffOpponentPit` alone. Where each car is comes from the pit-place
 * tracker's view (`CarPitPlaceState`), not from here.
 *
 * Recreated with the state at a session change and a disconnect; a replay
 * glance keeps the episode ({@link resetOpponentPitForReplay}).
 */
export type OpponentPitState = {
  /**
   * Per car, by carIdx: when it was last ahead of the player (epoch ms, #1728).
   * A car the player passed as it slowed for the pits is not called: the driver
   * saw it.
   */
  lastAheadAt: number[];
  /**
   * Per-car re-announce cooldown deadlines (epoch ms), indexed by carIdx — a
   * car crawling back and forth across the pit-entry boundary can't
   * re-announce (the #650 `<x>CooldownUntil` pattern, per car).
   */
  carCooldownUntil: number[];
  /**
   * Timestamps (epoch ms) of eligible pit entries inside the rolling
   * aggregation window (the incident-burst shape). Pruned every tick; 12 s of
   * quiet ends the episode.
   */
  recentEntries: number[];
  /** Whether the aggregate tail already fired for the current episode. */
  aggregateAnnounced: boolean;
  /**
   * The cars (carIdx) whose arrival edge is still to be judged on the next
   * tick: those whose unit threw on it (#1559), and while the diff runs, every
   * car at an edge this tick, so a throw in the step itself retries them all.
   * The tracker's baseline has already moved past such an edge, so this list
   * is what lets the next tick see it again: a listed car is judged while its
   * place is still the pit lane or the stall its entry was confirmed in, kept through a `NotInWorld`
   * blink (gated or not), and dropped once it is anywhere else or on a gated
   * tick in the world.
   */
  pendingEdges: number[];
};

/** No entry seen and nothing pending (issue #622): the initial state. */
export function createOpponentPitState(): OpponentPitState {
  return {
    lastAheadAt: [],
    carCooldownUntil: [],
    recentEntries: [],
    aggregateAnnounced: false,
    pendingEdges: [],
  };
}

/**
 * The part of an {@link OpponentPitState} a replay glance keeps (issue #622,
 * as #1926 moves it here from the translator's wipe): the aggregation window,
 * the episode's aggregate flag and the per-car cooldowns survive, so glancing
 * at the incident replay mid-pit-train never makes a car the aggregate
 * already covered re-announce individually. The pending-edge list goes: the
 * tracker it pairs with re-seeds, so the edges it names are gone too. So does
 * who was last ahead, read again on the first tick back.
 */
export function resetOpponentPitForReplay(slice: OpponentPitState): OpponentPitState {
  return {
    ...createOpponentPitState(),
    carCooldownUntil: slice.carCooldownUntil,
    recentEntries: slice.recentEntries,
    aggregateAnnounced: slice.aggregateAnnounced,
  };
}

/**
 * The overtake gain / loss detector's memory (issues #574, #1758,
 * `diff/overtakes.ts`): the baselines it measures a position change from,
 * the pending gain and loss it is holding for the sustainment window, the
 * position it last announced, the grid-seed latch and the detection space.
 * Written by `diffOvertakes` alone.
 *
 * Every position here is in the canonical order `handleOrderSteps` hands the
 * diff (`race-positions.md`): overall positions are the order's ranks, class
 * positions its class projection (`classPositionFromOrder`). The DETECTION
 * space is the class projection in a multi-class race and the overall rank
 * otherwise ({@link classSpace}).
 *
 * Recreated with the state at a session change and a disconnect, and wiped
 * whole at the replay wipe (not in `preservedAcrossReplay`); the diff clears
 * it in place (`Object.assign(slice, createOvertakesState())`) whenever the
 * player leaves an eligible state (not a race, on pit road) and when the
 * detection space changes.
 */
export type OvertakesState = {
  /** Whether the baselines are seeded; `false` until the first eligible racing tick, and after every reset. */
  initialized: boolean;
  /**
   * Set by the pre-green branch on a tick whose canonical order is the
   * qualifying grid (order source `"grid"`), consumed by the seed (issue
   * #1758): the next seed anchors to the player's starting slot among the
   * cars that take the start (`startingSlot` over the start-grid view)
   * instead of the live position. Only a race start sets it: a mid-race
   * connect, a pit-lane start, the first tick after a stop or a tow and a
   * replay glance all seed live. Cleared by the seed, by every reset and by a
   * caution tick after the green, so a race that goes green under caution
   * seeds live.
   */
  gridSeedArmed: boolean;
  /**
   * The detection space recorded at the seed (issue #1758): `true` when the
   * baselines were seeded in class space (a multi-class race), `false` for
   * overall. A tick in the other space resets the slice and seeds live, so a
   * pending change or {@link lastCalledPosition} from one space is never
   * compared against the other. Meaningful only while {@link initialized}.
   */
  classSpace: boolean;
  /** The player's overall position on the last tick the diff completed; `-1` before seeding. */
  lastPosition: number;
  /**
   * The player's class position (the order's class projection) on the last
   * tick the diff completed; `0` = unknown, before seeding or while
   * `CarIdxClass` cannot place the player.
   */
  lastClassPosition: number;
  /**
   * Last position actually announced via an overtake gain/loss callout
   * (issue #597). A confirmed gain/loss is suppressed when the current
   * position equals this value — i.e. a round-trip back to the called
   * position (e.g. P10 → P9 → P10) where the intermediate position never
   * sustained long enough to be announced. Updated only when a callout is
   * emitted; seeded on the first eligible tick and rolled silently under
   * caution and pre-green; compared in the detection space. `-1` before
   * seeding.
   */
  lastCalledPosition: number;
  /**
   * Pending gain (issue #574): `-1` when none; otherwise the best position
   * (in the detection space) observed since the gain began.
   */
  pendingGainPos: number;
  /** When the pending gain opened (the tick's `now`); read only while {@link pendingGainPos} is set. */
  pendingGainTime: number;
  /**
   * Pre-gain baselines captured when a pending gain opens (issue #574), so
   * the eventual payload's `previousPosition` / `previousClassPosition`
   * reflect the position right before the pass started, not whatever the
   * baseline is when the hold settles. `0` when no pending gain is open.
   */
  pendingGainPrevPos: number;
  pendingGainPrevClassPos: number;
  /**
   * Whether the pending gain was caused (at least in part) by the player
   * crossing a car of their class held at its last place on track, or one
   * released from that hold behind them (issues #603, #697, #1758). Captured when
   * the gain opens and LATCHED to `true` on any held tick where the
   * retirement condition holds, so a blended retire-plus-pass within one hold
   * window is flagged conservatively. Emitted as
   * `overtake.completed.fromRetirement`; the audio layer then plays the
   * position readout without the "Nice pass" reaction. `false` when no
   * pending gain is open.
   */
  pendingGainFromRetirement: boolean;
  /**
   * Pending loss (issue #574), the mirror of {@link pendingGainPos}: `-1`
   * when none; otherwise the worst position observed since the loss began.
   */
  pendingLossPos: number;
  pendingLossTime: number;
  pendingLossPrevPos: number;
  pendingLossPrevClassPos: number;
  /**
   * The car now directly behind the player (in the detection space) when the
   * last gain was announced; `-1` = none known. Written on publish only.
   */
  lastConfirmedCarIdx: number;
  /**
   * The canonical order on the last tick the diff completed (issue #603,
   * formerly `lastFrozenPositions`): not always the previous tick, since the
   * diff returns early on a tick that does not rank the player, and a reset
   * empties it. The retirement classifier reads it as "who was ahead of the
   * player last tick", in the same frozen order detection reads, so it fires
   * on the tick the player crosses a frozen car's anchor. `[]` until the
   * first such tick. The array is the frozen canonical one, shared, never
   * written.
   */
  previousOrder: readonly number[];
};

/** Nothing seeded, nothing pending (issue #1758): the initial state. */
export function createOvertakesState(): OvertakesState {
  return {
    initialized: false,
    gridSeedArmed: false,
    classSpace: false,
    lastPosition: -1,
    lastClassPosition: 0,
    lastCalledPosition: -1,
    pendingGainPos: -1,
    pendingGainTime: 0,
    pendingGainPrevPos: 0,
    pendingGainPrevClassPos: 0,
    pendingGainFromRetirement: false,
    pendingLossPos: -1,
    pendingLossTime: 0,
    pendingLossPrevPos: 0,
    pendingLossPrevClassPos: 0,
    lastConfirmedCarIdx: -1,
    previousOrder: [],
  };
}

/**
 * A standing the overtake diff compares another with (issue #1990): the
 * player's position on one completed tick, the canonical order it was read
 * from, and why cars have crossed the player since.
 */
export type PlaceReference = {
  /** The player's overall position; `-1` before seeding. */
  readonly position: number;
  /** The player's class position; `0` = unknown. */
  readonly classPosition: number;
  /** The canonical order the two were read from: frozen, shared, never written. `[]` before seeding. */
  readonly order: readonly number[];
  /**
   * Why each car that has crossed the player since crossed them, by carIdx:
   * `pit` once any of its crossings was one, otherwise its latest cause.
   * Never a count: writing a crossing twice changes nothing, so a tick that
   * runs again after a throw (#1559) is harmless.
   */
  readonly causes: Map<number, CrossingCause>;
};

/** Nothing compared yet: the reference before seeding. */
export function createPlaceReference(): PlaceReference {
  return { position: -1, classPosition: 0, order: [], causes: new Map() };
}

/** The quiet window beside the pits (issue #1990): open from the first pit crossing until the player is past the pits. */
export type PitQuietWindow = {
  /** When the window opened (the tick's `now`): the 60 s cap counts from here. */
  openedAt: number;
  /** When a car last crossed the player in the pits, either way: the quiet fallback counts from here. */
  lastPitCrossingAt: number;
  /** When the player's position (in the detection space) last changed; the opening tick at the earliest. */
  changedAt: number;
  /**
   * The last standing inside the window that held for `OVERTAKE_HOLD_MS`; the
   * reference the window opened from until one has. What the cap compares.
   */
  held: PlaceReference;
  /**
   * Why each car had crossed the player since the window's reference, as of
   * {@link held}: a crossing after it belongs to the change after it, and must
   * not decide what is said of this one.
   */
  heldCauses: Map<number, CrossingCause>;
  /**
   * The cars whose crossing in {@link heldCauses} still awaited its pit entry
   * then (#1728): one confirmed later makes that crossing a pit one, though
   * the car may have crossed again since. A car leaves it once that approach
   * is over, so a later one says nothing of the held standing.
   */
  heldAwaiting: Set<number>;
  /** When {@link held}'s position was taken up; read only once a standing has held. */
  heldSince: number;
  /** When the player first left {@link held}'s position; `null` while it is the live one. */
  heldUntil: number | null;
};

/**
 * What the overtake diff keeps beside its `overtakes` slice to say the places
 * that changed hands beside the pits once, past them (issues #943, #1990;
 * `diff/overtakes.ts`). Written by `diffOvertakes` alone.
 *
 * Recreated with the state at a session change and a disconnect, and wiped
 * whole at the replay wipe (not in `preservedAcrossReplay`): a window is a run
 * of live facts a replay glance breaks, as the traffic episodes are. The diff
 * drops the window wherever it resets or silently rolls the `overtakes` slice
 * (not a race, on pit road, a caution, before the green, a change of detection
 * space), and the reference then follows that slice's baselines.
 */
export type PitCycleState = {
  /**
   * The position the diff had last settled on, never one still pending: it
   * follows the baselines on every completed tick with no pending change and
   * no open window, and stands still otherwise. The "before" of the window's
   * one comparison.
   */
  settled: PlaceReference;
  /**
   * What the open pending gain or loss is measured from: the tick before it
   * opened. Not always {@link settled}: a loss that opens as a pending gain is
   * given back in part is measured from that gain. `null` when none is open.
   */
  pending: PlaceReference | null;
  /**
   * The cars that crossed the player on an approach whose pit entry is not
   * confirmed yet (#1728), by carIdx: the tick (ms) of the latest such
   * crossing. No change is judged while one is here, for
   * `OVERTAKE_PIT_ENTRY_WAIT_MS` at the most. Emptied with the crossings of
   * {@link settled}.
   */
  readonly awaiting: Map<number, number>;
  /** The open quiet window; `null` when none is. */
  window: PitQuietWindow | null;
};

/** Nothing settled, no window: the initial state, and the replay wipe's. */
export function createPitCycleState(): PitCycleState {
  return { settled: createPlaceReference(), pending: null, awaiting: new Map(), window: null };
}

/**
 * The track length cache (issue #574): `SessionInfo.WeekendInfo.TrackLength`
 * in meters, parsed once per track and session by the translator's
 * `resolveTrackLengthMeters` and handed to every diff that needs it as a
 * value. Recreated with the state at a session change and a disconnect, and
 * wiped whole at the replay wipe, where it is re-parsed on the next live
 * tick.
 */
export type TrackLengthState = {
  /**
   * The track length in meters; `null` until parsed, or when the field is
   * absent or does not parse. Consumers treat `null` as "no gap data".
   */
  meters: number | null;
  /** The `trackSessionKey` (`${TrackID}|${SessionNum}`) {@link meters} was parsed for; `""` before any. */
  key: string;
};

/** Nothing parsed (issue #574): the initial state. */
export function createTrackLengthState(): TrackLengthState {
  return { meters: null, key: "" };
}

/**
 * Every car's line-progress memory (issues #1682, #1742,
 * `diff/line-progress.ts`): what lets each reader of race progress read a car
 * through `readCarProgress` instead of the raw `CarIdxLapCompleted +
 * CarIdxLapDistPct`, which is a lap off for the tick the two arrays disagree
 * at the start/finish line. The memory corrects that one-tick disagreement and
 * holds nothing else.
 *
 * Two slices share this shape, each with its own writer and policy:
 *
 * - {@link TranslatorState.liveProgress}, written by `stepLiveProgress` on
 *   every live tick, in every session and phase, forward span only;
 * - {@link TranslatorState.replayProgress}, written by `stepReplayProgress`
 *   on every tick the translator's replay guard swallows (an in-session
 *   replay, the seek grace, a saved replay), read in both directions, since a
 *   replay frame never reaches the live order's freeze (`updatePositionTracking`)
 *   and its timeline rewinds.
 *
 * It holds only per-car memory and the last `SessionTime`: the tick's readings
 * themselves, paired with the telemetry object they were taken from, live on
 * the translator instance (`progressReadings`), so no telemetry object lands
 * in the state a Telemetry Snapshot dumps. Both slices are wiped whole at both
 * replay edges (the replay wipe recreates the state and preserves neither),
 * and recreated at a session change and a disconnect, so a run of replay
 * readings never carries into a live tick, nor a live run into a replay.
 */
export type LineProgressState = {
  /**
   * Per car, by carIdx: the progress the step last read for it (after the
   * line correction), a car in the world before its first crossing included
   * (memory only, never handed out). `undefined` = no valid reading on the
   * last tick the step read. Corrected against only while
   * {@link lastProgressConfirmed}.
   */
  lastProgress: (number | undefined)[];
  /**
   * Per car, by carIdx: whether {@link lastProgress} may be corrected against
   * (`confirmsCarProgress` in `diff/car-progress.ts`, under the slice's
   * policy). True once a reading continued the one before it (within half a
   * lap, read within `CAR_PROGRESS_LINE_MAX_SPAN_S` of it in the policy's
   * direction) AND that one was confirmed, or this one was read clear of the
   * line guard band, or it is the policy's `confirmRun`th consecutive
   * continuing reading at a distinct `SessionTime` ({@link continuingRun}). A
   * hole reads as false.
   */
  lastProgressConfirmed: boolean[];
  /**
   * Per car, by carIdx: how many consecutive readings, each at a `SessionTime`
   * other than the one before it and each a different progress in the same
   * direction, have continued the car's chain, signed by that direction (+n
   * forwards, -n rewinding; 0 for a reading that continued nothing; a reversal
   * starts it again at ±1, so two frames stepped back and forth never build
   * it). A repeated reading does not lengthen it, whether the clock repeats
   * too (a paused saved replay) or runs on (an in-session replay paused at its
   * live edge, a grid car standing still), so a pause on a disagreeing frame
   * cannot confirm that frame.
   */
  continuingRun: number[];
  /**
   * `SessionTime` of the last tick the step read every car on, or null:
   * cleared on entry, written once the per-car loop completes, so a throw, a
   * tick without the progress arrays or a non-finite `SessionTime` leaves the
   * next tick with no previous one, and nothing is corrected or confirmed
   * across it.
   */
  lastReadSessionTime: number | null;
};

/** Nothing read yet (issues #1682, #1742): the initial state of either line-progress slice. */
export function createLineProgressState(): LineProgressState {
  return { lastProgress: [], lastProgressConfirmed: [], continuingRun: [], lastReadSessionTime: null };
}

/**
 * One lap a car completed, as the sector timer measured it (issue #1572):
 * recorded once, at the start/finish crossing that closed it, and never
 * changed afterwards.
 */
export type SectorLap = {
  /**
   * The car's completed-lap count once this lap was done: the lap that ran
   * from progress `lap - 1` to `lap`, the number `lap.completed` carries for
   * the player. The race's opening lap is 1.
   */
  lap: number;
  /**
   * The lap's sector times in seconds, by sector (index 0 is the sector that
   * starts at the line): the differences of consecutive interpolated crossing
   * times, the last ending at the closing line crossing. One entry per sector
   * of the track. The timer records a lap only when every crossing of it was
   * measured, so it writes no `null`; the type keeps one for a sector a future
   * writer could not measure.
   */
  sectorTimes: readonly (number | null)[];
  /**
   * Whether the lap counts for a comparison (the #1572 spec's decision 4),
   * implementing the contract the catalog documents on
   * `SectorLapInput.clean`: false when any tick of it read the car's
   * `CarIdxTrackSurface` as anything but `OnTrack` (off track, approaching
   * the pits, in the stall, not in the world) or a full-course caution out,
   * when it is the race's opening lap, or when a sector time is not positive.
   */
  clean: boolean;
};

/** The lap a car is on, while the sector timer is measuring it (issue #1572). */
export type SectorLapInProgress = {
  /** The number the lap will carry once completed ({@link SectorLap.lap}). */
  lap: number;
  /**
   * The interpolated `SessionTime` of each sector start crossed so far, by
   * sector: index 0 is the start/finish crossing that opened the lap.
   */
  crossings: number[];
  /** False once any tick of the lap was unclean; see {@link SectorLap.clean}. */
  clean: boolean;
};

/**
 * The cars the player's sector times are compared with (issue #1572), by
 * carIdx; `-1` = none. The class neighbours and class leader as `diffGaps`
 * resolved them from the canonical order, unfiltered: `leaderIdx` is the
 * player's own index when the player leads the class, and may equal
 * `aheadIdx`. The reader (`getSectorComparison`) drops only the player's own
 * index; what a call may name is the catalog's decision.
 */
export type SectorTargets = { leaderIdx: number; aheadIdx: number; behindIdx: number };

/**
 * The sector timer (issue #1572, `diff/sector-times.ts`): every car's sector
 * times, measured by interpolating its crossing of each sector start between
 * two consecutive progress ticks. Written by `diffSectorTimes` alone, once per
 * live tick, from the tick `stepCarProgress` returned; read by the translator's
 * `getCarSectorTimes` and `getSectorComparison`. It holds facts only: nothing
 * here averages, picks or compares.
 *
 * Recreated with the state at a session change and a disconnect. At the
 * replay wipe {@link resetSectorTimesForReplay} keeps the completed laps and
 * returns the rest fresh.
 */
export type SectorTimesState = {
  /**
   * Per car, by carIdx: the progress the timer read on the last tick it
   * consumed, which this tick's crossings are bracketed against; `null` = no
   * reading. Bridged only under the tick's continuity rule (`CarProgressTick`):
   * the tick must name {@link lastSessionTime} as the one read before it.
   */
  lastProgress: (number | null)[];
  /**
   * Per car, by carIdx: the lap being measured, `null` when none is. A lap
   * opens only at a measured start/finish crossing and is dropped, unrecorded,
   * by any break in the car's continuity.
   */
  lapInProgress: (SectorLapInProgress | null)[];
  /**
   * Per car, by carIdx: its last `SECTOR_HISTORY_LAPS` completed laps, newest
   * last; an index with no lap yet is `undefined`. A storage bound, not a
   * policy. Kept across a replay glance: they are facts about laps already run.
   */
  completedLaps: (SectorLap[] | undefined)[];
  /**
   * `SessionTime` of the last tick the timer consumed whole, or `null`: before
   * the first, after a tick with no progress reading or no sectors, and after
   * a tick it threw on (cleared on entry, written last).
   */
  lastSessionTime: number | null;
  /**
   * How many sectors the timer measured with on the last tick it consumed:
   * the length of the sector starts it was handed, so a reader reports the
   * count the recorded laps were measured against. `null` on a tick it
   * recorded nothing (no progress reading, no sectors), and before the first.
   */
  sectorCount: number | null;
  /** See {@link SectorTargets}. Cleared on a tick with no progress reading. */
  targets: SectorTargets;
};

/** No lap measured and no target (issue #1572): the initial state. */
export function createSectorTimesState(): SectorTimesState {
  return {
    lastProgress: [],
    lapInProgress: [],
    completedLaps: [],
    lastSessionTime: null,
    sectorCount: null,
    targets: { leaderIdx: -1, aheadIdx: -1, behindIdx: -1 },
  };
}

/**
 * The part of a {@link SectorTimesState} a replay glance keeps (issue #1572,
 * decision 4): the completed laps, by reference, because they are facts about
 * laps already run. Everything else is returned fresh. The laps in progress
 * and the previous readings go because the wipe resets the traces their
 * continuity was judged on, and a replay-timeline reading must never bracket
 * a live crossing; the targets go because the first live tick back resolves
 * them again.
 */
export function resetSectorTimesForReplay(slice: SectorTimesState): SectorTimesState {
  return { ...createSectorTimesState(), completedLaps: slice.completedLaps };
}

/**
 * One car's previous tick as the pit-lane landmark learner saw it (issue
 * #1112, `diff/pit-lane-landmarks.ts`): the readings an edge is judged
 * against, and the car's place in its pit visit. Written in place, last in the
 * car's unit, on every tick the car is read.
 */
export type PitLaneLandmarkCarTick = {
  /** `CarIdxTrackSurface` (a `TrkLoc`); `-1` (`NotInWorld`) when the car was out of the world. */
  surface: number;
  /** The car's pit-road flag: the player's `OnPitRoad` for the player's car, else `CarIdxOnPitRoad` (module comment). */
  onPitRoad: boolean;
  /** `CarIdxLapDistPct`; negative when the sim had no position for the car. */
  pct: number;
  /** `CarIdxEstTime`, seconds. */
  estTime: number;
  /** `SessionTime`, seconds: the plausibility check's clock. */
  sessionTime: number;
  /**
   * `SessionTick`; `NaN` when the telemetry had none. The plausibility check's
   * clock on a tick whose `SessionTime` did not move (it repeats for a tick
   * now and then while `SessionTick` advances).
   */
  sessionTick: number;
  /** `CarIdxLap`. */
  lap: number;
  /**
   * Set when the car is on its way out of the pit lane: its pit-road flag
   * went true → false out of `AproachingPits`, or it drove out of its stall
   * (`InPitStall → AproachingPits`). Cleared at its `blendEnd` edge or on any
   * tick it reads `OnTrack`. While set, an `AproachingPits → OnTrack` edge is
   * the blend line, and an `OnTrack → AproachingPits` one is not a pit entry.
   */
  fromPitLane: boolean;
  /** `SessionTime` of the car's last raw pit-road on edge between two in-world ticks; `null` = none seen. */
  pitRoadStartAt: number | null;
  /** `SessionTime` of the car's last raw pit-road off edge between two in-world ticks; `null` = none seen. */
  pitRoadEndAt: number | null;
  /** `SessionTime` at which {@link fromPitLane} was last cleared; `null` = never this baseline. */
  rejoinedAt: number | null;
};

/**
 * The pit-lane landmark learner's per-car baselines (issue #1112,
 * `diff/pit-lane-landmarks.ts`). Only the edge detection lives here: the
 * learned landmarks themselves are the translator instance's (they must
 * survive the replay wipe and are reloaded from the store at a session
 * change), so this slice holds nothing a wipe could lose but a car's previous
 * tick. Recreated with the state at a session change and a disconnect, and
 * wiped whole at the replay wipe: replay-timeline readings must never be the
 * baseline of a live edge, so every car seeds again on its first tick back.
 */
export type PitLaneLandmarksState = {
  /** Per car, by `CarIdx`: its previous tick; `undefined` = not seeded yet (its next tick only seeds). */
  cars: (PitLaneLandmarkCarTick | undefined)[];
};

/** No car seeded (issue #1112): the initial state. */
export function createPitLaneLandmarksState(): PitLaneLandmarksState {
  return { cars: [] };
}

/**
 * One bin of a class's reference curve (issue #1113, `diff/traffic-arrival.ts`):
 * the running mean of the `(CarIdxLapDistPct, CarIdxEstTime)` samples that
 * fell into the bin. The mean of points on the curve is a point on it (to
 * within the curve's bend across one bin), so the pair is used as one sample.
 */
export type TrafficCurveBin = {
  /** Mean `CarIdxLapDistPct` of the samples folded in, in the bin's range. */
  pct: number;
  /** Mean `CarIdxEstTime` of the same samples, seconds. */
  estTime: number;
  /**
   * The running mean's weight: samples folded in, capped at
   * `TRAFFIC_CURVE_SAMPLE_CAP`, so a later sample still counts for at least
   * `1 / cap` and one car's offset fades as other cars pass.
   */
  samples: number;
};

/** One car class's reference curve (issue #1113): fixed bins over [0, 1), `null` while a bin has no sample. */
export type TrafficReferenceCurve = {
  /** `TRAFFIC_CURVE_BINS` entries; bin `i` holds the samples with `pct` in `[i / bins, (i + 1) / bins)`. */
  bins: (TrafficCurveBin | null)[];
};

/**
 * One car's progress along the lap (issue #1113, `diff/traffic-arrival.ts`):
 * where the window its rate is measured over began, and what the last
 * completed window measured. A car standing still behind the player is timed
 * at reference pace as arriving now, so the arrival model leaves out a car
 * whose measured progress is under the crawl speed; this is that measurement.
 */
export type TrafficCarMotion = {
  /** `CarIdxLapDistPct` where the current window began. */
  fromPct: number;
  /** `SessionTime` (s) where the current window began. */
  fromTime: number;
  /**
   * Laps per second over the last completed window, negative for a car going
   * backwards; `null` until a window completes after the car was first seen,
   * after a gap in its readings, after a jump no car could drive, or after a
   * car whose rate read standing has gone forward faster than the crawl speed
   * inside the window (it pulled away).
   */
  rate: number | null;
  /** `SessionTime` (s) the rate was measured at, the end of its window; `null` with no rate. */
  rateAt: number | null;
};

/**
 * The approaching-traffic arrival model's learned state (issue #1113, spec
 * decision 5, "Settled (amended 2026-11-10)"): per car class, the class's
 * reference-lap time (`CarIdxEstTime`) by lap position, and per car, its
 * measured progress. Fed every live tick by `updateTrafficReferenceCurves`
 * from every car on the racing surface, and read by the arrival primitive
 * (`diff/traffic-arrival.ts`). Plain records and arrays, so the Telemetry
 * Snapshot's `raw.state` dump carries it.
 *
 * Recreated with the state at a session change and a disconnect: a new
 * session can be another track, and one lap of any car of a class re-learns
 * its curve. Kept in part at the replay wipe, by
 * {@link resetTrafficArrivalMotion}.
 */
export type TrafficArrivalState = {
  /** By `CarClassID` as a string (the key `estTimeByClass` uses); a class appears with its first sample. */
  curves: Record<string, TrafficReferenceCurve>;
  /**
   * Per car, by `CarIdx`: its progress; absent until the car is first read on
   * the racing surface at a lap position, and again from a tick that finds it
   * off the racing surface or at none. A record rather than an array, so a car index with no
   * reading leaves no hole the Telemetry Snapshot's JSON would turn into `null`.
   */
  motion: Partial<Record<number, TrafficCarMotion>>;
};

/** No class learned and no car measured yet (issue #1113): the initial state. */
export function createTrafficArrivalState(): TrafficArrivalState {
  return { curves: {}, motion: {} };
}

/**
 * The part of the arrival model's state a replay glance or a garage visit
 * keeps (issue #1113): the curves, by reference, and none of the cars'
 * progress. A curve is a function of the track and the class, which a glance
 * does not change, and only live ticks feed it, so no replay reading can have
 * reached it; wiping it would only cost the arrivals their exact tier until
 * every class had driven another lap. A car's progress is a run of live
 * readings that the glance broke, so every car is measured afresh on the first
 * ticks back, counting as moving until it has a rate again — the cautious
 * direction.
 */
export function resetTrafficArrivalMotion(slice: TrafficArrivalState): TrafficArrivalState {
  return { curves: slice.curves, motion: {} };
}

/** A car going slowly on the circuit (issue #1978). Times are `SessionTime`. */
export type IncidentSlowCar = {
  since: number;
  /** When it was last read as slow; a car not read since keeps its place for a moment. */
  lastSlowAt: number;
  /** Where it was then, as a lap fraction. */
  pct: number;
  /** Whether it stood there before the player was in range: further on, while they were in the pits, or since before the wait ended. */
  seenOutOfRange: boolean;
};

/**
 * What the incident-ahead diff remembers (issue #1978, `diff/incident-ahead.ts`).
 * Written by `diffIncidentAhead` alone. Recreated with the state at a session
 * change and a disconnect; a replay glance keeps it whole, and the diff itself
 * sees the gap in the ticks and decides what still holds.
 */
export type IncidentAheadState = {
  /** The slow cars, by `CarIdx`. */
  slow: Partial<Record<number, IncidentSlowCar>>;
  /** The cars whose stop has been published, or is not to be, by `CarIdx`: where each was last read, and when. */
  used: Partial<Record<number, { pct: number; at: number }>>;
  /** Where that was: a lap fraction, and the `SessionTime` a used car was last there. */
  places: Array<{ pct: number; lastActiveAt: number }>;
  /** The corners an incident was just published in: where each starts on the lap, and the `SessionTime` of the call. */
  calledCorners: Array<{ startPct: number; at: number }>;
  /** `SessionTime` before which no car's slowness counts; `null` before the first tick. */
  notBefore: number | null;
  /** `SessionTime` of the last tick, to see a gap by; `null` before the first. */
  lastTickAt: number | null;
  /** The player's own finish, kept through the silent phases that forget the rest (issue #2114). */
  finish: IncidentAheadFinish;
};

/** Whether the player has crossed the line under the chequered flag, and what a crossing is seen by. */
export type IncidentAheadFinish = {
  over: boolean;
  /** Whether the session was chequered at the last tick. */
  chequered: boolean;
  /** The player's lap fraction at the last tick; `null` when it could not be read. */
  playerPct: number | null;
  /** The player's `LapCompleted` at the last tick; `null` when it could not be read. */
  lap: number | null;
  /** `SessionTime` of the last tick; `null` before the first. */
  at: number | null;
};

/** Nothing seen yet (issue #1978): the initial state. */
export function createIncidentAheadState(): IncidentAheadState {
  return {
    slow: {},
    used: {},
    places: [],
    calledCorners: [],
    notBefore: null,
    lastTickAt: null,
    finish: { over: false, chequered: false, playerPct: null, lap: null, at: null },
  };
}

/**
 * The rejoin detector's state (issue #1113, spec decisions 2 and 3,
 * `diff/traffic-rejoin.ts`): one episode — the player stopped or crawling on
 * the circuit, from the end of the entry dwell to the car moving again (or a
 * gate failing) — and the entry dwell's timer while no episode runs. Written
 * by `diffTrafficRejoin` alone; the curves it reads are their own slice
 * ({@link TrafficArrivalState}), handed to it as a value. Times are the
 * tick's wall clock (`now`, ms).
 *
 * Recreated at a session change and a disconnect with the rest of the state,
 * and **wiped whole at the replay wipe** (not in `preservedAcrossReplay`); an
 * active episode first gets its end, `traffic.rejoinTowed`, from
 * `publishActiveStateTeardown`, so a rejoin line in flight stops with it. An
 * episode is a run of live facts — a dwell timer, what was last said about
 * the cars around the player — and a garage visit or a replay glance breaks
 * that run: the car may come back towed, reset or somewhere else, and the
 * traffic picture has moved on. A car still stopped on the first tick back
 * starts a fresh episode after the entry dwell and says where the traffic is
 * now, which is what a driver back from a replay glance needs. Keeping half
 * of the episode would be worse than re-seeding: a band or a close car carried
 * into a new picture would speak a count, or keep quiet, about cars the
 * driver never heard of.
 */
export type TrafficRejoinState = {
  /** Whether an episode is running. */
  active: boolean;
  /** Before an episode: when the current run of gated crawl-speed ticks began; `null` outside one. */
  slowSince: number | null;
  /** In an episode: when the current run of ticks above the end speed began; `null` outside one. */
  movingSince: number | null;
  /**
   * In an episode: when the current run of ticks failing an entry gate began,
   * `null` while every gate holds. The episode ends only once the failure has
   * held for `TRAFFIC_REJOIN_GATE_GRACE_MS`, so a one-tick blip is not a new
   * stop; leaving the car and the garage end it at once and never set it.
   */
  gateFailedSince: number | null;
  /** When the episode last evaluated the arrivals; `null` before its first evaluation. */
  lastEvalAt: number | null;
  /**
   * The warning last spoken, or `pack` for the group call (amended
   * 2026-11-18); `null` until one is spoken, and again once the car or the
   * group it was about has gone by (amended 2026-11-20: the next car under
   * 10 s is then a new first call, and nothing is said until one comes).
   */
  spokenBand: "rightBehind" | "near" | "pack" | null;
  /** The whole seconds of the last `near` call, the base of the drop-by-3 count; `null` when the last call was another band. */
  spokenSeconds: number | null;
  /**
   * The car the last close call (`near` or `rightBehind`) was about, followed
   * while it is still coming; `null` with no close call standing, or when the
   * last call was `pack` (whose cars are {@link packCars}). Once it has gone
   * by, the call is forgotten.
   */
  closeCar: TrafficRejoinFollowedCar | null;
  /**
   * The cars of the group the last line, `pack`, was about (amended
   * 2026-11-18), in arrival order when it was said, and every car that has
   * joined it since; empty when the last line was anything else. The group
   * has gone by once every one of them has, and until then nothing is said.
   */
  packCars: TrafficRejoinFollowedCar[];
  /** The once-per-episode debug line for an evaluation without the per-car arrays has been written. */
  arraysMissingLogged: boolean;
};

/**
 * A car the rejoin detector follows until it has gone by (issue #1113): the
 * close car, or one car of the group a `pack` call was about (amended
 * 2026-11-18). Its arrival only falls while it is coming, so one that rose
 * past `TRAFFIC_REJOIN_PASSED_RISE_S`, or reached `TRAFFIC_REJOIN_GONE_S`
 * once it had been close, has gone by, and stays gone (`passed`) on its way
 * round again. Arrivals are compared only within one reference tier: a car
 * re-timed by another tier is a new baseline, and only its position wrapping
 * past the player says it went by on that evaluation (`diff/traffic-rejoin.ts`).
 */
export type TrafficRejoinFollowedCar = {
  carIdx: number;
  /** Its arrival (s) at the last evaluation that timed it while it was still coming; not moved once it has gone by. */
  seconds: number;
  /** The tier that timed {@link seconds}: an arrival from another tier is a new baseline, never a rise. */
  source: TrafficReferenceSourceName;
  /** The forward lap distance from it to the player at that evaluation, in [0, 1); `null` when its lap position was unreadable. */
  toPlayerPct: number | null;
  /**
   * It has read under `TRAFFIC_REJOIN_OVER_TEN_S` since it was first
   * followed, by any tier: a change of tier is a new baseline for its arrival,
   * not for this. Only such a car is gone by on reaching `TRAFFIC_REJOIN_GONE_S`, so a car
   * of a pack that joined at the band's edge is not retired by a hundredth of
   * noise across it.
   */
  beenClose: boolean;
  /** It has been seen going by. */
  passed: boolean;
};

/** No episode, no dwell running (issue #1113): the initial state. */
export function createTrafficRejoinState(): TrafficRejoinState {
  return {
    active: false,
    slowSince: null,
    movingSince: null,
    gateFailedSince: null,
    lastEvalAt: null,
    spokenBand: null,
    spokenSeconds: null,
    closeCar: null,
    packCars: [],
    arraysMissingLogged: false,
  };
}

/**
 * The pit-exit detector's state (issue #1113, spec decision 5,
 * `diff/traffic-pit-exit.ts`): one episode — from the player driving out of
 * the stall to passing the end of the exit blend (or back on the racing
 * surface, or a tow, a reset or leaving the car) — and the stall baseline its
 * start is read from. Written by `diffTrafficPitExit` alone; the curves it
 * reads are their own slice ({@link TrafficArrivalState}), handed to it as a
 * value. Times are the tick's wall clock (`now`, ms).
 *
 * Recreated at a session change and a disconnect with the rest of the state,
 * and **wiped whole at the replay wipe** (not in `preservedAcrossReplay`). The
 * stall baseline must never be a replay-timeline reading, and a pit exit
 * glanced away from part-way has lost the run its verdict rests on: with the
 * baseline gone no departure is seen on the way back, so that exit gets no
 * call, and silence is better than a verdict made from half an episode. A
 * spoken verdict carried into a new picture would speak a flip about cars
 * the driver never heard of.
 */
export type TrafficPitExitState = {
  /**
   * Whether the player was in the stall on the previous tick, as
   * `isPlayerInPitStall` (`@iracedeck/iracing-sdk`, issue #1742) read it:
   * `PlayerCarInPitStall` when the tick sends it, else the stall surface.
   * `null` only until a tick has seeded it.
   */
  lastInPitStall: boolean | null;
  /**
   * The player's lap position on the latest tick of the current run in the
   * stall that sent one: the stall itself, the episode's start when the
   * departure tick sends no position (`diff/traffic-pit-exit.ts`). `null`
   * outside the stall, and while no tick of the run has sent one. A baseline,
   * written last with {@link TrafficPitExitState.lastInPitStall}.
   */
  lastStallPct: number | null;
  /** Whether an episode is running. */
  active: boolean;
  /**
   * In an episode: the last `OnPitRoad` a tick sent, which picks the ETA's
   * phase on a tick that does not send it; `true` from the departure (which
   * requires it), `null` with no episode.
   */
  lastOnPitRoad: boolean | null;
  /**
   * In an episode: where the player's forward progress is measured from, so
   * a player further past `blendEnd` than the landmark slack, still off the
   * racing surface, is past it rather than a lap short. The departure tick's
   * lap position; when that tick sent none, the stall's
   * ({@link TrafficPitExitState.lastStallPct}); with neither, the player's
   * position at the first evaluation that reads the landmarks, taken only in
   * the half lap before `blendEnd` (`diff/traffic-pit-exit.ts`). `null` until
   * then, and with no episode.
   */
  startPct: number | null;
  /**
   * When the episode last made a scheduled evaluation; `null` before its
   * first. An evaluation off the schedule, between two of them, leaves it
   * (`diff/traffic-pit-exit.ts`).
   */
  lastEvalAt: number | null;
  /**
   * In an episode: when the current run of ticks without a readable player
   * lap position began, `null` while it reads. The episode is held, with no
   * evaluation, and ends only once the gap has lasted
   * `TRAFFIC_PIT_EXIT_POSITION_GRACE_MS`; a not-in-world reading ends it at
   * once and never sets it.
   */
  positionUnavailableSince: number | null;
  /**
   * In an episode: whether the player has reached the call point, at an
   * evaluation that read the landmarks: `TRAFFIC_PIT_EXIT_CALL_LEAD_S` short
   * of `pitRoadEnd` at the pit speed limit, or past `pitRoadEnd` by position
   * or by `OnPitRoad` turning false. A latch: a car rolled back behind the
   * point, or a position wobbling across it, keeps it set
   * (`diff/traffic-pit-exit.ts`).
   */
  callPointReached: boolean;
  /**
   * The verdict the evaluations have settled on: the first one at once, a
   * different one once it has held for `TRAFFIC_PIT_EXIT_FLIP_CONFIRM_EVALUATIONS`.
   * Settled silently from the stall on, spoken once the player has reached
   * the call point; `null` until the first evaluation with a verdict.
   */
  settledVerdict: "clear" | "traffic" | null;
  /**
   * The nearest timed car's arrival relative to the player's (s, to a tenth)
   * at the latest evaluation that reached {@link TrafficPitExitState.settledVerdict};
   * `null` with no timed car then, or no settled verdict.
   */
  settledSeconds: number | null;
  /** The verdict last spoken this episode; `null` until the first is. */
  spokenVerdict: "clear" | "traffic" | null;
  /**
   * The verdict other than the settled one that the latest evaluations reached,
   * held back until it has held for `TRAFFIC_PIT_EXIT_FLIP_CONFIRM_EVALUATIONS`;
   * `null` while they agree with the settled one.
   */
  flipVerdict: "clear" | "traffic" | null;
  /** How many evaluations in a row have reached {@link TrafficPitExitState.flipVerdict}; 0 with none. */
  flipEvaluations: number;
  /**
   * In an episode: whether an evaluation past `pitRoadEnd`, in the exit lane,
   * has timed every car on track for the merge warning, or found none
   * (amended 2026-11-20). Until it has, each tick past `pitRoadEnd` between
   * two scheduled evaluations evaluates at once, so a short exit lane is not
   * crossed unchecked, nor on a picture with a car its model could not time
   * (`diff/traffic-pit-exit.ts`).
   */
  mergeChecked: boolean;
  /** In an episode: whether the merge warning (`traffic.pitExitMerge`) has been said; once per episode. */
  mergeWarned: boolean;
  /** The once-per-episode debug line for unlearned landmarks has been written. */
  landmarksMissingLogged: boolean;
  /** The once-per-episode debug line for landmarks still relearning after a track rebuild (`source: "previous"`) has been written. */
  landmarksRelearningLogged: boolean;
  /** The once-per-episode debug line for a `pitRoadEnd` learned past `blendEnd`, beyond the slack that makes them one point, has been written. */
  landmarksOutOfOrderLogged: boolean;
  /** The once-per-episode debug line for an ETA that cannot be computed has been written. */
  noEtaLogged: boolean;
  /** The once-per-episode debug line for an evaluation without the per-car arrays has been written. */
  arraysMissingLogged: boolean;
};

/** No episode, no stall baseline (issue #1113): the initial state. */
export function createTrafficPitExitState(): TrafficPitExitState {
  return {
    lastInPitStall: null,
    lastStallPct: null,
    active: false,
    lastOnPitRoad: null,
    startPct: null,
    lastEvalAt: null,
    positionUnavailableSince: null,
    callPointReached: false,
    settledVerdict: null,
    settledSeconds: null,
    spokenVerdict: null,
    flipVerdict: null,
    flipEvaluations: 0,
    mergeChecked: false,
    mergeWarned: false,
    landmarksMissingLogged: false,
    landmarksRelearningLogged: false,
    landmarksOutOfOrderLogged: false,
    noEtaLogged: false,
    arraysMissingLogged: false,
  };
}

/**
 * The flag diff's state (issue #1588's convention, moved by #1773): the
 * previous tick's flags, the pending yellow clear, the furled debounce, the
 * deferred checkered and the two-stage white. Written by `diffFlags` alone.
 * `handleTick` reads {@link FlagsState.playerFinalLapStarted} for the fuel
 * diff and {@link FlagsState.checkeredTakenLap} for the lap diff and the gap
 * horizon, and hands each on as a value. Reset per session and at a
 * disconnect with the rest of the state; a replay glance keeps the part
 * {@link resetFlagsForReplay} returns.
 */
export type FlagsState = {
  initialized: boolean;
  /**
   * The flag keys `diffFlags` edge-detects against, as of last tick. NOT a
   * reading of which flags are flying: it is the narrower "flags flying that we
   * would ANNOUNCE", and the `"yellow"` key is absent in two cases where a
   * yellow-ish bit is very much set. A static yellow ESCALATING to its waving
   * variant drops the key (see {@link lastAnyYellow}, which exists because that
   * once misled someone into clearing a caution that was still out), and since
   * issue #1127 a full-course caution DE-escalating to its static bit never
   * adds the key at all — that is the pace car picking the field up, which
   * `caution.fieldCaught` reports. So never read this set to answer "is a
   * yellow out"; `lastAnyYellow` and the live `SessionFlags` bits answer that.
   */
  activeFlags: Set<string>;
  lastYellowScope: "local" | "full" | null;
  /**
   * Tracks whether ANY yellow-ish bit (`Yellow | YellowWaving | Caution |
   * CautionWaving`) was set last tick (issue #480). Drives the
   * `flag.yellow.cleared` emission so it fires exactly once when the field
   * goes fully green — and crucially does NOT mis-fire when a static yellow
   * escalates to its waving variant (which removes the `"yellow"` static key
   * from `activeFlags` but does not actually clear the caution).
   */
  lastAnyYellow: boolean;
  /**
   * Timestamp (ms) of the most recent all-yellow-bits drop edge, while a
   * `flag.yellow.cleared` emission is pending its sustain window (issue
   * #671). iRacing's yellow bits mirror the flag SHOWN to the player —
   * `YellowWaving` drops the moment the player passes out of the affected
   * zone and re-raises next lap — so the cleared edge is only announced once
   * the all-clear has held for `YELLOW_CLEARED_HOLD_MS`. Any yellow-ish
   * re-raise cancels the pending clear. `null` when no clear is pending.
   */
  yellowClearPendingSince: number | null;
  /**
   * Whether the CURRENT yellow episode has been full-course at any point —
   * i.e. whether `Caution` or `CautionWaving` has been observed since it
   * began (issue #1127). Decides whether the validated clear above is
   * ANNOUNCED at all, and — its second reader — whether a static `Caution`
   * RISING raises `flag.yellow.raised {full}` or is the pace car picking the
   * field up, which `caution.fieldCaught` reports instead. `diffFlags` reads it
   * for that before the tick can set it, so the first tick of an episode still
   * raises and only the ones after it are the pickup.
   *
   * `flag.yellow.cleared` was designed for a LOCAL yellow, which ends with
   * no flag shown: the callout is the only way the driver learns the sector
   * is clear. A full-course caution ends with a restart instead, and the
   * restart is announced already: on the one track measured, a paved oval
   * (`local/telemetry-watch-20260917-191825-092.jsonl`), each restart
   * carried `StartGo`, so the start-light family's "Go, go, go!" played and
   * `flag.green.raised` stayed suppressed. The cleared line landed about
   * three seconds after each of those restarts — on top of the restart, at
   * the busiest moment of the race.
   *
   * Set on any tick a caution bit is present, and seeded from the current
   * bits on the first tick so a plugin started mid-caution still knows the
   * episode is full-course. Cleared when the pending clear RESOLVES (fired
   * or suppressed) and on a GREEN rising edge — the latter is what keeps a
   * caution's marker from leaking onto a SEPARATE local yellow raised
   * seconds after the restart, which must still get its line.
   */
  yellowEpisodeFullCourse: boolean;
  /**
   * Timestamp (ms) when the `Furled` bit's rising edge was observed, while a
   * `flag.furled.raised` emission is pending its debounce window (issue
   * #669). Running briefly off track flashes the bit for ~0.5 s without a
   * genuine furled-black-flag warning, so the raised callout only fires once
   * the bit has stayed set for `FURLED_DEBOUNCE_MS`; the bit clearing
   * meanwhile drops the pending announcement. `0` when no announce is
   * pending.
   */
  furledPendingAt: number;
  /**
   * True once `flag.furled.raised` has actually been emitted for the current
   * furled episode (issue #669). Gates the paired `flag.furled.cleared` on
   * the falling edge — a transient flicker that never announced fires
   * neither event.
   */
  furledAnnounced: boolean;
  /**
   * Previous-tick `LapCompleted`, for detecting the player's start/finish
   * crossings inside the flag diff (issue #771). `null` until a valid value
   * has been observed.
   */
  lastLapCompleted: number | null;
  /**
   * Timestamp (ms) of the player's most recent scored S/F crossing (a
   * `LapCompleted` increment) as seen by the flag diff (issue #771). `0`
   * when no crossing has been observed yet. Drives the winner grace window
   * (`FLAG_CROSS_GRACE_MS`): the leader's own finish CAUSES the checkered
   * bit to rise, possibly a tick or two after their crossing was scored.
   */
  lastCrossedAt: number;
  /**
   * True while a raised checkered is being held back until the player takes
   * the flag at the S/F line (issue #771). iRacing raises the `Checkered`
   * bit for the whole field the moment the session ends, which can be most
   * of a lap before the player reaches the line.
   */
  checkeredPendingCross: boolean;
  /**
   * True once `flag.white-last-lap.raised` has fired for the current white
   * episode (issue #772) — the player's S/F crossing under the white flag,
   * the start of THEIR last lap. Re-arms when the White bit drops.
   */
  whiteLastLapFired: boolean;
  /**
   * STICKY "the player started their final lap" latch (issue #880). Set
   * alongside {@link whiteLastLapFired}, and also at a crossing too close to
   * the heads-up for that line once the leader has started their final lap
   * (issue #1773), but — unlike that latch — NEVER re-armed
   * when the White bit drops: a caution replacing the white mid-final-lap
   * re-arms the two-stage callout latch, and this marker is what keeps the
   * fuel-callout family's final-lap suppression engaged through that flag
   * change (the only reliable final-lap signal in a timed race); `handleTick`
   * hands it to `diffFuelLapsLeft` as a value. Kept
   * across a replay glance ({@link resetFlagsForReplay}); cleared by the per-session reset and by a
   * GREEN rising edge (`diffFlags`) — a green past the latched lap means
   * the race was extended (oval overtime) or restarted same-session (admin
   * !restart never changes SessionNum), and the fuel family must re-open
   * (#880 review).
   */
  playerFinalLapStarted: boolean;
  /**
   * Timestamp (ms) the white-flag heads-up (`flag.white.raised`) was emitted
   * for the current white episode (issue #772); `0` when none was (fresh
   * state, or the leader skip replaced it with the last-lap line). Drives
   * the `WHITE_LAST_LAP_MIN_GAP_MS` guard so a close follower's crossing
   * can't preempt the still-playing heads-up. Reset when the bit drops.
   */
  whiteRaisedAt: number;
  /**
   * The most laps any car has completed since the last GREEN rising edge
   * (issue #1773); `-1` when no count was readable. Kept as a maximum because
   * a car that blinks out of the world reads `-1` for a tick: a leader missing
   * on the tick the white rises would otherwise lower the baseline below, and
   * their return would pass for the start of the final lap.
   */
  mostLapsCompleted: number;
  /**
   * {@link mostLapsCompleted} when {@link whiteRaisedAt} was set (issue
   * #1773); `-1` when none was. A higher count at the player's crossing
   * means the leader has started the final lap, which is what lets a crossing
   * inside the gap set {@link playerFinalLapStarted}. Reset with the timestamp.
   */
  whiteRaisedMostLaps: number;
  /**
   * The `LapCompleted` value at which the flag diff resolved the race
   * checkered for the player at a crossing (issue #1278) — the deferred
   * resolution, or the #771 winner grace, where the bit lands just AFTER the
   * leader's crossing and the lap diff's crossing record alone would miss the
   * winner's finish. `null` until then; cleared with the rest of the state on
   * a session change.
   */
  checkeredTakenLap: number | null;
};

/** A {@link FlagsState} with nothing seen: the initial state, and the session-change reset. */
export function createFlagsState(): FlagsState {
  return {
    initialized: false,
    activeFlags: new Set(),
    lastYellowScope: null,
    lastAnyYellow: false,
    yellowClearPendingSince: null,
    yellowEpisodeFullCourse: false,
    furledPendingAt: 0,
    furledAnnounced: false,
    lastLapCompleted: null,
    lastCrossedAt: 0,
    checkeredPendingCross: false,
    whiteLastLapFired: false,
    playerFinalLapStarted: false,
    whiteRaisedAt: 0,
    mostLapsCompleted: -1,
    whiteRaisedMostLaps: -1,
    checkeredTakenLap: null,
  };
}

/**
 * The part of a {@link FlagsState} a replay glance keeps; everything else
 * re-seeds from the first live tick back.
 *
 * - The checkered deferral (issue #771): a checkered held for the player's
 *   crossing must survive a glance mid-deferral, or the callout is lost, since
 *   the re-seed sees the bit already set and never re-emits.
 * - The two-stage white (issue #772): a glance during the last lap must not
 *   replay the last-lap line (the latch) nor drop the heads-up gap guard (the
 *   timestamp, and the lap counts read with it, issue #1773).
 * - The sticky final-lap marker (issue #880): losing it would re-open the fuel
 *   family mid-final-lap.
 */
export function resetFlagsForReplay(slice: FlagsState): FlagsState {
  return {
    ...createFlagsState(),
    checkeredPendingCross: slice.checkeredPendingCross,
    lastCrossedAt: slice.lastCrossedAt,
    whiteLastLapFired: slice.whiteLastLapFired,
    playerFinalLapStarted: slice.playerFinalLapStarted,
    whiteRaisedAt: slice.whiteRaisedAt,
    mostLapsCompleted: slice.mostLapsCompleted,
    whiteRaisedMostLaps: slice.whiteRaisedMostLaps,
  };
}

/**
 * The laps-of-fuel-left callouts' state (issue #838; one slice since #1405
 * moved it under #1588's convention): the mid-lap sampling baselines, the
 * refuel tracker, the stint's announce floor and reassurance latch, and the
 * expired-clock confirmation count the leader's chequered prediction reads.
 * Written by `diffFuelLapsLeft`, and by the reassurance re-arm
 * `createFuelReassuranceRearm` builds over this slice and `handleTick` hands
 * to `diffFlags`, the one sanctioned cross-step writer (it writes
 * `raceCoveredAnnounced` only). Reset per session and at a disconnect with
 * the rest of the state; a replay glance keeps the part
 * {@link resetFuelCalloutBaselines} returns.
 *
 * The validated fuel lap history (issue #465) deliberately does NOT live
 * here: it is the instance-level `FuelLapTracker` (see `fuel-laps.ts`), so
 * replay/garage state wipes and session changes don't destroy it.
 */
export type FuelCalloutState = {
  /**
   * Previous-tick `LapDistPct`, for the rising 0.5-crossing sample trigger.
   * `null` until the first valid tick (seed silently). Re-seeds after a
   * replay/garage gap — the jump made the edge comparison meaningless.
   */
  lastDistPct: number | null;
  /**
   * The `Lap` of {@link lastDistPct}, `null` with it (issue #1702). A later
   * lap at or past the mark counts as a crossing, which only a gap the diff
   * did not see can produce (an unreadable session); an earlier one re-seeds.
   */
  lastDistLap: number | null;
  /**
   * `Lap` value of the last mid-lap sample, so a car rolling backwards and
   * forwards across the 0.5 mark can't sample the same lap twice. `-1` = none.
   */
  lastSampledLap: number;
  /**
   * Previous-tick `FuelLevel` for refuel detection (a debounced per-tick
   * increase re-arms the announced counts). Kept across a replay glance
   * ({@link resetFuelCalloutBaselines}) so a garage refuel — which happens
   * entirely inside replay-mode ticks — lands as one big positive delta on
   * the first live tick back and re-arms the stint.
   */
  lastFuelLevel: number | null;
  /**
   * Smallest count already announced this stint, or `null` when none has
   * been. A sample only emits when its count is strictly below this
   * (descending crossings only; multi-count drops speak just the current
   * count). Cleared by a refuel — the new stint re-arms every count.
   * Kept across a replay glance ({@link resetFuelCalloutBaselines}) so a
   * replay glance mid-race can't repeat a count; a genuine session change
   * still clears it.
   */
  lastAnnouncedCount: number | null;
  /**
   * True once the enough-fuel reassurance (`fuel.lapsLeft.raceCovered`,
   * issue #880) has been emitted for the current stint. Cleared by a refuel,
   * by any later REAL warning emission (a burn-rate spike arc speaks
   * warning → reassurance again once coverage recovers), and by a green that
   * re-opens the player's final lap (`diffFlags`, through the re-arm
   * `createFuelReassuranceRearm` builds). Kept across a replay glance
   * ({@link resetFuelCalloutBaselines}) alongside the announce floor so a
   * replay glance can't repeat the reassurance; a genuine session change
   * clears it.
   */
  raceCoveredAnnounced: boolean;
  /**
   * Consecutive ticks, up to and including the latest one the fuel diff saw,
   * on which the raw `SessionTimeRemain` read finite and ≤ 0 (issue #1405);
   * `0` on any other reading. The leader's chequered prediction treats the
   * clock as expired only once this reaches `CLOCK_EXPIRY_CONFIRM_TICKS`
   * (`leader-finish.ts`, about one second), against the mid-race blip of a
   * tick or two (#666). A count rather than a previous-tick boolean, so the
   * Telemetry Snapshot, read after the tick, sees the same confirmation the
   * diff acted on. Updated on every tick the diff sees, race or not. Not kept
   * across a replay glance and cleared by a session change: a stale count
   * must not confirm an expiry across either.
   */
  clockExpiredTicks: number;
};

/** A {@link FuelCalloutState} with nothing sampled or announced: the initial state, and the session-change reset. */
export function createFuelCalloutState(): FuelCalloutState {
  return {
    lastDistPct: null,
    lastDistLap: null,
    lastSampledLap: -1,
    lastFuelLevel: null,
    lastAnnouncedCount: null,
    raceCoveredAnnounced: false,
    clockExpiredTicks: 0,
  };
}

/**
 * The part of a {@link FuelCalloutState} a replay glance keeps (issue #838,
 * as #1405 moves it here from the translator's wipe): the previous fuel
 * level, the announce floor and the reassurance latch survive; the sampling
 * baselines and the expired-clock count come back fresh. A replay glance
 * mid-race must not re-announce a count already spoken this stint nor repeat
 * the reassurance, and the previous-fuel-level tracker must survive the
 * garage visit so the refuel that happened there (replay-mode ticks) lands as
 * one positive delta on the first live tick back and re-arms the stint. The
 * sampling baselines (`lastDistPct`, `lastDistLap`, `lastSampledLap`)
 * re-seed, because the position jump made their edges meaningless, and the
 * expired-clock count
 * starts again (issue #1405), because a stale count must not confirm an
 * expiry on the first live tick back.
 */
export function resetFuelCalloutBaselines(slice: FuelCalloutState): FuelCalloutState {
  return {
    ...createFuelCalloutState(),
    lastFuelLevel: slice.lastFuelLevel,
    lastAnnouncedCount: slice.lastAnnouncedCount,
    raceCoveredAnnounced: slice.raceCoveredAnnounced,
  };
}

/**
 * The current track's sectors (issue #1573), cached per track and session:
 * the sector start fractions `extractSectorStarts` reads from
 * `SplitTimeInfo.Sectors`, and the key they were resolved for. Written by the
 * translator's `resolveTrackSectorsCached` alone, once per live tick, in every
 * session type; `handleTick` hands its value to each diff that reads the
 * sectors (#1588), the one place any feature reads them. Reset per session, at
 * a disconnect and at the replay wipe with the rest of the state, like the
 * other track caches; the next live tick re-resolves it.
 */
export type TrackSectorsState = {
  /**
   * The `trackSessionKey` (`${TrackID}|${SessionNum}`) {@link starts} was
   * resolved for; `""` before the first resolution. A tick with another key
   * re-resolves.
   */
  key: string;
  /**
   * The sector start fractions of the lap, ordered by sector, the first at the
   * start/finish line (`0`); `null` while unresolved, or when the session info
   * has no sectors or its sectors fail `extractSectorStarts`' validation. A
   * null is retried every tick until {@link settled}, in case the first
   * session-info read lacked `SplitTimeInfo`.
   */
  starts: readonly number[] | null;
  /**
   * Whether {@link starts} is final for {@link key}: set once a parse ran
   * against session info whose `SplitTimeInfo.Sectors` was present (a list),
   * whatever it returned, so sectors that fail validation are parsed once per
   * key rather than on every tick of the session. `false` while the session
   * info has not carried the list yet, and reset with a new key.
   */
  settled: boolean;
};

/** A {@link TrackSectorsState} resolved for no track: the initial state. */
export function createTrackSectorsState(): TrackSectorsState {
  return { key: "", starts: null, settled: false };
}

/**
 * The corner-name callouts (issue #888, moved to a slice under #1588 in
 * #1573): the lead-point sweep `diffCornerName` runs over the track's corner
 * markers (`diff/lead-point-sweep.ts`), and the marker cache the translator's
 * `resolveCornerMarkersCached` keeps for it. `diffCornerName` resets the
 * sweep fields when a gate fails; the cache is the resolver's alone. Reset per
 * session and at a disconnect with the rest of the state, and wiped whole at a
 * replay glance: the next live tick re-resolves the markers and seeds a fresh
 * pass.
 */
export type CornerNameState = {
  /**
   * The furthest point the lead point (`LapDistPct` + speed-scaled lead
   * offset, folded into [0, 1)) has reached: reversing never fires and never
   * moves it back, so nothing is swept twice (`LeadPointSweep` in
   * `diff/lead-point-sweep.ts`). `null` until the first valid practice tick
   * seeds it silently; reset to `null` whenever the diff's gates fail so a
   * return to the track starts a fresh pass.
   */
  leadPrevPct: number | null;
  /**
   * Last tick's lead point: what a jump (tow, reset) is measured against,
   * one tick at a time (`LeadPointSweep`). `null` with `leadPrevPct`.
   */
  leadLastPct: number | null;
  /**
   * Marker indices (into {@link markers}) already announced or consumed this
   * lap. Cleared when the lead point wraps forward past S/F, on a forward
   * teleport re-anchor, and whenever the gates fail.
   */
  spoken: Set<number>;
  /**
   * The `trackSessionKey` (`${TrackID}|${SessionNum}`) {@link markers} was
   * resolved for; `""` before the first resolution. A tick with another key
   * re-resolves.
   */
  markersKey: string;
  /**
   * Resolved corner markers for the current track, `null` when not in the
   * dataset or not resolved yet (retried every tick while null).
   */
  markers: CornerMarker[] | null;
};

/** A {@link CornerNameState} with no pass under way and no markers resolved: the initial state. */
export function createCornerNameState(): CornerNameState {
  return { leadPrevPct: null, leadLastPct: null, spoken: new Set(), markersKey: "", markers: null };
}

/**
 * The sector-start calls (issue #1573): the lead-point sweep `diffSectorStart`
 * runs over the track's sector starts (`diff/lead-point-sweep.ts`), apart from
 * the corner names' own so each call keeps its own pass. Written by
 * `diffSectorStart` alone, which resets it when a gate fails. Reset per session
 * and at a disconnect with the rest of the state, and wiped whole at a replay
 * glance: the first live tick back seeds a fresh pass silently.
 */
export type SectorStartState = {
  /**
   * The furthest point the lead point (`LapDistPct` + speed-scaled lead
   * offset, folded into [0, 1)) has reached: reversing never fires and never
   * moves it back, so nothing is swept twice (`LeadPointSweep` in
   * `diff/lead-point-sweep.ts`). `null` until the first valid practice tick
   * seeds it silently; reset to `null` whenever the diff's gates fail.
   */
  leadPrevPct: number | null;
  /**
   * Last tick's lead point: what a jump (tow, reset) is measured against,
   * one tick at a time (`LeadPointSweep`). `null` with `leadPrevPct`.
   */
  leadLastPct: number | null;
  /**
   * Sector indices (0 is the sector that starts at the line) already
   * announced or consumed this lap. Cleared when the lead point wraps forward
   * past S/F, on a forward teleport re-anchor, and whenever the gates fail.
   */
  spoken: Set<number>;
};

/** A {@link SectorStartState} with no pass under way: the initial state. */
export function createSectorStartState(): SectorStartState {
  return { leadPrevPct: null, leadLastPct: null, spoken: new Set() };
}

/**
 * The pit limiter's on / off edge (issue #1272): the baseline
 * `diffLimiterToggle` publishes `carControl.limiterToggled` against, and the
 * window in which that baseline follows the bit without a word. Apart from the
 * other car-control toggles because the limiter left `diffToggles`' stall seed:
 * it publishes in the pit stall too, and is silenced instead during pit service
 * and around a tow or reset (`diff/limiter-toggle.ts` says why). Written by
 * `diffLimiterToggle` alone. Reset per session and at a disconnect with the rest
 * of the state, and wiped whole at a replay glance: the first live tick after it
 * re-seeds, so a limiter switched while the replay was up is never announced.
 */
export type LimiterToggleState = {
  /**
   * Whether {@link active} has been seeded. `false` until the first live tick,
   * which seeds silently: a limiter already on when the translator starts
   * listening is not an engagement it saw.
   */
  initialized: boolean;
  /** The last tick's `EngineWarnings.PitSpeedLimiter` bit: the baseline an edge is measured against. */
  active: boolean;
  /**
   * Whether the last tick was held: `PitstopActive` true, or the player's car
   * out of the world (`PlayerTrackSurface` `NotInWorld`). The tick that clears
   * a hold re-arms {@link settleUntil} from itself, so the tail covers that
   * tick whatever the tick spacing.
   */
  held: boolean;
  /**
   * Until when (ms, the tick clock) the baseline keeps following the bit
   * silently after a hold: `LIMITER_SERVICE_SETTLE_MS` past the tick that
   * cleared it. `0` before any hold.
   */
  settleUntil: number;
};

/** A {@link LimiterToggleState} not yet seeded and with no hold behind it: the initial state. */
export function createLimiterToggleState(): LimiterToggleState {
  return { initialized: false, active: false, held: false, settleUntil: 0 };
}

export type MaterialSample = {
  t: number; // timestamp (ms since epoch)
  material: number; // TrkSurf-like enum value
};

/** Per-service debounce tracker for single-bit pit-service toggles. */
export type ServiceDebounceState = {
  pendingAt: number; // 0 = stable; >0 = ms timestamp of most recent flip
  lastSeen: boolean; // most recent observed bit value
};

export type TranslatorState = {
  // ── Pit lane / stall ────────────────────────────────────────────────────
  pitLaneInitialized: boolean;
  lastOnPitRoad: boolean;
  lastInPitStall: boolean;
  /**
   * Pit-box count-in marks already spoken (or seeded as already-passed) during
   * the current pit-road visit (issue #600). The diff fires each
   * {@link PitBoxMark} at most once per visit; the set is cleared whenever the
   * car is not on pit road, so a second stop counts down again. On the first
   * valid tick of a visit the thresholds the car is already past are seeded
   * here so only marks still AHEAD can fire — true threshold-crossing semantics,
   * so entering pit road mid-band never speaks a just-passed number.
   */
  pitBoxMarksSpoken: Set<PitBoxMark>;
  /**
   * Whether the one-time entry seeding has run for the current pit-road visit
   * (issue #600). Reset to false when the car leaves pit road; set true after
   * the first tick with a resolvable box position seeds already-passed marks
   * into {@link pitBoxMarksSpoken}. Gated on valid data (not merely on
   * `OnPitRoad`) so a visit that starts before the session YAML is parsed still
   * seeds correctly on the first tick the box becomes known.
   */
  pitBoxEntrySeeded: boolean;

  // ── Corner-name callouts (issue #888) ────────────────────────────────────
  /**
   * The corner-name callouts' sweep and marker cache, one slice
   * ({@link CornerNameState}). Reset per session and at a disconnect; wiped
   * whole at a replay glance.
   */
  cornerName: CornerNameState;

  /**
   * Whether the current lap began at pit exit. Set true by `diffPitLane`
   * when emitting `pitLane.exited`; cleared by `diffLifecycle` when
   * emitting `lap.started`. Used by the qualifying lap-invalidation
   * snapshot (issue #567) to suppress the callout on the session out-lap
   * and any mid-session post-pit-exit lap — neither is a timed attempt.
   */
  lapStartedFromPits: boolean;

  // ── Track sectors (issue #1573) ─────────────────────────────────────────
  /**
   * The current track's sectors, one slice ({@link TrackSectorsState}).
   * Reset per session and at a disconnect; wiped whole at a replay glance,
   * like the other track caches, and re-resolved on the next live tick.
   */
  trackSectors: TrackSectorsState;
  /**
   * The sector-start calls' sweep, one slice ({@link SectorStartState}).
   * Reset per session and at a disconnect; wiped whole at a replay glance.
   */
  sectorStart: SectorStartState;

  // ── Flags ───────────────────────────────────────────────────────────────
  /**
   * The flag diff's state ({@link FlagsState}), one slice since #1773. Its
   * facts reach other diffs as values `handleTick` reads.
   */
  flags: FlagsState;

  // ── Full-course caution (issue #1127) ───────────────────────────────────
  /** Whether the caution diff has seeded its baselines. The first tick never emits. */
  cautionInitialized: boolean;
  /** Previous-tick pace-car track surface, for the deployed/off edges, and which pace car it was: another one's is no baseline. `null` until seeded. */
  cautionPaceCarSurface: { carIdx: number | null; surface: number } | null;
  /**
   * Where the current caution has got to. `"none"` when no full-course caution
   * is out. Deliberately NOT seeded from nothing on the diff's first tick — the
   * seed leaves a LIVE caution's phase alone so the value {@link TranslatorState}
   * carries through a replay wipe survives, and so a fresh connect reports only
   * the transitions it actually watched (a caution already static when the
   * plugin starts moves to `"caught"` on the next tick, silently). The seed does
   * EXPIRE a phase the flags contradict, so a caution that ended while the
   * driver glanced at the replay cannot survive as a latch into the tick where
   * `diffStartLights` reads it — see `diff/caution.ts`.
   *
   * Read ahead of `diffCaution` by three diffs. Two of them stand down
   * for the restart while it is anything but `"none"`: `diffStartLights`
   * suppresses `startLight.start-go.raised`, because a restart carries
   * `StartGo` exactly as a race start does and would otherwise borrow its
   * line; and `diffFlags` suppresses `flag.green.raised` on the green's rising
   * edge, because `caution.restarted` speaks for that green whether or not a
   * start bit came with it. Those readers are why the translator must run
   * `diffCaution` AFTER both — the green's rising edge ends the episode on the
   * very tick they judge it, so running it first would leave nothing for
   * either gate to see. The third is `diffLaps`, which latches
   * `lap.completed.wasCaution` from it on every tick (`lapCautionSeen`), and
   * so reads the phase the PREVIOUS tick settled — one tick late at each
   * edge.
   *
   * `diffGaps` reads it the other way round, and through the translator
   * rather than from here (issues #1285, #1171): it is handed
   * `cautionPhase !== "none"` as an argument AFTER `diffCaution` has run, so
   * what it sees is the phase this tick settled. While that holds it emits no
   * `gap.*` event and keeps its callout bookkeeping and lap history at rest,
   * and it marks the lap of running after it (`gapRestartMark`).
   */
  cautionPhase: CautionPhase;
  /**
   * When (`now`, ms) the last `caution.restarted` was emitted, or `null` when
   * none has been this state's lifetime. Read by `diffStartLights`, which
   * suppresses `startLight.start-go.raised` for `RESTART_GO_GRACE_MS` after
   * it: the phase alone covers a `StartGo` that rises ON the restart tick
   * (the measured ordering), but a `StartGo` trailing the green by a tick
   * finds the phase already `"none"` and would re-speak the restart as a race
   * start. Not preserved across a replay wipe — no tick runs during the
   * replay, and the first tick back re-seeds every edge.
   */
  cautionRestartedAt: number | null;
  /** Previous-tick `SessionFlags`, for the caution edges. */
  cautionLastFlags: number;
  /**
   * Previous-tick `CarIdxLapCompleted` for the race leader, for crossing
   * detection. `null` until seeded.
   *
   * It is a HIGH-WATER baseline rather than a plain previous value, which is
   * what lets the pickup consume the crossing it landed on: at the pickup the
   * value is moved one past the leader's PRE-pickup lap, so the increment that
   * arrives about half a second later (the static flag precedes it — measured
   * at both pickups) is not reported as an extra lap. Reading the pre-pickup
   * lap rather than the current one is strictly the better of the two — equal
   * on the measured ordering, and still exact if the counter were ever scored
   * on the same tick as the flag — but it is not ordering-proof: a counter
   * scored on an EARLIER tick than the flag would cost the next genuine
   * crossing too.
   *
   * Never lowered, so a leader swap to a car with fewer laps scored goes quiet
   * rather than manufacturing an extra lap. That swap is not hypothetical: the
   * double-file re-form at one to go changes which car holds each row, twice in
   * the committed fixture, both times between cars whose lap counts agree. What
   * remains unobserved is a reorder from PITTING under caution (see
   * `diff/caution.ts`).
   */
  cautionLeaderLapCompleted: number | null;
  /**
   * The car the player was last told to follow in the caution lineup, so a
   * change of it can be reported. `null` means "not known during this episode"
   * rather than "nobody": the first lineup an episode produces SEEDS this
   * silently, and the phase returning to `"none"` clears it again — so every
   * caution reports its own changes, and none of them reports its start as one.
   *
   * Pointedly NOT preserved across a replay wipe, unlike `cautionPhase`. It is
   * re-derived from the very next tick's pace arrays, so carrying a
   * replay-timeline value across would at best be overwritten immediately and
   * at worst announce a change between two different timelines' lineups.
   */
  cautionFollowCarIdx: number | null;
  /**
   * Previous-tick player `LapDistPct`, for the one-to-green lap's checkpoint
   * (`caution.lastLapCheckpoint`: the first upward crossing of
   * `LAST_LAP_CHECKPOINT_PCT` after `caution.oneLapToGreen`). `null` until
   * seeded, and a tick whose value cannot be read keeps the last one rather
   * than writing `null` — a gap is not a reading (the pace-car surface rule).
   *
   * Re-seeds after a replay wipe, like every other baseline here: a
   * replay-timeline lap distance says nothing about where the live car is.
   */
  cautionLastLapDistPct: number | null;
  /**
   * Whether the one-to-green lap's checkpoint is still owed. Armed by
   * `caution.oneLapToGreen`, disarmed by the checkpoint firing and by the
   * phase leaving `"one-to-go"` — so a one-to-go withdrawn and later re-raised
   * (the F2 path) re-arms for the new final lap, and a green that arrives
   * before the checkpoint leaves nothing to fire.
   *
   * PRESERVED across a replay wipe, with `cautionPhase` and for the same
   * reason: a glance at the replay on the last caution lap must neither lose
   * the position call (had it not fired yet) nor repeat it (had it).
   */
  cautionCheckpointArmed: boolean;
  /**
   * The current caution's id (issue #1286), `null` while the phase is
   * `"none"`. Taken from a module-level counter in `diff/caution.ts` that no
   * state reset touches, so an id a consumer remembers from one caution — or
   * one session — can never match a later one.
   *
   * PRESERVED across a replay wipe, with `cautionPhase`: it lives and dies
   * with the phase, and a glance at the replay is the same caution still out.
   */
  cautionEpisodeId: number | null;
  /**
   * The first readable non-null follow car of the current caution (issue
   * #1286) — the lineup `diffLineup` seeds silently rather than reporting.
   * Unlike {@link cautionFollowCarIdx} it is never overwritten by a change, and
   * it clears only with the phase. PRESERVED across a replay wipe for the same
   * reason as {@link cautionEpisodeId}.
   */
  cautionFirstFollowCarIdx: number | null;

  // ── Caution catch-up (issue #1168) ──────────────────────────────────────
  /**
   * The drive-round latch: the player, sent round to the tail under a pace
   * flag (`WavedAround` / `FreePass` / `EndOfLine`), HAS TAKEN HIS SLOT. Set
   * by `diffCatchUp` the first tick the gap to the car ahead of him reads
   * below `CATCH_UP_CLEAR_MULTIPLE` with a flag still set, in any caution
   * phase; from then on he is an ordinary car in the lineup and a later
   * drop-back gets the ordinary call. The flag itself cannot say this — it
   * stays set after joining. Clears with the caution phase.
   *
   * PRESERVED across a replay wipe, with `cautionPhase`: a glance must not
   * lift a suppression the live car is still under, nor re-impose one it has
   * already settled.
   */
  cautionProcedureJoined: boolean;
  /**
   * What the drive-round latch has OBSERVED of a flagged player who has not
   * joined yet, since one reading under the clear multiple cannot say he has
   * (`trackDriveRound` in `diff/caution.ts`): whether he has been seen away
   * from his slot — at the raise multiple or ahead of it — after which the
   * first reading under the clear multiple is him arriving.
   *
   * Not preserved across a replay wipe, with the three fields below. Wiped
   * mid-drive-round it is simply observed again on the first tick back; wiped
   * after he arrived, the in-place clock joins him one settle window later.
   */
  cautionProcedureAwaySeen: boolean;
  /** The car a flagged, unjoined player has been in place behind — the in-place clock is for ONE car. */
  cautionProcedureInPlaceCarIdx: number | null;
  /** When (`now`, ms) he was first read under the clear multiple behind that car, continuously since. */
  cautionProcedureInPlaceSince: number | null;
  /** When that was last confirmed, so a stretch with no reading does not count as continuous. */
  cautionProcedureInPlaceSeenAt: number | null;
  /**
   * When (`now`, ms) the phase first read `"caught"` in this caution — the
   * start of the settle window (`CATCH_UP_SETTLE_MS`) in which no gap is
   * judged. `null` while the caution waves and while none is out.
   *
   * PRESERVED across a replay wipe, with `cautionPhase`, whose property it is:
   * wiped, the first tick back would start a fresh settle window on a field
   * that settled long ago, and an open gap would wait ten seconds for nothing.
   */
  cautionCaughtAt: number | null;
  /**
   * The player's `OnPitRoad` at the catch-up diff's previous reading, for the
   * pit-exit edge. `null` until the diff has read it once, so a seed is never
   * an exit. Followed on every tick, caution or not.
   *
   * PRESERVED across a replay wipe, with the three fields below: the pit stop
   * is the live car's, and a glance at the replay from the stall — or one
   * after the pit-exit call — must not turn the stop into an ordinary
   * drop-back (no grace, the ahead-of-slot rule back in force, reminders) nor
   * hand out a second pit-exit call. A session change clears all four with
   * the rest of the state, and the end of the caution clears the pit-exit
   * episode with the phase.
   */
  cautionCatchUpLastOnPitRoad: boolean | null;
  /**
   * When (`now`, ms) the player's current stay on pit road began, `null` off
   * it. An exit opens a pit-exit episode only after a stay of at least a
   * dwell: a tick on the pit lane's edge is not a stop. A stay the diff first
   * met already under way — no earlier reading at all — is backdated by a
   * dwell, so it counts whenever the exit comes. PRESERVED across a replay
   * wipe.
   */
  cautionCatchUpPitRoadSince: number | null;
  /**
   * When (`now`, ms) the player last left pit road under this caution, while
   * the PIT-EXIT EPISODE that opened runs: nothing is judged for
   * `CATCH_UP_PIT_EXIT_GRACE_MS` after it, the ahead-of-slot rule is waived,
   * and the episode makes one call and no reminders. `null` once he has
   * caught the field or the caution is over; a later stop replaces it.
   * PRESERVED across a replay wipe.
   */
  cautionCatchUpPitExitAt: number | null;
  /** The running pit-exit episode has made its one call. PRESERVED across a replay wipe, or a glance would buy a second. */
  cautionCatchUpPitExitCalled: boolean;
  /**
   * The car the running catch-up episode is about: set when its dwell starts,
   * `null` while no episode runs. A different car ahead only SUSPENDS the
   * episode; it becomes that car's once the change has held for a dwell.
   */
  cautionCatchUpFollowCarIdx: number | null;
  /**
   * When (`now`, ms) the ratio last rose to the raise multiple and has stayed
   * there since — the dwell (`CATCH_UP_DWELL_MS`). `null` while it is below.
   */
  cautionCatchUpRaisedSince: number | null;
  /**
   * When a reading at the raise multiple last confirmed that dwell. A dwell is
   * continuous: once this is older than `CATCH_UP_UNJUDGED_TOLERANCE_MS` the
   * next reading starts it again.
   */
  cautionCatchUpRaisedSeenAt: number | null;
  /**
   * When (`now`, ms) the running episode was first disturbed — a soft block,
   * or a different car ahead — and has been continuously since: the SUSPENSE.
   * Nothing is emitted while it runs and the episode's clocks and count are
   * kept; it ends the episode only after `CATCH_UP_DWELL_MS`, and is cleared
   * when the original car and liveness return. `null` when undisturbed.
   */
  cautionCatchUpSuspendedSince: number | null;
  /** When a disturbed tick last confirmed the suspense, for the same continuity rule as the dwell. */
  cautionCatchUpSuspendedSeenAt: number | null;
  /** The other car ahead during a suspense, whose own dwell is counted meanwhile. */
  cautionCatchUpCandidateCarIdx: number | null;
  /** That car's dwell: when the gap to it rose to the raise multiple, continuously since. */
  cautionCatchUpCandidateRaisedSince: number | null;
  /** When that car's reading was last taken. */
  cautionCatchUpCandidateSeenAt: number | null;
  /** The gap is open: `caution.gapOpened` has fired and the ratio has not fallen below the clear multiple since. */
  cautionCatchUpOpen: boolean;
  /**
   * When (`now`, ms) the open gap was last called — or last came due for a
   * reminder and was judged, spoken or not. The next reminder is counted from
   * here, never from a missed due time (the #951 rule).
   */
  cautionCatchUpLastCallAt: number | null;
  /** The gap, in metres, at that moment: what "is he closing" is measured from. */
  cautionCatchUpLastCallGapMeters: number | null;
  /** How many reminders the open gap has produced, against `CATCH_UP_MAX_REMINDERS`. */
  cautionCatchUpReminders: number;
  //
  // Everything from `cautionCatchUpFollowCarIdx` down is the ORDINARY episode
  // and is pointedly NOT preserved across a replay wipe: the machine is
  // level-armed, so it re-derives an open gap within one dwell of the first
  // live tick back. The cost is accepted, and it is exactly this: a driver
  // who had already heard the first call, and up to both reminders, for a gap
  // hears a fresh first call for it after a glance, and may be reminded
  // again. What a glance does NOT cost is anything of a pit stop — the four
  // fields above it ride through — or the drive-round latch.

  // ── Rolling-start pace laps (issue #657) ────────────────────────────────
  /**
   * Whether the pace-lap diff has seeded its baseline on the first tick. Seeds
   * `lastTickInParadeLaps` without arming so connecting mid-parade never
   * synthesizes a "one pace lap to go" (same caveat as the gantry bits).
   */
  paceLapInitialized: boolean;
  /** Previous-tick `SessionState === ParadeLaps`, for entry-edge detection. */
  lastTickInParadeLaps: boolean;
  /**
   * Whether the diff is armed for the current rolling formation — set on a
   * genuine `*→ParadeLaps` entry transition, cleared on any non-ParadeLaps tick.
   * Only an armed diff accumulates distance and can fire.
   */
  paceLapArmed: boolean;
  /**
   * Forward lap-distance accrued since entering ParadeLaps (laps, can exceed 1).
   * The grid-release S/F crossing sits at ~0 accrued; the first-pace-lap
   * completion crossing sits at ~1 — the `>= 0.5` fire guard separates them.
   */
  paceLapAccrued: number;
  /** Previous-tick lap-distance of the tracked car, for the per-tick forward-distance delta. */
  paceLapLastDistPct: number;
  /**
   * `CarIdx` of the car whose S/F crossings the pace-lap diff is tracking
   * THIS tick (issue #773): the PACE CAR whenever its telemetry is usable,
   * `null` to track the player's own `LapDistPct` instead. The pace car
   * crosses S/F — committing the field to another pace lap — before the
   * player does, so the cue keys on its crossing whenever possible; a
   * telemetry blip or a pit-lane peel-off flips to the player (with a
   * baseline re-anchor) and flips back when the pace car's data returns.
   */
  paceLapSourceCarIdx: number | null;
  /**
   * The pace car's `CarIdx` as resolved from session YAML at the formation's
   * entry edge (issue #773), `null` when unresolvable; at a start behind
   * several, the player's own as soon as it is known (#2074). Kept separate from
   * `paceLapSourceCarIdx` so a mid-parade downgrade to the player can
   * re-acquire the pace car when its telemetry returns valid.
   */
  paceLapPaceCarIdx: number | null;
  /**
   * Once-per-formation latch for `flag.one-pace-lap-to-go.raised`. Set when the
   * cue fires; cleared (with the rest of the pace-lap state) on any
   * non-ParadeLaps tick, so the next session's formation re-arms cleanly.
   * Behind several pace cars the formation runs on through `Racing`, and so
   * does the latch (#2074).
   */
  onePaceLapToGoFired: boolean;

  // ── Rolling-start field-rolling detection (issue #660) ──────────────────
  /** Whether the rolling-start diff has seeded its baseline on the first tick (seeds without firing). */
  rollingStartInitialized: boolean;
  /** Previous tick's `SessionState === ParadeLaps`, for ParadeLaps entry-edge detection. */
  lastInParadeLaps: boolean;

  // ── Rolling-start formation (issue #1167) ───────────────────────────────
  /**
   * The running rolling-start formation's id, `null` while none runs — the
   * whole of "is a formation running" (`getRollingStartFormation()`, and
   * `isRollingStartFormation()` is that not being `null`). Opened on the
   * `ParadeLaps` entry edge of a rolling start, or adopted silently when the
   * rolling-start diff's first tick finds one running; closed when the session
   * leaves `ParadeLaps` or `GreenHeld` or `Green` is set. Behind several pace
   * cars it runs on through `Racing` until the green is held for the player's
   * class or his own green shows (#2074). Taken from a
   * module-level counter in `diff/rolling-start.ts` that no state reset
   * touches, so an id a consumer remembers from one formation can never match
   * a later one.
   *
   * PRESERVED across a replay wipe, as {@link cautionEpisodeId} is: a glance at
   * the replay is the same formation still running, and a consumer that keys
   * the car it last named on the id must not see a new one. The first tick
   * back closes it if the formation ended meanwhile.
   */
  rollingStartFormationId: number | null;
  /**
   * The first readable non-null follow car of the running formation — the
   * lineup the diff seeds silently rather than reporting. Never overwritten by
   * a change; it clears only with the formation. PRESERVED across a replay
   * wipe with {@link rollingStartFormationId}.
   */
  rollingStartFirstFollowCarIdx: number | null;
  /**
   * The car the player was last seen forming up behind, so a change of it can
   * be reported (`rollingStart.lineup.changed`). `null` means "not known in
   * this formation" rather than "nobody": the first lineup a formation reads
   * SEEDS it silently, and the formation ending clears it.
   *
   * Pointedly NOT preserved across a replay wipe, unlike the two fields above
   * and for {@link cautionFollowCarIdx}'s reason: it is re-read from the very
   * next tick's pace arrays, and a change the driver missed while looking at
   * the replay costs one call, where a change announced between two
   * timelines' lineups would be worse.
   */
  rollingStartFollowCarIdx: number | null;

  // ── Start behind several pace cars (issue #2074) ─────────────────────────
  /** See {@link StartPaceCarState}. Kept across a replay glance by `resetStartPaceCarForReplay`. */
  startPaceCar: StartPaceCarState;

  // ── Pit window open/closed (issue #655) ─────────────────────────────────
  /**
   * Whether the pit-window diff has seeded its baseline on the first tick.
   * Seeds `lastPitsOpen` without firing so connecting mid-session (when
   * `PitsOpen` is already at some value) never blurts a phantom open/closed.
   */
  pitsOpenInitialized: boolean;
  /** Previous-tick `PitsOpen`, for boolean transition detection. */
  lastPitsOpen: boolean;

  // ── Start lights (issue #480) ───────────────────────────────────────────
  /**
   * Whether the start-light diff has seeded its baselines on the first tick
   * (mirrors `FlagsState.initialized`). Seeds `lastStartLightBits` without
   * firing so connecting mid-grid doesn't synthesize start-light callouts.
   */
  startLightInitialized: boolean;
  /**
   * Previous-tick value of the two edge-detected gantry bits (`StartReady |
   * StartGo`) masked out of `SessionFlags`. Drives the rising-edge gantry
   * emissions (issue #673 — the heads-up line fires on Ready; nothing is
   * emitted for `StartSet`).
   */
  lastStartLightBits: number;
  /**
   * Highest eligible countdown threshold for the current standing pre-start
   * window — seeded from `SessionTimeRemain` on the first in-window tick.
   * `null` when not in a window. Only thresholds `<= ceiling` are eligible to
   * fire, so a window that starts mid-countdown (e.g. AI-compressed to ~4 s)
   * never speaks a number it already missed.
   */
  startCountdownCeiling: number | null;
  /**
   * Countdown thresholds already fired (or marked fired) during the current
   * standing pre-start window. Cleared on window exit so a re-grid counts
   * down again.
   */
  startCountdownFired: Set<number>;
  /**
   * Whether the countdown diff has consumed its first IN-WINDOW tick as a
   * silent observation (issue #829 — the countdown runs pre-guard and owns
   * its own seed, mirroring every diff's seed-silently convention). The
   * window-entry `SessionTimeRemain` can be a scheduled value an AI session
   * collapses right after (capture 2056: 262 s → 1.02 s), so the ceiling
   * anchors from the second in-window observation on; out-of-window ticks
   * never consume it. Once per state lifetime — deliberately NOT reset on
   * window exit, so the #666 blip semantics stay unchanged. Preserved across
   * `wipeStateForReplay` with the rest of the countdown cluster.
   */
  startCountdownObserved: boolean;

  // ── Toggles (pit service, car control) ──────────────────────────────────
  toggleStateInitialized: boolean;
  lastPitSvFlags: number; // For tire & pit-service bits this is the BASELINE (last emitted), not "previous tick".
  lastPitSvCompound: number;
  lastP2PActive: boolean;
  lastDrsActive: boolean;
  // Pit-service debounce — coalesce iRacing's multi-tick transitions and
  // the user's rapid intent oscillations (e.g. accidental tap-tap on a
  // button). Each service tracks its own last-seen value and the
  // timestamp of the most recent flip; an event emits only after the bit
  // has been stable for the debounce window.
  fuelDebounce: ServiceDebounceState;
  windshieldDebounce: ServiceDebounceState;
  fastRepairDebounce: ServiceDebounceState;
  // Auto-fuel (issue #474) — `dpFuelAutoFillActive` is a state rather than a
  // bit in `PitSvFlags`, so its last announced value needs a baseline of its
  // own; the debounce beside it is the same model as the pit-service ones and
  // shares their window (see `diff/toggles.ts`).
  autoFuelBaseline: boolean; // BASELINE (last announced / seeded), not "previous tick"
  autoFuelDebounce: ServiceDebounceState;
  /**
   * A settled auto-fuel switch waiting for the fuel request to be stable
   * before it is announced — the settled `on` value, or `null` when nothing
   * is held (issue #474).
   *
   * The switch event carries the fuel request the change leaves behind, so it
   * must not be spoken while a fuel flip is still inside its own debounce
   * window: the request would be read at its OLD value and the engineer would
   * state the opposite of the plan, with nothing afterwards to correct it —
   * the flip itself is silent once auto-fuel is armed. Held until the fuel
   * debounce settles or is cancelled, whichever comes first, then announced
   * with whatever the request finally says.
   */
  autoFuelSwitchHeld: boolean | null;
  // Tire debounce — same model but over a 4-bit set rather than a single bit.
  lastSeenTireFlags: number; // most recent observed tire bits (any tick)
  lastTireChangeAt: number; // 0 = stable; >0 = ms timestamp of most recent tire flag flip

  // ── Pit limiter on / off (issue #1272) ─────────────────────────────────
  /**
   * The limiter's toggle baseline and its service / tow settle window, one
   * slice ({@link LimiterToggleState}). Reset per session and at a disconnect;
   * wiped whole at a replay glance.
   */
  limiterToggle: LimiterToggleState;

  // ── Pit-service readback (issue #476) ──────────────────────────────────
  pitReadbackInitialized: boolean;
  pitReadbackPrevOnPitRoad: boolean;
  pitReadbackExitFireAt: number; // 0 = none scheduled; >0 = ms timestamp to emit at
  /**
   * Pit-action confirmation cooldown. While `now < pitActionCooldownUntil`,
   * per-toggle confirmation scenarios stay silent. Set on `pitLane.exited`
   * (matches the readback exit delay so pit-actions don't blurt over the
   * pending "to confirm" beat) and on pre-start transitions (so iRacing's
   * grid-load pit-flag seeding doesn't fire phantom callouts).
   */
  pitActionCooldownUntil: number;
  /**
   * Pre-start auto-readback. Set on the pre-start enter transition and
   * fires once `now >= pitReadbackPreStartFireAt`. The snapshot is
   * built fresh from current telemetry at fire time so any toggle the
   * user makes during the muted-pit-actions window is reflected in
   * the recap (otherwise the user could change fuel/tires on the grid
   * and still hear a stale plan from grid entry).
   */
  pitReadbackPreStartFireAt: number;
  /**
   * Tracks the iRacing pre-start state (`PaceMode === SingleFileStart |
   * DoubleFileStart` AND `SessionState === ParadeLaps | Warmup |
   * GetInCar`) for edge detection. Reference: `ir_isPreStart()` in the
   * iRacing pit-board project.
   */
  lastTickInPreStart: boolean;

  // ── How the car reached its stall (issues #1108, #254) ─────────────────
  /** How the car reached its stall ({@link StallVisitState}): `updateStallVisit`'s own, `diff/stall-visit.ts`. */
  stallVisit: StallVisitState;

  // ── What a pit stop did (issue #1883) ──────────────────────────────────
  /** What the pit stop under way has done ({@link PitStopSummaryState}): `diffPitStopSummary`'s own, `diff/pit-stop-summary.ts`. */
  pitStopSummary: PitStopSummaryState;

  // ── Tire wear of a stop (issue #1108) ──────────────────────────────────
  /**
   * The report read at `pitStall.departed`, waiting for the exit readback that
   * publishes it. Dropped on `pitLane.approaching` — the one event on which
   * `diffPitReadback` cancels that exit fire — so the two share a lifecycle: a
   * report whose fire was cancelled cannot ride out on a later drive-through,
   * and one whose fire is merely re-armed (an `OnPitRoad` flicker at pit exit)
   * still follows it.
   */
  tireWearReport: TireWearReport | null;

  // ── Tire temperatures of the last stop (issue #254) ────────────────────
  /**
   * The twelve carcass temperatures as of the last time the car came in from a
   * run: taken once, on the tick that finds them refreshed while the car
   * stands in its box (a stop, a tow or a reset) or the driver has left the
   * car (`diff/tire-temps.ts`). `null` until the first one. Unlike nearly
   * everything else in this struct it OUTLIVES a replay visit and a session
   * change — both wipes in `translator.ts` carry it over, because the garage
   * is where a driver tuning pressures and camber reads it — and is cleared by
   * a disconnect and by a saved replay. Read via `getLastStopTireTemps()`.
   */
  lastStopTireTemps: LastStopTireTemps | null;
  /**
   * The run a reading is taken from: the twelve values (the sim's order,
   * L / M / R per corner) as last seen while the car was driving on the
   * circuit, which a stop, a tow, a reset or leaving the car is measured
   * against to tell that the sim refreshed them. `null` when there is no run
   * to read: before the car has driven on the circuit, once a reading is taken
   * and once the driver has left the car — and within a run while the values
   * cannot be trusted, when there is nothing to measure against. It rides
   * through a session change with the reading, so a run a session change ends
   * is still read, and the replay wipe drops it.
   */
  tireTempsOnCircuit: readonly number[] | null;

  // ── Track wetness (issue #526) ──────────────────────────────────────────
  // Tracks `TelemetryData.TrackWetness` across ticks so the diff can emit one
  // `track.wetness.changed` per real state transition. Seeded silently on
  // first tick; transitions involving Unknown are suppressed by the diff.
  trackWetnessInitialized: boolean;
  lastTrackWetness: TrackWetness;

  // ── Pit-service status (issue #479) ─────────────────────────────────────
  // Tracks PlayerCarPitSvStatus across ticks so the diff can emit one event
  // per transition. Seeded silently on first tick / off-track so the engineer
  // stays silent on connect / garage returns — but deliberately NOT in the pit
  // stall, where every status callout happens (see the diff's header).
  // Closing transitions (* → None) are suppressed in the diff itself, not via
  // baseline juggling.
  pitStatusInitialized: boolean;
  lastPitSvStatus: number; // PitSvStatus enum value
  // Positioning-error repeat cadence (issue #951). `pitStatusRepeatDueAt` is
  // the timestamp the next `pitService.positioningRepeat` may fire (0 =
  // disarmed — the latched status isn't a positioning error). `pitStatusRestSince`
  // is when the car was last observed to come to rest (0 = currently moving),
  // which gates the repeat so the engineer stays quiet while the driver is
  // already correcting.
  pitStatusRepeatDueAt: number;
  pitStatusRestSince: number;
  // Empty-stop pulse (issue #1180): the previous tick's `PitstopActive`
  // (missing reads as false), and when the current pulse rose, so the diff can
  // tell an empty stop's two-to-four-frame pulse from a real stop's
  // service-long one and emit `pitService.stopEmpty` on its fall.
  // `pitstopActiveSince` is 0 while the flag is down, or up since a seed
  // (start unknown, so never the short pulse).
  lastPitstopActive: boolean;
  pitstopActiveSince: number;

  // ── Pit limiter warnings ────────────────────────────────────────────────
  limiterInitialized: boolean;
  lastOnPitRoadForLimiter: boolean;
  lastLimiterOnPitRoad: boolean;
  speedingWarnedAt: number;

  /**
   * True between `pitSpeeding.started` and `pitSpeeding.ended` (issue #912).
   *
   * Deliberately the ONLY field this diff owns, and deliberately WITHOUT a
   * `pitSpeedingInitialized` seed flag. The cue is a repeating callout, so it
   * must be driven by current state rather than by an edge (the #951 rule):
   * `false` is the correct baseline on a fresh state, which makes the first
   * tick observing the condition a real start edge. Connecting, reconnecting
   * or restarting the plugin mid-offence therefore starts the cue instead of
   * silently seeding past it.
   *
   * Adding a seed flag here would reintroduce #951's bug — every re-seed path
   * (deck-host auto-update restart, SDK reconnect, a one-tick `IsOnTrack:
   * false` blip, the replay flip) is reachable while a car is on pit road.
   */
  pitSpeedingActive: boolean;

  /**
   * When the speed first fell to or under the pit limit during the in-flight
   * episode, or `0` when not tracking (issue #1059). Drives the held speed
   * exit in `diffPitSpeeding`: the episode ends only once the car has been at
   * or under the limit for `PIT_SPEEDING_END_HOLD_MS`, and a tick back over
   * the limit resets this to `0` so the hold restarts.
   *
   * Meaningless while `pitSpeedingActive` is false, and cleared alongside it in
   * both places that end an episode. Only the diff's own clear is load-bearing:
   * `publishActiveStateTeardown`'s is belt-and-braces, since all three of its
   * callers rebuild the state through `createInitialState()` immediately after.
   * It is kept so the pairing lives at every site that ends an episode — a
   * future teardown that does NOT rebuild the state would otherwise leave a
   * stale value here and silently shorten the next episode's hold.
   */
  pitSpeedingUnderLimitSince: number;

  // ── Incidents / off-track ───────────────────────────────────────────────
  /** The open incident burst, its chain and the off-track excursion ({@link IncidentsState}): `diffIncidents`' own, `diff/incidents.ts`. */
  incidents: IncidentsState;

  // ── Damage (issue #489) ─────────────────────────────────────────────────
  // Rising-edge detection for `EngineWarnings & (MandRepNeeded | OptRepNeeded)`
  // with a debounce window. The baseline is the last *emitted* state — once
  // damage has been announced, we hold that baseline until the bits clear so
  // sustained damage doesn't re-fire. Clear → damage cycles re-fire because
  // the baseline drops back to false on the falling edge (no event emitted).
  damageInitialized: boolean;
  damageBaseline: boolean; // true = damage announced and held
  damagePendingAt: number; // 0 = stable; >0 = ms timestamp of most recent flip
  damagePendingValue: boolean; // value the pending flip is moving toward
  // The settled rising edge is HELD behind an incident burst (#1211) so the
  // incident line plays before the damage line. `damageHeldAt` is the settle
  // timestamp (0 = nothing held); `damageHeldSawBurst` records that a burst
  // was open at the settle or opened since, so the emit goes out on the tick
  // that burst flushes rather than waiting for the grace.
  damageHeldAt: number;
  damageHeldSawBurst: boolean;

  // ── Overtakes (issue #574) ──────────────────────────────────────────────
  /** See {@link OvertakesState}. Wiped with the rest of the state on a replay glance. */
  overtakes: OvertakesState;

  // ── Pit-cycle gains (issue #943) ────────────────────────────────────────
  /** See {@link PitCycleState}. Wiped with the rest of the state on a replay glance. */
  pitCycle: PitCycleState;

  // ── Track length (issue #574) ───────────────────────────────────────────
  /** See {@link TrackLengthState}. Wiped with the rest of the state on a replay glance. */
  trackLength: TrackLengthState;

  // ── Car progress (issue #1572) ──────────────────────────────────────────
  /** See {@link CarProgressState}. Wiped with the rest of the state on a replay glance. */
  carProgress: CarProgressState;

  // ── Start grid (issue #1758) ────────────────────────────────────────────
  /** See {@link StartGridState}. Wiped with the rest of the state on a replay glance. */
  startGrid: StartGridState;

  // ── Start settled (issue #1924) ─────────────────────────────────────────
  /** See {@link StartSettledState}. Wiped with the rest of the state on a replay glance. */
  startSettled: StartSettledState;

  // ── Race distance (issue #1974) ─────────────────────────────────────────
  /** See {@link RaceDistanceState}. Kept across a replay glance ({@link resetRaceDistanceForReplay}). */
  raceDistance: RaceDistanceState;

  // ── Pit-stop position (issue #1756) ─────────────────────────────────────
  /** See {@link PitStopPositionState}. Kept across a replay stretch by `resetPitStopPositionForReplay`. */
  pitStopPosition: PitStopPositionState;
  // ── Player's pit approach (issue #1728) ─────────────────────────────────
  /** See {@link PitApproachState}. Wiped with the rest of the state on a replay glance, so it re-seeds. */
  pitApproach: PitApproachState;

  // ── Car pit places (issue #1926) ────────────────────────────────────────
  /** See {@link CarPitPlaceState}. Wiped with the rest of the state on a replay glance, so it re-seeds. */
  carPitPlace: CarPitPlaceState;

  // ── Replay progress (issue #1682) ───────────────────────────────────────
  /**
   * See {@link LineProgressState}. Written on replay frames only, and wiped
   * with the rest of the state at both replay edges.
   */
  replayProgress: LineProgressState;

  // ── Live progress (issue #1742) ─────────────────────────────────────────
  /**
   * See {@link LineProgressState}. Written on every live tick, by the first
   * step of the live batch, and wiped with the rest of the state at both
   * replay edges, so a live run never bridges a replay stretch.
   */
  liveProgress: LineProgressState;

  // ── Sector times (issue #1572) ──────────────────────────────────────────
  /**
   * See {@link SectorTimesState}. A replay glance keeps its completed laps
   * ({@link resetSectorTimesForReplay}).
   */
  sectorTimes: SectorTimesState;

  // ── Gaps (issue #933) ───────────────────────────────────────────────────
  /** Cached class-neighbor car indices from the last tick (−1 = none). */
  gapAheadIdx: number;
  gapBehindIdx: number;
  /** Live gap snapshots `getLiveGaps()` reads; null = not computable this tick. */
  gapLiveAhead: GapNeighborState | null;
  gapLiveBehind: GapNeighborState | null;
  /**
   * Display-trend rate chain (issue #933 follow-up), DISPLAY ONLY: the gap is
   * sampled at every 2% of player progress; adjacent-sample deltas (a couple
   * of seconds apart, where track-position noise is negligible) feed an
   * exponential moving average of the gap rate in seconds-per-lap. The key
   * color classifies that smoothed rate, so it goes live ~0.1 lap after any
   * reset instead of needing a full same-spot lap of history. It is a
   * within-lap (sector-scale) rate, so the callouts never read it — they use
   * the lap-over-lap rate below (issue #1285). Reset on neighbor identity
   * change and across any sampling break (pit visits, data gaps).
   */
  gapLastCheckpointAhead: { progress: number; gapSeconds: number } | null;
  gapLastCheckpointBehind: { progress: number; gapSeconds: number } | null;
  /** Smoothed display gap rate (s/lap; negative = closing). Null until seeded. Display only. */
  gapRateEmaAhead: number | null;
  gapRateEmaBehind: number | null;
  /** Consecutive rate samples in the current chain (gates the display classification). */
  gapRateSamplesAhead: number;
  gapRateSamplesBehind: number;
  /**
   * Lap history for the callouts' lap-scale rate (issue #1285): the side's
   * checkpoint readings `{ progress, gapSeconds }` (player progress, the same
   * 2% cadence as the display chain), ascending, pruned to a little over one
   * lap. Each checkpoint compares its gap with the gap interpolated at
   * `progress − 1` — the same spot one lap earlier — so the pair's within-lap
   * sector profile cancels out. Never recorded on lap 1. Cleared (making the
   * next lap silent) on a neighbor identity change, the player's backwards
   * jump, a due checkpoint the side cannot sample, any ETA-regime tick and
   * every tick under a full-course caution or on the lap of running after
   * one (`gapRestartMark`, issue #1171); a plain sampling gap is refused
   * by the lookup's bracket-contiguity check instead, which also empties the
   * lap-rate window.
   */
  gapLapHistoryAhead: { progress: number; gapSeconds: number }[];
  gapLapHistoryBehind: { progress: number; gapSeconds: number }[];
  /**
   * The most recent lap-over-lap gap changes (s/lap; negative = closing),
   * oldest first, capped at `GAP_LAP_RATE_WINDOW_SAMPLES`. Their mean is the
   * lap rate every trend callout decision reads; it is null until the window
   * holds `GAP_LAP_RATE_MIN_SAMPLES`. Cleared with the lap history, and
   * whenever a checkpoint finds no contiguous reading one lap back.
   */
  gapLapRateWindowAhead: number[];
  gapLapRateWindowBehind: number[];
  /**
   * Whether this tick's live gap is an ETA-regime reading (issue #1285): the
   * chaser's ETA over the separation to a stopped or crawling leader rather
   * than a crossing-time gap. Such a reading is never folded into the
   * since-announcement extremes. Kept here, not on the public
   * `GapNeighborState`.
   */
  gapEtaReadingAhead: boolean;
  gapEtaReadingBehind: boolean;
  /** Player progress at the last recorded checkpoint (−1 before seeding). */
  gapLastCheckpointProgress: number;
  /**
   * The restart mark (issue #1171): the player's progress plus one lap,
   * written on every tick a full-course caution is out, so after the green
   * it stands one lap of running past the restart. While the player's
   * progress is below it the gap diff treats the lap as it does the race's
   * opening lap in two respects: no lap history is recorded, and the
   * threshold call is held to the movement gate. The opening lap's assumed
   * grid spacing is NOT applied. Written only on a caution tick the diff can
   * read the player's progress on, so `null` until the session's first such
   * tick. A mark the player has passed is inert, and the next caution
   * overwrites it. It is dropped when the player is found more than a lap
   * behind where it was written: a tow keeps the lap count, so that means the
   * lap counters were rewound (an admin restart of the race under the same
   * `SessionNum`), and the mark belongs to a race that is gone.
   *
   * PRESERVED across a replay wipe: it is a point in the live race's
   * distance, and a glance at the replay on the restart lap (or one the
   * caution ended during) must not turn that lap into ordinary racing — the
   * opening lap survives the same glance, since it is read from telemetry.
   */
  gapRestartMark: number | null;
  /**
   * Closing-threat announcement latch (issue #933): the laps-to-contact
   * projection at the last `gap.trendChanged` "closing" emission for the
   * side, or null when the episode is armed (nothing announced yet /
   * re-armed after the threat receded). A new announcement fires when the
   * projection first enters the horizon and again each time it roughly
   * halves relative to this value.
   */
  gapContactAnnouncedLapsAhead: number | null;
  gapContactAnnouncedLapsBehind: number | null;
  /**
   * Breakaway announcement latch (issue #933): true once the side's
   * "opening" emission fired for the current episode; re-arms when the pair
   * is back in battle range AND the lap-over-lap rate says the opening is
   * over (issue #1285) — a null lap rate never re-arms.
   */
  gapBreakawayAnnouncedAhead: boolean;
  gapBreakawayAnnouncedBehind: boolean;
  /**
   * Gap extremes observed since the side's last announcement (issue #933
   * follow-up): a "closing" call must be CONSISTENT with the story so far —
   * the gap down at least `gapCalloutMinChangeSeconds` from its PEAK since
   * the last call — and "pulling away" up the same amount from its TROUGH.
   * This kills both hover ping-pong and sector-profile fakes ("they're
   * closing" while the gap sits above everything since the last call) with
   * no track-position dependence and no warmup. Reset to the announced gap
   * on every emission; seeded at the assumed grid spacing on lap 1 only, and
   * from the measured gap everywhere else, the lap after a full-course
   * caution included; null = no history. Only stable, unsuppressed readings
   * fold in. Held at null, with the latches, the stability streak and the
   * threshold arming around it, on every tick a full-course caution is out
   * (issue #1171).
   */
  gapMinSinceAnnounceAhead: number | null;
  gapMinSinceAnnounceBehind: number | null;
  gapMaxSinceAnnounceAhead: number | null;
  gapMaxSinceAnnounceBehind: number | null;
  /**
   * Callout stability guard (issue #933 follow-up): the gap seen on the
   * previous tick and how many consecutive ticks the gap has evolved
   * plausibly (per-tick step ≤ the glitch bound). A one-or-two-frame
   * telemetry glitch resets the counter on the way in AND on the way back,
   * so it can never confirm; emissions require a short stable streak.
   */
  gapLastEvalGapAhead: number | null;
  gapLastEvalGapBehind: number | null;
  gapStableTicksAhead: number;
  gapStableTicksBehind: number;
  /**
   * Threshold episode armed flags — arm only after the gap has been observed
   * beyond threshold + hysteresis, so a nose-to-tail race start can't fire a
   * crossing on the first green-flag tick.
   */
  gapThresholdArmedAhead: boolean;
  gapThresholdArmedBehind: boolean;

  // ── Track-order gaps outside a race (issue #1515) ──────────────────────
  /** See {@link TrackGapsState}. Wiped with the rest of the state on a replay glance. */
  trackGaps: TrackGapsState;

  // ── The cars around the player on the road (issue #1981) ───────────────
  /** See {@link RoadCarsState}. A replay glance keeps the approaches ({@link resetRoadCarsForReplay}). */
  roadCars: RoadCarsState;
  /** See {@link FasterClassState}. Reset per session and at a disconnect; kept over a replay glance. */
  fasterClass: FasterClassState;
  /** See {@link ClosingCarState}. Wiped with the rest of the state on a replay glance. */
  closingCar: ClosingCarState;

  // ── Pit-lane landmarks (issue #1112) ───────────────────────────────────
  /** See {@link PitLaneLandmarksState}. Wiped with the rest of the state on a replay glance. */
  pitLaneLandmarks: PitLaneLandmarksState;

  // ── Approaching traffic (issue #1113) ──────────────────────────────────
  /**
   * The per-class reference curves the arrival model reads, one slice
   * ({@link TrafficArrivalState}), and each car's measured progress. Reset
   * per session and at a disconnect; kept in part at a replay glance: the
   * curves survive and `motion` starts empty ({@link resetTrafficArrivalMotion}).
   */
  trafficArrival: TrafficArrivalState;
  /**
   * The rejoin detector's episode ({@link TrafficRejoinState}). Reset per
   * session and at a disconnect; wiped whole at a replay glance.
   */
  trafficRejoin: TrafficRejoinState;
  /**
   * The pit-exit detector's episode and stall baseline ({@link TrafficPitExitState}).
   * Reset per session and at a disconnect; wiped whole at a replay glance.
   */
  trafficPitExit: TrafficPitExitState;

  // ── Incident ahead (issue #1978) ───────────────────────────────────────
  /** See {@link IncidentAheadState}. A replay glance keeps it whole. */
  incidentAhead: IncidentAheadState;

  // ── Self-managed running order (issue #603) ─────────────────────────────
  /**
   * Per-car last-known good score (`CarIdxLapCompleted + CarIdxLapDistPct`) from
   * continuous on-track motion. iRacing zeroes the live `lc`/`dp` to `-1` the
   * instant a car is `NotInWorld` (proven by dump-file inspection of the car8
   * 1-tick blink), so we remember the last good value ourselves — that's the
   * "manage state ourselves" model.
   *
   * `calculateFrozenRacePositions` ranks each car by `positionLastKnownScores[i]`
   * while it's in {@link positionFrozen}; otherwise by the live `lc + dp`. The
   * player only overtakes a frozen car when their own score genuinely exceeds
   * the frozen point ("…until we've passed that point"). Updated each tick that
   * the car is moving normally on track; preserved across blinks / teleports.
   * `-1` (or absent index) means we haven't seen the car at all yet.
   */
  positionLastKnownScores: number[];
  /**
   * Cars currently FROZEN — either `NotInWorld` or showing a discontinuity from
   * their last-known on-track score (teleport / tow / drifted-away post-blink).
   * Members keep being ranked at their {@link positionLastKnownScores} entry
   * until they resume continuous on-track motion close to that anchor. Reset
   * via `createInitialState`; otherwise the set self-cleans tick-by-tick. Issue
   * #603.
   */
  positionFrozen: Set<number>;
  /**
   * Per-car score (`lc + dp`) from the previous in-world tick (issue #697).
   * `updatePositionTracking` compares it against the current score to tell
   * continuous racing motion (a small forward advance) apart from a teleport (a
   * discontinuous jump) and from a stop (no advance) — which is what decides
   * freezing a car on a tow and releasing it once it's moving again. Indexed by
   * carIdx; `undefined` for a car not yet seen in-world this connection.
   */
  positionPrevScore: number[];
  /**
   * Cars released from {@link positionFrozen} on THIS tick (issue #697). A
   * one-tick signal: `updatePositionTracking` clears it at the start of every
   * pass and adds a car when it resumes motion after a tow/teleport. The
   * overtake retirement classifier treats a just-released car the same as a
   * still-frozen one, so the player "gaining" a place because a towed rival
   * dropped back on release is classified `fromRetirement` (no "Nice pass")
   * rather than a real on-track pass. Read by `diffOvertakes` later in the same
   * tick, so the clear-then-populate order matters.
   */
  positionJustReleased: Set<number>;

  // ── Fastest lap of the race (issue #1571) ─────────────────────────────
  /**
   * The fastest lap of the race (issue #1571), one slice
   * ({@link FastestLapState}, issue #1588). Reset per session and at a
   * disconnect; a replay glance keeps the record and its first-seed mark
   * ({@link resetFastestLapBaselines}).
   */
  fastestLap: FastestLapState;

  // ── Opponent pit entries (issue #622) ─────────────────────────────────
  /** See {@link OpponentPitState}. A replay glance keeps the episode ({@link resetOpponentPitForReplay}). */
  opponentPit: OpponentPitState;

  // ── Opponent penalty flags (issue #936) ───────────────────────────────
  /** First tick seeds the per-car penalty-bit store silently. */
  opponentFlagsInitialized: boolean;
  /**
   * Epoch ms of the tick that seeded the store (the first store tick, or the
   * first one after a replay wipe re-seeds it); `0` before it. A HELD flag
   * whose continuous-up time began on this tick was already up when the
   * store first saw it, so its hold clearing reads `entered-range`, never
   * `raised` (issue #1274) — the seed tick has no earlier truth to read.
   * Re-seeds across a replay wipe with the rest of the store.
   */
  opponentFlagSeededAt: number;
  /**
   * Masked penalty bits (`PENALTY_FLAG_MASK`) per carIdx as of the last
   * tick — the flag-state STORE `getLiveOpponentFlags()` reads (truth), and
   * the edge baseline the qualifier diffs against (policy). Advances every
   * tick even when the callout gates are closed.
   */
  opponentFlagBits: number[];
  /**
   * Per HELD flag, the epoch ms the car's bit rose; 0 while down. Furled's
   * 1 s debounces flicker (#669), Black's 3 s filters a blip (#1274) — the
   * flag is effectively active only once its bit has been continuously up
   * for its hold.
   */
  opponentFlagHeldSinceAt: { furled: number[]; black: number[] };
  /**
   * Penalty bits whose current episode is covered, per car: announced, or
   * latched silently because a worse flag on the car outranked it (#1274).
   * Cleared per bit as the bit drops.
   */
  opponentFlagAnnouncedMask: number[];
  /**
   * Penalty bits whose "held back" debug line (#1273) was already written
   * this episode, per car. Cleared per bit as the bit drops, exactly like
   * {@link opponentFlagAnnouncedMask}, so the line is once per (car, flag)
   * episode, never per tick. A logging latch only — it gates no announce,
   * and re-seeds across a replay wipe (the worst case is one repeated line).
   */
  opponentFlagHeldBackLoggedMask: number[];
  /** Per-car, per-flag re-announce cooldown deadlines (epoch ms) — per-flag so an escalation (black → DQ) is never suppressed. */
  opponentFlagCooldownUntil: { furled: number[]; black: number[]; repair: number[]; disqualify: number[] };
  /**
   * Bitmask (same bit values as {@link opponentFlagBits} / `PENALTY_FLAG_MASK`)
   * of flags that were EFFECTIVELY active — hold-adjusted for Furled and
   * Black — as of the last tick, per carIdx. Lets the qualifier detect "became
   * effectively active THIS tick" (the raised-vs-entered-range trigger)
   * without conflating it with the raw bit, which for a held flag can rise
   * long before its hold clears. Recomputed and advances every tick, even
   * while the callout gates are closed, so a flag that turns effectively
   * active during a gated window is already reflected by the time the gate
   * reopens — the reopened tick reports `entered-range`, never a replayed
   * `raised`.
   *
   * **Replay-wipe obligation:** `wipeStateForReplay` MUST treat
   * this field like the `opponentFlagBits` baseline it derives from — reseed
   * it (never carry it through `preservedAcrossReplay`) exactly in lockstep
   * with `opponentFlagBits`/`opponentFlagHeldSinceAt`, since a
   * replay-timeline "was it effectively active" reading is as meaningless as
   * the bits baseline itself. Preserving this mask while `opponentFlagBits`
   * re-seeds (or the reverse) would desync the two: a flag whose raw bit
   * re-seeds to down but whose effective mask still claims it was active
   * mislabels the first post-wipe raise as `entered-range` instead of
   * `raised`, and the opposite split can manufacture a phantom `raised` for
   * a flag that never actually re-activated.
   */
  opponentFlagEffectiveMask: number[];
  /**
   * Announced entries inside the rolling aggregation window (the #622 burst
   * shape), one per DISTINCT flagged car — a later flag on an already-listed
   * car refreshes its timestamp rather than adding an entry, so the
   * "several cars" collapse can only be reached by several actual cars.
   */
  opponentFlagRecentEntries: Array<{ at: number; carIdx: number }>;
  /** Whether the aggregate tail already fired for the current episode. */
  opponentFlagAggregateAnnounced: boolean;

  // ── Leader's white flag (issue #936) ────────────────────────────────────
  /** Leader carIdx observed last tick (re-baselines silently on leader change). */
  leaderWhiteLastLeaderIdx: number;
  /** The leader's `CarIdxLapCompleted` last tick (timed-race crossing detection). */
  leaderWhiteLastLeaderLap: number;
  /** `SessionLapsRemainEx` last tick (lap-limited falling-to-1 edge); null until seeded. */
  leaderWhiteLastLapsRemainEx: number | null;
  /**
   * Whether `SessionTimeRemain` read as expired on the PREVIOUS tick — the
   * timed-edge machinery only trusts an expiry confirmed on two consecutive
   * ticks, so a one-tick `<= 0` blip (the #666 transient) coinciding with a
   * leader crossing can neither fire a premature callout nor latch the
   * post-expiry marker. Baseline: advances every tick, re-seeds on wipe.
   */
  leaderWhiteLastClockExpired: boolean;
  /**
   * Once-per-race latch. STICKY: preserved across the replay wipe; cleared
   * per-session (a fresh `createInitialState()`) and by a GREEN rising edge
   * in `diffFlags` (the #880 lesson — oval overtime / a same-session admin
   * restart means a new final lap is coming).
   */
  leaderWhiteFired: boolean;
  /**
   * Whether a same-leader crossing has been OBSERVED while the session clock
   * read expired (timed races only) — the leader's FIRST post-expiry
   * crossing is the white, the second is the checkered. Set the instant such
   * a crossing is observed, unconditionally — including under a closed gate
   * or after `leaderWhiteFired` already latched — because observation must
   * absorb, never defer: a missed white (a leader change landing on the
   * crossing tick, or a gated window covering it) must become permanent
   * silence for this race, not a phantom "final lap" spoken at the
   * checkered. Same lifetime as {@link leaderWhiteFired}: STICKY across the
   * replay wipe, cleared per-session, and re-armed by a GREEN rising edge in
   * `diffFlags`.
   */
  leaderWhitePostExpiryCrossed: boolean;

  // ── Radar ─────────────────────────────────────────────────────────────
  radarState: RadarState;

  // ── Laps-of-fuel-left callouts (issue #838) ───────────────────────────────
  /**
   * The laps-of-fuel-left callouts (issue #838), one slice
   * ({@link FuelCalloutState}, issue #1405). Reset per session and at a
   * disconnect; a replay glance keeps the previous fuel level, the announce
   * floor and the reassurance latch ({@link resetFuelCalloutBaselines}).
   */
  fuelCallout: FuelCalloutState;

  // ── Lifecycle ───────────────────────────────────────────────────────────
  // `driver.firstOnTrack` is tracked on the translator instance, not here —
  // it's a connection-lifetime milestone that must survive the per-tick
  // state resets the replay guard performs (see `diffFirstOnTrack` in
  // `translator.ts`).
  lifecycleInitialized: boolean;
  lastSessionNum: number | null;
  lastEngineRunning: boolean;
  lastLap: number;

  // ── Lap completion (issue #555) ─────────────────────────────────────────
  // Tracks `LapCompleted` (counter) and `LapBestLapTime` across ticks so the
  // diff can emit one `lap.completed` per lap completion. Seeded silently on
  // first tick — without it, connecting mid-session would synthesize a
  // spurious completion event. `lastLapBestLapTime` is iRacing's own best as
  // the last emit (or the seed) left it, 0 when it has none yet (issue
  // #1582): the baseline `previousBestLapTime` and `isFirstValid` read.
  //
  // `lastLapSessionNum` is tracked independently of `lastSessionNum` (used by
  // diffLifecycle) so the lap diff can detect session boundaries on its own
  // schedule and wipe the lap-completed tracking — a fast practice PB must
  // not carry into qualifying or the race.
  lapCompletedInitialized: boolean;
  lastLapCompletedCounter: number;
  lastLapBestLapTime: number;
  lastLapSessionNum: number | null;
  /**
   * `LapLastLapTime` at the moment of the last emission (`-1` after a
   * refused lap, issue #1582; a seed on `-1` stores `0`), or a late time
   * dropped for a count already emitted. Used to detect when
   * iRacing has refreshed `LapLastLapTime` for the just-completed lap: when
   * `LapCompleted` increments, iRacing sometimes lags one or two ticks
   * before updating `LapLastLapTime`, and reading the stale prior-lap value
   * here would publish a duplicate `lap.completed` (with stale `lapTime`,
   * `isBest: false`, and `previousBest === lapTime`). Waiting until the
   * value strictly changes guarantees we publish each lap exactly once with
   * its own time.
   */
  lastEmittedLapTime: number;
  /**
   * The `LapCompleted` value the two per-lap latches below are accumulating
   * for — the lap IN PROGRESS (issue #1127, second review R16; issue #1163).
   * When the counter moves, the accumulated caution latch becomes
   * {@link lapCompletedWasCaution}, the pit latch becomes
   * {@link lapCompletedPit}, and fresh ones start. `null` until the first
   * tick.
   */
  lapLatchLap: number | null;
  /**
   * The pit-road latch of the lap in progress (issue #1163): opened with the
   * player's `OnPitRoad` on the tick the counter moved and advanced on every
   * tick since, by the rule `diff/pit-lap.ts` shares with the fuel tracker.
   * Kept here rather than read off that tracker because the tracker segments
   * laps its own way (a tow, a garage visit or a reset re-anchors a partial
   * segment it then discards, and the lap out of the garage is exactly such
   * a segment), while every lap the counter completes is one `lap.completed`
   * reports.
   */
  lapPitLatch: PitLapLatch;
  /**
   * The pit-road facts of the lap the counter last moved past — what
   * `lap.completed` publishes as `isOutLap` / `isInLap` (issue #1163). Taken
   * on the tick the counter moves, so a pit entry between that tick and the
   * emission, which can trail it by the standings wait, belongs to the lap
   * now in progress rather than the one reported.
   */
  lapCompletedPit: PitLapFacts;
  /**
   * Whether a full-course caution — the translator's own phase, never the raw
   * bits — has been out on ANY tick of the lap in progress. The same idea
   * `fuel-laps.ts` keeps as its `wasCaution`, kept separately because that
   * tracker segments laps its own way (pit and tow partials), lives outside
   * this state, and reads the caution bits rather than the phase.
   */
  lapCautionSeen: boolean;
  /**
   * The latch for the lap the counter last moved past — what `lap.completed`
   * publishes as `wasCaution`. The lap that ENDS a caution is completed
   * seconds after the green (2.2–11.6 s across both captures, the player
   * 2.3–6.7 s), so a gate that only asks "is a caution out now" at that
   * event lets a best-lap or position-change call land as the driver heads
   * into turn one; this is what stops it.
   */
  lapCompletedWasCaution: boolean;
  /**
   * Position baselines captured at the previous `lap.completed` emission
   * (issue #566). `0` is the sentinel for "no baseline yet" — mirroring how
   * `lastLapBestLapTime` uses `0` to mean "no prior best". Cleared by the
   * session-change reset alongside the other lap baselines so a position
   * gain in practice doesn't carry into qualifying.
   */
  lastLapPosition: number;
  lastLapClassPosition: number;
  /**
   * Timestamp (ms since epoch) when the lap diff first detected a settled
   * lap-time refresh but `ResultsPositions` had not yet caught up (issue
   * #566). The diff defers the `lap.completed` emit until standings sync,
   * but with a hard timeout (`LAP_RESULTS_SYNC_MAX_WAIT_MS`) so a stale or
   * missing `ResultsPositions` never permanently swallows a lap. `0` while
   * not pending; reset on emit and on session-change / disconnect.
   */
  lapResultsPendingSince: number;
  /**
   * Lap counter value (`LapCompleted`) at the most recent position change
   * (issue #569). Used to compute `lapsSincePositionChange` on the
   * `lap.completed` payload, which the race-status callout uses to drive its
   * every-3-laps cadence. `-1` until the first change is detected — before
   * then the diff omits `lapsSincePositionChange` from the payload (no
   * baseline yet).
   *
   * "Effective" position drives the change detection: class in multi-class
   * series, overall in single-class. The counter resets on every detected
   * change so the every-3 cadence restarts cleanly when the driver gains or
   * loses a place.
   */
  lastPositionChangeLap: number;
  /**
   * Once-per-session latch for `race.finished` (issue #569). Set the first
   * time `lap.completed` fires in a race session after iRacing raised the
   * checkered flag. Cleared on session change / disconnect so a later race
   * session re-arms the latch.
   */
  raceFinishedFired: boolean;
  /**
   * The player's own finish in a race (issue #1278): the session and the
   * `LapCompleted` value of the crossing at which they took the checkered
   * flag, set when that lap's `lap.completed` is emitted — whether or not a
   * position could be read for it, unlike `raceFinishedFired`. Keyed by
   * `SessionNum`, so it can never answer for another session even if a
   * session change went unobserved. Preserved across the replay wipe with
   * `raceFinishedFired`: after the flag a driver typically leaves the car or
   * watches the replay, and neither may undo the finish.
   */
  raceFinish: { sessionNum: number | null; lap: number } | null;
  /**
   * The lap diff's own record of the player's S/F crossings (issues #1278,
   * #1582), one slice ({@link LapCrossingState}); reset with the rest of the lap
   * state on a session change.
   */
  lapCrossing: LapCrossingState;
};

/**
 * The lap diff's record of the player's last S/F crossing (issues #1278,
 * #1582), rewritten on every tick `LapCompleted` moves, the waits and the
 * seed included, because the `lap.completed` that reads it can trail the
 * crossing by seconds.
 */
export type LapCrossingState = {
  /** The `LapCompleted` value last seen; `null` before the first tick. */
  lap: number | null;
  /**
   * Whether the checkered flag was already flying when that value appeared —
   * on the tick before AND the crossing tick (a flag rising on the crossing
   * tick itself is not one the player took, the #771 rule). The finish is
   * decided from the crossing, never from the bit at the later tick
   * `lap.completed` is emitted: that emit waits up to
   * `LAP_RESULTS_SYNC_MAX_WAIT_MS` for standings, long enough for the leader
   * to take the flag behind a lapped player who crossed a moment earlier.
   */
  underCheckered: boolean;
  /** The previous tick's checkered bit, for {@link underCheckered}. */
  prevCheckered: boolean;
  /** The tick's clock (`now`, ms) on the crossing tick, which bounds the wait for a time after a refused lap. */
  since: number;
  /**
   * `LapLastLapTime` as the crossing tick read it (issue #1582). A `-1`
   * after the crossing is this lap's refusal when this was anything else;
   * when this was already `-1` (the lap before was refused), the lap is
   * refused only once the field still reads it
   * `LAP_TIME_REFRESH_ALLOWANCE_MS` after the crossing.
   */
  lapTimeAtCrossing: number;
};

/** A {@link LapCrossingState} with no crossing seen: the initial state, and the session-change reset. */
export function createLapCrossingState(): LapCrossingState {
  return { lap: null, underCheckered: false, prevCheckered: false, since: 0, lapTimeAtCrossing: 0 };
}

/** The player's official finishing position in a race (issue #1278); `0` = unknown. */
export type RaceFinishResult = {
  position: number;
  classPosition: number;
};

export function createInitialState(): TranslatorState {
  return {
    pitLaneInitialized: false,
    lastOnPitRoad: false,
    lapStartedFromPits: false,
    lastInPitStall: false,
    pitBoxMarksSpoken: new Set(),
    pitBoxEntrySeeded: false,

    cornerName: createCornerNameState(),

    trackSectors: createTrackSectorsState(),
    sectorStart: createSectorStartState(),

    flags: createFlagsState(),

    cautionInitialized: false,
    cautionPaceCarSurface: null,
    cautionPhase: "none",
    cautionRestartedAt: null,
    cautionLastFlags: 0,
    cautionLeaderLapCompleted: null,
    cautionFollowCarIdx: null,
    cautionLastLapDistPct: null,
    cautionCheckpointArmed: false,
    cautionEpisodeId: null,
    cautionFirstFollowCarIdx: null,

    cautionProcedureJoined: false,
    cautionProcedureAwaySeen: false,
    cautionProcedureInPlaceCarIdx: null,
    cautionProcedureInPlaceSince: null,
    cautionProcedureInPlaceSeenAt: null,
    cautionCaughtAt: null,
    cautionCatchUpLastOnPitRoad: null,
    cautionCatchUpPitRoadSince: null,
    cautionCatchUpPitExitAt: null,
    cautionCatchUpPitExitCalled: false,
    cautionCatchUpFollowCarIdx: null,
    cautionCatchUpRaisedSince: null,
    cautionCatchUpRaisedSeenAt: null,
    cautionCatchUpSuspendedSince: null,
    cautionCatchUpSuspendedSeenAt: null,
    cautionCatchUpCandidateCarIdx: null,
    cautionCatchUpCandidateRaisedSince: null,
    cautionCatchUpCandidateSeenAt: null,
    cautionCatchUpOpen: false,
    cautionCatchUpLastCallAt: null,
    cautionCatchUpLastCallGapMeters: null,
    cautionCatchUpReminders: 0,

    paceLapInitialized: false,
    lastTickInParadeLaps: false,
    paceLapArmed: false,
    paceLapAccrued: 0,
    paceLapLastDistPct: 0,
    paceLapSourceCarIdx: null,
    paceLapPaceCarIdx: null,
    onePaceLapToGoFired: false,

    startPaceCar: createStartPaceCarState(),
    rollingStartInitialized: false,
    lastInParadeLaps: false,

    rollingStartFormationId: null,
    rollingStartFirstFollowCarIdx: null,
    rollingStartFollowCarIdx: null,

    pitsOpenInitialized: false,
    lastPitsOpen: false,

    startLightInitialized: false,
    lastStartLightBits: 0,
    startCountdownCeiling: null,
    startCountdownFired: new Set(),
    startCountdownObserved: false,

    toggleStateInitialized: false,
    lastPitSvFlags: 0,
    lastPitSvCompound: 0,
    lastP2PActive: false,
    lastDrsActive: false,
    fuelDebounce: { pendingAt: 0, lastSeen: false },
    windshieldDebounce: { pendingAt: 0, lastSeen: false },
    fastRepairDebounce: { pendingAt: 0, lastSeen: false },
    autoFuelBaseline: false,
    autoFuelDebounce: { pendingAt: 0, lastSeen: false },
    autoFuelSwitchHeld: null,
    lastSeenTireFlags: 0,
    lastTireChangeAt: 0,

    limiterToggle: createLimiterToggleState(),

    pitReadbackInitialized: false,
    pitReadbackPrevOnPitRoad: false,
    pitReadbackExitFireAt: 0,
    pitActionCooldownUntil: 0,
    pitReadbackPreStartFireAt: 0,
    lastTickInPreStart: false,

    stallVisit: createStallVisitState(),

    pitStopSummary: createPitStopSummaryState(),

    tireWearReport: null,

    lastStopTireTemps: null,
    tireTempsOnCircuit: null,

    trackWetnessInitialized: false,
    lastTrackWetness: TrackWetness.Unknown,

    pitStatusInitialized: false,
    lastPitSvStatus: 0, // PitSvStatus.None
    pitStatusRepeatDueAt: 0,
    pitStatusRestSince: 0,
    lastPitstopActive: false,
    pitstopActiveSince: 0,

    limiterInitialized: false,
    lastOnPitRoadForLimiter: false,
    lastLimiterOnPitRoad: false,
    speedingWarnedAt: 0,
    pitSpeedingActive: false,
    pitSpeedingUnderLimitSince: 0,

    incidents: createIncidentsState(),

    damageInitialized: false,
    damageBaseline: false,
    damagePendingAt: 0,
    damagePendingValue: false,
    damageHeldAt: 0,
    damageHeldSawBurst: false,

    overtakes: createOvertakesState(),

    pitCycle: createPitCycleState(),

    trackLength: createTrackLengthState(),

    carProgress: createCarProgressState(),

    startGrid: createStartGridState(),
    pitApproach: createPitApproachState(),
    carPitPlace: createCarPitPlaceState(),

    startSettled: createStartSettledState(),

    raceDistance: createRaceDistanceState(),

    pitStopPosition: createPitStopPositionState(),

    replayProgress: createLineProgressState(),

    liveProgress: createLineProgressState(),

    sectorTimes: createSectorTimesState(),

    gapAheadIdx: -1,
    gapBehindIdx: -1,
    gapLiveAhead: null,
    gapLiveBehind: null,
    gapLastCheckpointAhead: null,
    gapLastCheckpointBehind: null,
    gapRateEmaAhead: null,
    gapRateEmaBehind: null,
    gapRateSamplesAhead: 0,
    gapRateSamplesBehind: 0,
    gapLapHistoryAhead: [],
    gapLapHistoryBehind: [],
    gapLapRateWindowAhead: [],
    gapLapRateWindowBehind: [],
    gapEtaReadingAhead: false,
    gapEtaReadingBehind: false,
    gapLastCheckpointProgress: -1,
    gapRestartMark: null,
    gapContactAnnouncedLapsAhead: null,
    gapContactAnnouncedLapsBehind: null,
    gapBreakawayAnnouncedAhead: false,
    gapBreakawayAnnouncedBehind: false,
    gapMinSinceAnnounceAhead: null,
    gapMinSinceAnnounceBehind: null,
    gapMaxSinceAnnounceAhead: null,
    gapMaxSinceAnnounceBehind: null,
    gapLastEvalGapAhead: null,
    gapLastEvalGapBehind: null,
    gapStableTicksAhead: 0,
    gapStableTicksBehind: 0,
    gapThresholdArmedAhead: false,
    gapThresholdArmedBehind: false,

    trackGaps: createTrackGapsState(),
    roadCars: createRoadCarsState(),
    fasterClass: createFasterClassState(),
    closingCar: createClosingCarState(),

    pitLaneLandmarks: createPitLaneLandmarksState(),
    trafficArrival: createTrafficArrivalState(),
    trafficRejoin: createTrafficRejoinState(),
    trafficPitExit: createTrafficPitExitState(),
    incidentAhead: createIncidentAheadState(),

    positionLastKnownScores: [],
    positionFrozen: new Set(),
    positionPrevScore: [],
    positionJustReleased: new Set(),

    fastestLap: createFastestLapState(),

    opponentPit: createOpponentPitState(),

    opponentFlagsInitialized: false,
    opponentFlagSeededAt: 0,
    opponentFlagBits: [],
    opponentFlagHeldSinceAt: { furled: [], black: [] },
    opponentFlagAnnouncedMask: [],
    opponentFlagHeldBackLoggedMask: [],
    opponentFlagCooldownUntil: { furled: [], black: [], repair: [], disqualify: [] },
    opponentFlagEffectiveMask: [],
    opponentFlagRecentEntries: [],
    opponentFlagAggregateAnnounced: false,

    leaderWhiteLastLeaderIdx: -1,
    leaderWhiteLastLeaderLap: -1,
    leaderWhiteLastLapsRemainEx: null,
    leaderWhiteLastClockExpired: false,
    leaderWhiteFired: false,
    leaderWhitePostExpiryCrossed: false,

    radarState: "clear",

    fuelCallout: createFuelCalloutState(),

    lifecycleInitialized: false,
    lastSessionNum: null,
    lastEngineRunning: false,
    lastLap: -1,

    lapCompletedInitialized: false,
    lastLapCompletedCounter: -1,
    lapLatchLap: null,
    lapPitLatch: createPitLapLatch(),
    lapCompletedPit: { isOutLap: false, isInLap: false },
    lapCautionSeen: false,
    lapCompletedWasCaution: false,
    lastLapBestLapTime: 0,
    lastLapSessionNum: null,
    lastEmittedLapTime: 0,
    lastLapPosition: 0,
    lastLapClassPosition: 0,
    lapResultsPendingSince: 0,
    lastPositionChangeLap: -1,
    raceFinishedFired: false,
    raceFinish: null,
    lapCrossing: createLapCrossingState(),
  };
}
