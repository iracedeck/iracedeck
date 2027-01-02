/**
 * Where every car was when: the traces the gaps are read from, and each car's
 * place now on the scale of its trace.
 *
 * A race is recorded in race progress, whole laps and lap fraction
 * ({@link recordRaceTraces}), the one count the race order goes by. The road is
 * recorded by an odometer of each car's own ({@link recordRoadTraces}), counted
 * from its place on the lap, so a lap counter that changes a moment before or
 * after the line, or says nothing before the first crossing, does no harm.
 */
import { type CarRunner, runCarDirectly } from "./car-runner.js";
import { appendProgressSample, type ProgressTrace } from "./gap-utils.js";
import { lapPosition } from "./lap-position.js";
import { CLOCK_CORRECTION_S, judgeClock } from "./session-clock.js";

/** How long (s of session time) a car on the road may have no reading before it is forgotten. */
export const CAR_ABSENCE_GRACE_S = 0.5;

/**
 * How long (s) nothing of the road may be read before every car is forgotten.
 * Shorter than half a lap anywhere, so until then a car's place on the lap
 * still says how far it has come.
 */
const ROAD_HOLE_S = 5;

/** What is remembered about one car. */
export type TracedCar = {
  trace: ProgressTrace;
  /** Its progress when last read, on the trace's scale. */
  progress: number;
  /** Where on the lap that was, in [0, 1). */
  position: number;
  /** Since when it has had no reading (session time, s); null = it has one now. */
  absentSince: number | null;
};

/** Every car's trace. */
export type CarTracesState = {
  /** What the progress is counted in: the two scales have nothing to do with each other. */
  scale: "race" | "road" | null;
  /** When the positions were last read (session time, s); null = never. */
  readAt: number | null;
  /** How long (s) after the reading before it that was. */
  interval: number;
  /** Sparse-indexed by carIdx. */
  cars: (TracedCar | undefined)[];
};

/** No car seen yet. */
export function createCarTracesState(): CarTracesState {
  return { scale: null, readAt: null, interval: 0, cars: [] };
}

/** Forget every car, in place. */
export function resetCarTraces(state: CarTracesState): void {
  Object.assign(state, createCarTracesState());
}

/** A car that has a reading now; undefined = it has none, or isn't there. */
export function presentCar(state: Readonly<CarTracesState>, carIdx: number): TracedCar | undefined {
  const car = state.cars[carIdx];

  return car?.absentSince === null ? car : undefined;
}

/** Whether nothing of the road was read for so long ({@link ROAD_HOLE_S}) that every car is forgotten. */
export function isRoadForgotten(lastReadAt: number | null, readAt: number): boolean {
  return lastReadAt !== null && Number.isFinite(readAt) && readAt - lastReadAt > ROAD_HOLE_S;
}

/**
 * Records one reading of a race.
 *
 * @param readAt - When the positions were read (session time, s)
 * @param progress - Each car's whole laps and lap fraction, by carIdx; null = no reading now, undefined = no such car
 */
export function recordRaceTraces(
  state: CarTracesState,
  readAt: number,
  progress: readonly (number | null | undefined)[],
  runCar: CarRunner = runCarDirectly,
): void {
  if (!beginReading(state, "race", readAt, progress.length)) return;

  for (let i = 0; i < progress.length; i++) {
    const reading = progress[i];

    runCar(() => {
      if (reading === undefined) state.cars[i] = undefined;
      else if (isReading(reading)) record(state, i, reading, lapPosition(reading), readAt);
    });
  }
}

/**
 * Records one reading of the road, outside a race. A car without a reading is
 * held for {@link CAR_ABSENCE_GRACE_S} and then forgotten. One that is not on
 * the road is forgotten at once, so that nothing bridges its way through the
 * pits.
 *
 * @param readAt - When the positions were read (session time, s)
 * @param lapFractions - Each car's place on the lap, by carIdx; null = no reading now, undefined = not on the road
 */
export function recordRoadTraces(
  state: CarTracesState,
  readAt: number,
  lapFractions: readonly (number | null | undefined)[],
  runCar: CarRunner = runCarDirectly,
): void {
  if (isRoadForgotten(state.readAt, readAt)) resetCarTraces(state);

  if (!beginReading(state, "road", readAt, lapFractions.length)) return;

  for (let i = 0; i < lapFractions.length; i++) {
    const reading = lapFractions[i];

    runCar(() => {
      const known = state.cars[i];

      if (reading === undefined || (known && readAt - known.absentSince! > CAR_ABSENCE_GRACE_S)) {
        state.cars[i] = undefined;
      }

      if (reading === undefined || !isReading(reading)) return;

      const car = state.cars[i];
      const position = lapPosition(reading);

      record(state, i, car ? car.progress + shortestStep(car.position, position) : position, position, readAt);
    });
  }
}

const isReading = (value: number | null): value is number => value !== null && Number.isFinite(value);

/** Whether there is anything new to record. Every car is then absent until {@link record} has its reading. */
function beginReading(state: CarTracesState, scale: "race" | "road", readAt: number, count: number): boolean {
  if (!Number.isFinite(readAt)) return false;

  if (state.scale !== null && state.scale !== scale) resetCarTraces(state);

  const clock = judgeClock(state.readAt, readAt);

  if (clock === "same") return false;

  if (clock === "restarted") resetCarTraces(state);

  // The cars drove on while the clock went back: as long as they did before this reading.
  if (clock === "corrected") moveTimes(state, readAt - state.interval - state.readAt!);
  else if (clock === "forward") state.interval = Math.min(readAt - state.readAt!, CLOCK_CORRECTION_S);

  state.scale = scale;
  state.readAt = readAt;

  if (state.cars.length > count) state.cars.length = count;

  for (const car of state.cars) if (car) car.absentSince ??= readAt;

  return true;
}

function moveTimes(state: CarTracesState, by: number): void {
  for (const car of state.cars) {
    if (!car) continue;

    for (const sample of car.trace) sample.time += by;

    if (car.absentSince !== null) car.absentSince += by;
  }
}

function record(state: CarTracesState, carIdx: number, progress: number, position: number, readAt: number): void {
  const trace = state.cars[carIdx]?.trace ?? [];

  appendProgressSample(trace, progress, readAt);
  state.cars[carIdx] = { trace, progress, position, absentSince: null };
}

/** From one place on the lap to another the short way round, in laps; negative = backwards. */
function shortestStep(from: number, to: number): number {
  const step = to - from;

  return step <= -0.5 ? step + 1 : step >= 0.5 ? step - 1 : step;
}
