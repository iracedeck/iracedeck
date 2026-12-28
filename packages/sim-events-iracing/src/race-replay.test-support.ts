/**
 * A recorded race as full telemetry ticks, for the check that holds a
 * refactor of the race code to the same events (`race-replay.test.ts`, #2108).
 *
 * `__fixtures__/race-oran-20261225.json.gz` is a whole 22-minute AI race at
 * Oran Park Grand Prix, 30 cars of one class, cut from the `telemetry-watch`
 * capture `telemetry-watch-20261225-163545-094.jsonl` (about 60 ticks a second,
 * a tick recorded when one of its variables changed). It holds the grid, the
 * start, every line crossing, 189 pit visits by the whole field, four of them
 * the player's, and the finish. Car indices and numbers only: no names.
 *
 * In the file, a value that steps (a lap count, a surface) is stored at the
 * tick it changed. One that slides (a lap position, the speed) is stored at the
 * recorded ticks a straight line cannot stand in for within 0.0000055 of a lap,
 * which is 1.5 cm here, so a jump or a bad reading stays where it was.
 *
 * What the capture lacks is worked out from what it holds, one way for all
 * tapes: a car's completed laps from its lap count, its last lap from its
 * crossings, its rank from its lap and position once a second, its estimated
 * time from its position. {@link RaceTapeOptions} adds what no capture of ours
 * has beside a full field: a second class and a full-course caution. Those two
 * are laid over the recorded driving, so they exercise the code paths and say
 * nothing about how a real multi-class race or a real caution looks.
 */
import { Flags, IRSDK_UNLIMITED_LAPS, SessionState, type TelemetryData } from "@iracedeck/iracing-sdk";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import type { SessionInfo } from "./fake-sdk-controller.test-support.js";

/** `[Δtick index, …], [value, …]`: the value from each tick on. */
type Steps = [at: number[], values: unknown[]];
/** `unit, [Δtick index, …], [Δvalue in units, …]`: straight lines between the points. */
type Line = [unit: number, at: number[], values: number[]];
type RaceFile = { tickCount: number; ticks: number[]; steps: Record<string, Steps>; lines: Record<string, Line> };

export type RaceTapeOptions = {
  /** Every other car in a second class, whose laps are said to be faster. */
  twoClasses?: boolean;
  /** Full-course caution between these session times, one to go for its last 20 s. */
  caution?: { from: number; to: number };
  /** Hand over one recorded tick in this many; 12 is 5 readings a second. */
  everyNth?: number;
  /** Only the ticks from this session time on. */
  from?: number;
  /** Only the ticks before this session time. */
  until?: number;
};

const CAR_COUNT = 30;
const PACE_CAR_IDX = 64;
const RACE_LAPS = 15;
const SESSION_SECONDS = 86_400;
const LAP_SECONDS = 64.8481;
const TICKS_PER_SECOND = 60;
/** Where the session's frame counter stands at session time 0. */
const FRAME_ORIGIN = 10_000;
const CAUTION_ONE_TO_GO_SECONDS = 20;

/** The first class is the player's; the second is the faster one. */
const CLASS_IDS = [101, 202] as const;
const CLASS_LAP_SECONDS = [LAP_SECONDS, 60] as const;

/** A car the black flag is shown to for a while, so the opponent flags have something to say. */
const FLAGGED_CAR = { carIdx: 1, from: 600, to: 640 };

function runningSum(deltas: readonly number[]): number[] {
  let sum = 0;

  return deltas.map((delta) => (sum += delta));
}

/** Reads one stored variable at rising tick indices. */
type Reader = (tick: number) => unknown;

function stepReader([at, values]: Steps): Reader {
  const starts = runningSum(at);
  let k = 0;

  return (tick) => {
    while (k + 1 < starts.length && starts[k + 1]! <= tick) k++;

    return values[k];
  };
}

function lineReader([unit, at, deltas]: Line, clock: readonly number[]): Reader {
  const points = runningSum(at);
  const values = runningSum(deltas).map((value) => value * unit);
  let k = 0;

  return (tick) => {
    while (k + 1 < points.length && points[k + 1]! <= tick) k++;

    if (k + 1 >= points.length || points[k] === tick) return values[k];

    const from = clock[points[k]!]!;
    const share = (clock[tick]! - from) / (clock[points[k + 1]!]! - from);

    return values[k]! + (values[k + 1]! - values[k]!) * share;
  };
}

