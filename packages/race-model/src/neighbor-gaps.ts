/**
 * The gaps to the car ahead and the car behind, and which way each moves. In a
 * race the two are the player's class neighbours in the race order
 * ({@link stepRaceGaps}); otherwise they are the nearest cars on the road, of
 * any class ({@link stepRoadGaps}). {@link gapScope} says which a session gets.
 *
 * Nothing is recorded here: every car comes with its progress and its trace
 * (`car-traces.ts`, or a sim's own). The gap itself is `pair-gap.ts`'s and the
 * trend `gap-trend.ts`'s.
 *
 * A sample of the trend is due every `GAP_CHECKPOINT_STEP` of the player's
 * progress. One that can't be taken stays due for {@link GAP_SAMPLE_GRACE_S},
 * and only then breaks the trend: with few readings a second every tenth of
 * them is a sample, and one bad reading would cost the whole trend.
 */
import { type CarTracesState, isRoadForgotten, presentCar, type TracedCar } from "./car-traces.js";
import {
  classifyTrendChain,
  createTrendChain,
  GAP_CHECKPOINT_STEP,
  resetTrendChain,
  type TrendChain,
  updateTrendChain,
} from "./gap-trend.js";
import {
  type GapTrendDirection,
  lapDeltaBetween,
  type ReadonlyProgressTrace,
  resolveClassNeighbors,
} from "./gap-utils.js";
import { lapPosition } from "./lap-position.js";
import { readRoadGap, type RoadGapCar } from "./pair-gap.js";
import { judgeClock } from "./session-clock.js";

/** How long (s of session time) a sample that can't be taken stays due before the trend breaks. */
export const GAP_SAMPLE_GRACE_S = 0.5;

/** The gap to one neighbour. */
export type NeighborGap = {
  carIdx: number;
  /** Null while the traces can't say, and a lap or more apart. */
  gapSeconds: number | null;
  /** Whole laps between the two; always 0 on the road. */
  lapDelta: number;
  /** Null until about a tenth of a lap has been measured, and while either car is in the pits. */
  trend: GapTrendDirection | null;
};

/** One side of the player: who is there and how the gap to them has moved. */
export type NeighborGapSide = {
  /** -1 = nobody. */
  carIdx: number;
  trend: TrendChain;
  /** Since when a due sample could not be taken (session time, s); null = none is waiting. */
  missingSince: number | null;
  live: NeighborGap | null;
};

/** What is remembered between readings. */
export type NeighborGapsState = {
  /** Which step filled it: the two count progress differently. */
  scale: "race" | "road" | null;
  /** When the positions of the last step were read (session time, s). */
  readAt: number | null;
  ahead: NeighborGapSide;
  behind: NeighborGapSide;
  /** The player's progress when the last sample was due; null = none since the last break. */
  lastCheckpoint: number | null;
  /** What was shown when a reading without the field blanked it; null = nothing was blanked. */
  blanked: { ahead: NeighborGap | null; behind: NeighborGap | null } | null;
};

const createSide = (): NeighborGapSide => ({
  carIdx: -1,
  trend: createTrendChain(),
  missingSince: null,
  live: null,
});

/** Nobody seen yet. */
export function createNeighborGapsState(): NeighborGapsState {
  return {
    scale: null,
    readAt: null,
    ahead: createSide(),
    behind: createSide(),
    lastCheckpoint: null,
    blanked: null,
  };
}

/** Forget everything, in place. */
export function resetNeighborGaps(state: NeighborGapsState): void {
  Object.assign(state, createNeighborGapsState());
}

/** What a step did on one side, for a caller that remembers more about the gap. */
export type GapSideStep = {
  /** Another car is there than before, or nobody. */
  hasNewNeighbor: boolean;
  /** The one ahead crawls, so the seconds are the other's time to reach it and not a gap between two paces. */
  isArrival: boolean;
  /** `"taken"`: the trend took a sample. `"missed"`: one was due for too long and the trend broke. */
  sample: "taken" | "missed" | null;
};

/** What a step did. */
export type NeighborGapsStep = {
  /** The player went back along the track (a tow), so nothing from before says anything now. */
  hasPlayerJumpedBack: boolean;
  ahead: GapSideStep;
  behind: GapSideStep;
};

/**
 * Which neighbours a session's gaps are to: the class's in a race, the road's
 * in every other session, and null = none, when nobody else is on the track.
 */
export function gapScope(session: { isRace: boolean; isAlone: boolean }): "class" | "road" | null {
  if (session.isAlone) return null;

  return session.isRace ? "class" : "road";
}

/** One car in a race. */
export type RaceGapCar = {
  /** Whole laps and lap fraction, the count the race order goes by and its trace is on; null = no reading now. */
  progress: number | null;
  trace: ReadonlyProgressTrace | undefined;
  /** Its place in the race order, 1 is first; null = it has none. */
  place: number | null;
  /** Its class, by whatever the sim tells them apart; null = unknown. */
  classId: number | string | null;
  /** In the pits, the garage included: the gap changes, and that is no trend. A car in the gravel is not. */
  isInPits: boolean;
};

/** One reading of the field in a race. */
export type RaceGapsInput = {
  /** When the positions were read (session time, s). */
  readAt: number;
  trackLengthMeters: number | null;
  playerIdx: number;
  /** By carIdx; undefined = no competitor there. */
  cars: readonly (RaceGapCar | undefined)[];
};

/** One reading of the road. */
export type RoadGapsInput = {
  /** Every car on the road, this reading recorded (`recordRoadTraces`). */
  traces: Readonly<CarTracesState>;
  trackLengthMeters: number | null;
  playerIdx: number;
};

/**
 * Takes one reading of a race; the answer is in `live` of each side.
 *
 * @param input - null = the field can't be read now: no gap is shown, and what is remembered stands
 * @returns What it did; null = nothing, for want of a reading, of the player or of news
 */
export function stepRaceGaps(state: NeighborGapsState, input: RaceGapsInput | null): NeighborGapsStep | null {
  const begun = beginStep(state, "race", input?.readAt ?? null);

  if (input === null) return null;

  const { cars, playerIdx, readAt, trackLengthMeters } = input;
  const player = cars[playerIdx];

  // Before asking for news: the same reading again must not bring the gaps back.

  if (!player || !isReading(player.progress)) {
    clearLive(state);

    return null;
  }

  if (!begun) return null;

  const neighbors = resolveClassNeighbors(
    cars.map((car) => car?.place ?? 0),
    cars.map((car) => car?.classId ?? undefined),
    playerIdx,
  );
  const playerNow = { trace: player.trace, progress: player.progress };
  const checkpoint = takeCheckpoint(state, player.progress);

  const stepSide = (which: "ahead" | "behind", carIdx: number): GapSideStep => {
    const car = cars[carIdx];
    const hasNewNeighbor = settleSide(state[which], carIdx);

    if (!car) return { hasNewNeighbor, isArrival: false, sample: null };

    const neighbor = isReading(car.progress) ? { trace: car.trace, progress: car.progress } : null;
    const aheadBy = neighbor ? neighbor.progress - playerNow.progress : 0;
    const separationLaps = which === "ahead" ? aheadBy : -aheadBy;

    return {
      hasNewNeighbor,
      ...measure(state[which], which, {
        readAt,
        trackLengthMeters,
        player: playerNow,
        neighbor,
        separationLaps,
        lapDelta: lapDeltaBetween(separationLaps, 0),
        isMeasured: !player.isInPits && !car.isInPits,
        isDue: checkpoint.isDue,
      }),
    };
  };

  return {
    hasPlayerJumpedBack: checkpoint.hasJumpedBack,
    ahead: stepSide("ahead", neighbors.aheadIdx),
    behind: stepSide("behind", neighbors.behindIdx),
  };
}