function loadRace(): RaceFile {
  const packed = readFileSync(new URL("../src/__fixtures__/race-oran-20261225.json.gz", import.meta.url));

  return JSON.parse(gunzipSync(packed).toString("utf-8")) as RaceFile;
}

/** The session the capture ran in, from the snapshot of the same race, the drivers made up. */
export function raceSessionInfo({ twoClasses = false }: RaceTapeOptions = {}): SessionInfo {
  const drivers = Array.from({ length: CAR_COUNT }, (_, carIdx) => {
    const carClass = twoClasses ? carIdx % 2 : 0;

    return {
      CarIdx: carIdx,
      CarNumber: String(carIdx + 1),
      CarNumberRaw: carIdx + 1,
      UserID: 1000 + carIdx,
      UserName: `Driver ${carIdx + 1}`,
      CarClassID: CLASS_IDS[carClass],
      CarClassShortName: `Class ${carClass + 1}`,
      CarClassEstLapTime: CLASS_LAP_SECONDS[carClass],
      IRating: 1500 + 50 * carIdx,
      LicString: "B 3.00",
    };
  });

  return {
    WeekendInfo: {
      TrackID: 202,
      TrackName: "oran gp",
      TrackLength: "2.6011 km",
      TrackPitSpeedLimit: "50.00 kph",
      SimMode: "full",
      SubSessionID: 0,
      Category: "SportsCar",
      NumCarClasses: twoClasses ? 2 : 1,
      WeekendOptions: { StandingStart: 1 },
    },
    SessionInfo: {
      Sessions: [
        { SessionNum: 0, SessionType: "Race", SessionLaps: RACE_LAPS, SessionTime: `${SESSION_SECONDS}.0000 sec` },
      ],
    },
    SplitTimeInfo: {
      Sectors: [0, 0.303496, 0.48098, 0.659154, 0.840057].map((start, i) => ({
        SectorNum: i,
        SectorStartPct: start,
      })),
    },
    DriverInfo: {
      DriverCarIdx: 0,
      PaceCarIdx: PACE_CAR_IDX,
      DriverCarEstLapTime: LAP_SECONDS,
      DriverPitTrkPct: 0.121044,
      Drivers: [...drivers, { CarIdx: PACE_CAR_IDX, CarNumber: "0", CarNumberRaw: 0, UserID: -1, CarIsPaceCar: 1 }],
    },
  };
}

/** What the capture does not hold and every tick needs, at rest. */
const AT_REST: Partial<TelemetryData> = {
  SessionNum: 0,
  SessionUniqueID: 1,
  IsReplayPlaying: false,
  ReplayFrameNum: 0,
  IsOnTrack: true,
  IsInGarage: false,
  PlayerCarIdx: 0,
  PlayerTrackSurfaceMaterial: 1,
  PlayerCarMyIncidentCount: 0,
  PlayerIncidents: 0,
  PitSvTireCompound: 0,
  PlayerTireCompound: 0,
  PlayerCarTowTime: 0,
  PitstopActive: false,
  PitsOpen: true,
  EngineWarnings: 0,
  CarLeftRight: 1,
  RPM: 5000,
  AirTemp: 25,
  TrackTempCrew: 30,
  TrackWetness: 1,
  DisplayUnits: 1,
  SessionLapsTotal: RACE_LAPS,
  SessionTimeTotal: SESSION_SECONDS,
};