/**
 * Takes one reading of the road; the answer is in `live` of each side. While
 * the player or a neighbour is away for a moment, what was last said stands.
 *
 * @param input - null = the field can't be read now: no gap is shown, and what is remembered stands
 * @returns What it did; null = nothing, for want of a reading, of the player or of news
 */
export function stepRoadGaps(state: NeighborGapsState, input: RoadGapsInput | null): NeighborGapsStep | null {
  const begun = beginStep(state, "road", input?.traces.readAt ?? null);

  if (!begun || input === null) return null;

  const { traces, playerIdx, trackLengthMeters } = input;
  const player = traces.cars[playerIdx];

  if (!player) {
    settleSide(state.ahead, -1);
    settleSide(state.behind, -1);
    state.lastCheckpoint = null;

    return null;
  }

  if (player.absentSince !== null) return null;

  const checkpoint = takeCheckpoint(state, player.progress);

  const stepSide = (which: "ahead" | "behind"): GapSideStep => {
    const side = state[which];
    const isHeld = (traces.cars[side.carIdx]?.absentSince ?? null) !== null;

    if (isHeld) {
      if (checkpoint.isDue) side.missingSince ??= state.readAt;

      return { hasNewNeighbor: false, isArrival: false, sample: null };
    }

    const carIdx = nearestOnRoad(traces, playerIdx, player, which);
    const neighbor = presentCar(traces, carIdx);
    const hasNewNeighbor = settleSide(side, carIdx);

    if (!neighbor) return { hasNewNeighbor, isArrival: false, sample: null };

    return {
      hasNewNeighbor,
      ...measure(side, which, {
        readAt: state.readAt!,
        trackLengthMeters,
        player,
        neighbor,
        separationLaps: roadBetween(player, neighbor, which),
        // A place on the road counts no laps, however near a whole one it is.
        lapDelta: 0,
        isMeasured: true,
        isDue: checkpoint.isDue,
      }),
    };
  };

  return { hasPlayerJumpedBack: checkpoint.hasJumpedBack, ahead: stepSide("ahead"), behind: stepSide("behind") };
}

const isReading = (value: number | null): value is number => value !== null && Number.isFinite(value);

/** Whether there is anything new to measure. `readAt` null = the field can't be read. */
function beginStep(state: NeighborGapsState, scale: "race" | "road", readAt: number | null): boolean {
  if (readAt === null || !Number.isFinite(readAt)) {
    clearLive(state);

    return false;
  }

  if (state.scale !== null && state.scale !== scale) resetNeighborGaps(state);

  const clock = judgeClock(state.readAt, readAt);

  // The field can be read again: what it said stands until this step says more.
  if (state.blanked) {
    state.ahead.live = state.blanked.ahead;
    state.behind.live = state.blanked.behind;
    state.blanked = null;
  }

  if (clock === "same") return false;

  if (clock === "restarted" || (scale === "road" && isRoadForgotten(state.readAt, readAt))) resetNeighborGaps(state);

  if (clock === "corrected") {
    for (const side of [state.ahead, state.behind]) {
      if (side.missingSince !== null) side.missingSince += readAt - state.readAt!;
    }
  }

  state.scale = scale;
  state.readAt = readAt;

  return true;
}

function clearLive(state: NeighborGapsState): void {
  state.blanked ??= { ahead: state.ahead.live, behind: state.behind.live };
  state.ahead.live = null;
  state.behind.live = null;
}

/** Another car on a side starts its story again. */
function settleSide(side: NeighborGapSide, carIdx: number): boolean {
  if (side.carIdx === carIdx) return false;

  Object.assign(side, createSide(), { carIdx });

  return true;
}

/** Whether the trends are due a sample. A jump back restarts both. */
function takeCheckpoint(state: NeighborGapsState, progress: number): { isDue: boolean; hasJumpedBack: boolean } {
  const hasJumpedBack = state.lastCheckpoint !== null && progress < state.lastCheckpoint - GAP_CHECKPOINT_STEP;

  if (hasJumpedBack) {
    for (const side of [state.ahead, state.behind]) {
      resetTrendChain(side.trend);
      side.missingSince = null;
    }

    state.lastCheckpoint = null;
  }

  const isDue = state.lastCheckpoint === null || progress - state.lastCheckpoint >= GAP_CHECKPOINT_STEP;

  if (isDue) state.lastCheckpoint = progress;

  return { isDue, hasJumpedBack };
}