/** The recorded race, tick by tick. */
export function* raceTicks(options: RaceTapeOptions = {}): Generator<TelemetryData> {
  const { twoClasses = false, caution, everyNth = 1, from = 0, until = Infinity } = options;
  const file = loadRace();
  const clock = runningSum(file.ticks);
  const single = new Map<string, Reader>();
  const perCar = new Map<string, Reader[]>();

  for (const [key, reader] of [
    ...Object.entries(file.steps).map(([name, steps]) => [name, stepReader(steps)] as const),
    ...Object.entries(file.lines).map(([name, line]) => [name, lineReader(line, clock)] as const),
  ]) {
    const slot = /^(\w+)\[(\d+)\]$/.exec(key);

    if (!slot) {
      single.set(key, reader);
      continue;
    }

    const readers = perCar.get(slot[1]!) ?? [];

    readers[Number(slot[2])] = reader;
    perCar.set(slot[1]!, readers);
  }

  const slots = perCar.get("CarIdxLap")!.length;
  const classes = Array.from({ length: slots }, (_, carIdx) =>
    carIdx < CAR_COUNT ? CLASS_IDS[twoClasses ? carIdx % 2 : 0] : carIdx === PACE_CAR_IDX ? 0 : -1,
  );
  const crossedAt = Array<number | null>(slots).fill(null);
  const lastLapTime = Array<number>(slots).fill(-1);
  let previousLaps: number[] | null = null;
  let rankedSecond = -1;
  let position = Array<number>(slots).fill(0);
  let classPosition = Array<number>(slots).fill(0);

  for (let tick = 0; tick < file.tickCount; tick += everyNth) {
    const values: Record<string, unknown> = {};

    for (const [name, read] of single) values[name] = read(tick);

    for (const [name, readers] of perCar) values[name] = readers.map((read) => read(tick));

    const time = values.SessionTime as number;

    if (time >= until) return;

    const laps = values.CarIdxLap as number[];
    const lapPct = values.CarIdxLapDistPct as number[];
    const racing = values.SessionState === SessionState.Racing;

    laps.forEach((lap, carIdx) => {
      const before = previousLaps?.[carIdx];

      if (before === undefined || lap === before) return;

      const since = crossedAt[carIdx] ?? null;

      if (lap === before + 1 && before >= 1 && since !== null) lastLapTime[carIdx] = time - since;

      crossedAt[carIdx] = lap > 0 ? time : null;
    });
    previousLaps = laps;

    if (Math.floor(time) !== rankedSecond) {
      rankedSecond = Math.floor(time);

      const order = Array.from({ length: CAR_COUNT }, (_, carIdx) => carIdx).sort(
        (a, b) => laps[b]! + lapPct[b]! - (laps[a]! + lapPct[a]!) || a - b,
      );

      position = Array<number>(slots).fill(0);
      classPosition = Array<number>(slots).fill(0);

      const ranked = new Map<number, number>();

      order.forEach((carIdx, i) => {
        const place = (ranked.get(classes[carIdx]!) ?? 0) + 1;

        ranked.set(classes[carIdx]!, place);
        position[carIdx] = i + 1;
        classPosition[carIdx] = place;
      });
    }

    if (time < from) continue;

    const underCaution = caution !== undefined && time >= caution.from && time < caution.to;
    const cautionFlags = !underCaution
      ? 0
      : Flags.Caution | (time >= caution.to - CAUTION_ONE_TO_GO_SECONDS ? Flags.OneLapToGreen : 0);
    const leaderCompleted = Math.max(0, ...laps.slice(0, CAR_COUNT)) - 1;

    yield {
      ...AT_REST,
      ...values,
      SessionTick: clock[tick],
      SessionFlags: (values.SessionFlags as number) | cautionFlags,
      ReplayFrameNumEnd: FRAME_ORIGIN + Math.round(time * TICKS_PER_SECOND),
      SessionTimeRemain: SESSION_SECONDS - time,
      SessionLapsRemainEx: racing ? Math.max(0, RACE_LAPS - Math.max(0, leaderCompleted)) : IRSDK_UNLIMITED_LAPS,
      LapCompleted: Math.max(-1, laps[0]! - 1),
      LapLastLapTime: lastLapTime[0],
      PaceMode: underCaution ? 2 : 4,
      PlayerCarPosition: position[0],
      PlayerCarClassPosition: classPosition[0],
      CarIdxPosition: position,
      CarIdxClassPosition: classPosition,
      CarIdxClass: classes,
      CarIdxLapCompleted: laps.map((lap) => (lap < 0 ? -1 : lap - 1)),
      CarIdxLastLapTime: [...lastLapTime],
      CarIdxBestLapTime: Array<number>(slots).fill(-1),
      CarIdxEstTime: lapPct.map((pct) => (pct < 0 ? 0 : pct * LAP_SECONDS)),
      CarIdxSessionFlags: laps.map((_, carIdx) =>
        carIdx === FLAGGED_CAR.carIdx && time >= FLAGGED_CAR.from && time < FLAGGED_CAR.to ? Flags.Black : 0,
      ),
      CarIdxPaceLine: position.map((place) => (underCaution && place > 0 ? 0 : -1)),
      CarIdxPaceRow: position.map((place) => (underCaution && place > 0 ? place : -1)),
    } as TelemetryData;
  }
}