/** The stretch of road (laps) from the one behind to the one ahead. */
function roadBetween(player: TracedCar, other: TracedCar, which: "ahead" | "behind"): number {
  const [leader, chaser] = which === "ahead" ? [other, player] : [player, other];

  return lapPosition(leader.position - chaser.position);
}

/** The nearest car one way round the whole lap, never one exactly level with the player; -1 = none. */
function nearestOnRoad(
  traces: Readonly<CarTracesState>,
  playerIdx: number,
  player: TracedCar,
  which: "ahead" | "behind",
): number {
  let nearest = -1;
  let least = Infinity;

  for (let i = 0; i < traces.cars.length; i++) {
    const car = i === playerIdx ? undefined : presentCar(traces, i);

    if (!car) continue;

    const distance = roadBetween(player, car, which);

    if (distance > 0 && distance < least) {
      nearest = i;
      least = distance;
    }
  }

  return nearest;
}

type SideReading = {
  readAt: number;
  trackLengthMeters: number | null;
  player: RoadGapCar;
  /** Null = it has no reading now. */
  neighbor: RoadGapCar | null;
  /** How far the one behind has to go to be where the one ahead is, in laps. */
  separationLaps: number;
  /** The whole laps in that; any but 0 and there are no seconds. */
  lapDelta: number;
  /** Whether the gap says anything about the pace of the two: not while either is in the pits. */
  isMeasured: boolean;
  /** Whether a sample falls due now. */
  isDue: boolean;
};

/** Reads the pair and keeps its trend. */
function measure(
  side: NeighborGapSide,
  which: "ahead" | "behind",
  { readAt, trackLengthMeters, player, neighbor, separationLaps, lapDelta, isMeasured, isDue }: SideReading,
): Omit<GapSideStep, "hasNewNeighbor"> {
  const [leader, chaser] = which === "ahead" ? [neighbor, player] : [player, neighbor];
  const { gapSeconds, etaReading: isArrival } =
    leader && chaser && lapDelta === 0
      ? readRoadGap(leader, chaser, separationLaps, readAt, trackLengthMeters)
      : { gapSeconds: null, etaReading: false };
  const show = (trend: GapTrendDirection | null): void => {
    side.live = { carIdx: side.carIdx, gapSeconds, lapDelta, trend };
  };

  if (isArrival) {
    // Behind a crawling car it can only be closing. The seconds are another
    // measure, so the trend starts again after it.
    resetTrendChain(side.trend);
    side.missingSince = null;
    show(isMeasured ? "closing" : null);

    return { isArrival, sample: null };
  }

  const canSample = isMeasured && gapSeconds !== null;

  if (isDue && !canSample) side.missingSince ??= readAt;

  const isMissed = side.missingSince !== null && readAt - side.missingSince >= GAP_SAMPLE_GRACE_S;

  if (isMissed) {
    // A stop, or a hole in the traces: never counted as pace.
    resetTrendChain(side.trend);
    side.missingSince = null;
  }

  if (!canSample) {
    show(null);

    return { isArrival, sample: isMissed ? "missed" : null };
  }

  // On a short lap a late sample can come just before the next one is due. The
  // noise of the gap over such a short step would look like a trend.
  const last = side.trend.lastCheckpoint;
  const isTooSoon = last !== null && player.progress - last.progress < GAP_CHECKPOINT_STEP / 2;
  const takesSample = (isDue || side.missingSince !== null) && !isTooSoon;

  side.missingSince = null;

  if (takesSample) updateTrendChain(side.trend, player.progress, gapSeconds);

  show(classifyTrendChain(side.trend));

  return { isArrival, sample: isMissed ? "missed" : takesSample ? "taken" : null };
}
