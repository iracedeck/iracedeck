/**
 * The car on camera as every button reads it (#714): the neutral state's
 * `camera` group, from iRacing's telemetry and session info, the replay
 * engine's word on where the replay is, and the race order the plugin ranks.
 */
import {
  carInWorld,
  findNearestCarOnTrack,
  getAllCarNumbers,
  getCarNumberFromSessionInfo,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import { walkCars } from "@iracedeck/race-model";
import { areCarArraysOnScreen, isMidSeek, isMoving, NO_CAR_IDX, type ReplayStateGroup } from "@iracedeck/replay-engine";
import { type CameraState, type StateGroupProvider, UNKNOWN_CAMERA } from "@iracedeck/sim-contract";

import { resolveMyCar } from "./car-picks/car-picks.js";
import { raceOrderOnScreen, type RaceOrderReading, racePositionStep } from "./car-picks/race-order-step.js";

export interface CameraStateReads {
  /** The `replay` group the camera's is read beside, so that both say the same moment. */
  readonly replay: ReplayStateGroup;
  /** Calls `listener` after every tick. Returns what ends it. */
  readonly onTick: (listener: () => void) => () => void;
  /** The race order the plugin ranks, by car index, or `null` with none. */
  readonly racePositions: () => readonly number[] | null;
}

/** What the session info says of the cars. */
interface Roster {
  /** Each car's number as it is written, by car index. */
  readonly numbers: ReadonlyMap<number, string>;
  /** Every car the session has had, by number, without the pace car (#1281). */
  readonly byNumber: ReturnType<typeof getAllCarNumbers>;
  readonly hasMyCar: boolean;
}

/** iRacing sends a new session info, as a new object, whenever it changes, and every tick asks for it. */
const rosters = new WeakMap<object, Roster>();

function numbersOf(sessionInfo: object): ReadonlyMap<number, string> {
  const { DriverInfo } = sessionInfo as { DriverInfo?: { Drivers?: unknown } };
  const drivers: readonly unknown[] = Array.isArray(DriverInfo?.Drivers) ? DriverInfo.Drivers : [];
  const numbers = new Map<number, string>();

  for (const driver of drivers) {
    const carIdx = (driver as { CarIdx?: unknown } | null)?.CarIdx;
    const number = typeof carIdx === "number" ? getCarNumberFromSessionInfo(sessionInfo, carIdx) : null;

    if (typeof carIdx === "number" && number !== null) numbers.set(carIdx, number);
  }

  return numbers;
}

function rosterOf(sessionInfo: unknown): Roster | null {
  if (typeof sessionInfo !== "object" || sessionInfo === null) return null;

  const known = rosters.get(sessionInfo);

  if (known) return known;

  const roster: Roster = {
    numbers: numbersOf(sessionInfo),
    byNumber: getAllCarNumbers(sessionInfo, true, true),
    hasMyCar: !("miss" in resolveMyCar(sessionInfo)),
  };

  rosters.set(sessionInfo, roster);

  return roster;
}

/** The car on camera, or `undefined` with none. */
function cameraCar(telemetry: TelemetryData | null): number | undefined {
  const carIdx = telemetry?.CamCarIdx;

  return typeof carIdx === "number" && carIdx >= 0 && carIdx !== NO_CAR_IDX ? carIdx : undefined;
}

/**
 * The nearest cars on the track either way, only those with a number. Where
 * iRacing goes from there may differ, since it picks the car.
 */
function besideOnTrack(
  telemetry: TelemetryData | null,
  carIdx: number,
  numbers: ReadonlyMap<number, string>,
): CameraState["beside"]["onTrack"] {
  if (!Array.isArray(telemetry?.CarIdxLapDistPct) || !carInWorld(telemetry)(carIdx)) return null;

  const nearest = (side: "ahead" | "behind"): string | undefined => {
    const found = findNearestCarOnTrack(telemetry, carIdx, side, { skipIdx: (idx) => !numbers.has(idx) });

    return found === null ? undefined : numbers.get(found);
  };
  const behind = nearest("behind");
  const ahead = nearest("ahead");

  return behind === undefined || ahead === undefined ? null : { behind, ahead };
}

function besideByNumber(carIdx: number | undefined, cars: Roster["byNumber"]): CameraState["beside"]["byNumber"] {
  const previous = walkCars(carIdx, cars, "previous");
  const next = walkCars(carIdx, cars, "next");

  return previous === null || next === null ? null : { previous: previous.carNumber, next: next.carNumber };
}

function besideByPosition(
  order: readonly number[] | null,
  reading: RaceOrderReading,
): CameraState["beside"]["byPosition"] {
  const previous = racePositionStep(order, reading, "previous");
  const next = racePositionStep(order, reading, "next");

  return previous === null || next === null ? null : { previous, next };
}

/** The state, and the car it is of. */
interface CameraReading {
  readonly carIdx: number | undefined;
  readonly state: CameraState;
}

/** What is known of the camera from one reading, `last` standing in for what a replay on the move can't say. */
function readCamera(reading: RaceOrderReading, last: CameraReading | null): CameraReading {
  const { moment } = reading;
  const { telemetry, sessionInfo } = moment;

  const roster = rosterOf(sessionInfo);
  const canShowMyCar = roster?.hasMyCar ?? false;

  // A tick read mid-seek is not the replay's.
  if (isMidSeek(moment)) return last ?? { carIdx: undefined, state: { ...UNKNOWN_CAMERA, canShowMyCar } };

  const carIdx = cameraCar(telemetry);
  const carNumber = (carIdx === undefined ? undefined : roster?.numbers.get(carIdx)) ?? null;
  const isOnItsWay = isMoving(moment);
  const known = isOnItsWay && last?.carIdx === carIdx ? last?.state : undefined;
  const order = isOnItsWay ? null : raceOrderOnScreen(reading);
  const rank = carIdx === undefined ? undefined : order?.[carIdx];

  return {
    carIdx,
    state: {
      carNumber,
      position: known ? known.position : typeof rank === "number" && rank > 0 ? rank : null,
      canShowMyCar,
      beside: {
        onTrack:
          !isOnItsWay && roster !== null && carIdx !== undefined && carNumber !== null && areCarArraysOnScreen(moment)
            ? besideOnTrack(telemetry, carIdx, roster.numbers)
            : null,
        byNumber: roster && besideByNumber(carIdx, roster.byNumber),
        byPosition: known ? known.beside.byPosition : besideByPosition(order, reading),
      },
    },
  };
}

/** The provider of the `camera` group. */
export function createCameraStateGroup({
  replay: { signal },
  onTick,
  racePositions,
}: CameraStateReads): StateGroupProvider<"camera"> {
  let last: CameraReading | null = null;
  /** How many states were taken, and up to which of them `last` speaks: one read late must not put back what has gone since. */
  let captures = 0;
  let spokenFor = 0;

  const forget = (): void => {
    last = null;
    spokenFor = captures;
  };

  /** Whoever reads it puts it back, so what is kept through a move is from just before it. */
  const forgetOnceArrived = (): void => {
    const moment = signal.moment();

    if (!isMidSeek(moment) && !isMoving(moment)) forget();
  };

  return {
    signal: {
      moment: () => signal.moment(),
      onChange: (listener) => {
        const tell = (): void => {
          forgetOnceArrived();
          listener();
        };
        const ends = [
          signal.onChange(tell),
          // Live, the replay has nothing to tell and the camera may move all the same. In a replay it may
          // have told of a tick before the plugin ranked it, and a paused one sends no other.
          onTick(tell),
          // Nobody looks from now on, so the replay may be left and another opened unseen.
          forget,
        ];

        return () => {
          for (const end of ends) end();
        };
      },
    },
    capture: () => {
      const reading: RaceOrderReading = { moment: signal.moment(), racePositions: racePositions() };
      // What it stands on is of its own moment too, whatever is read before it is.
      const before = last;
      const order = ++captures;

      return () => {
        const read = readCamera(reading, before);

        if (order > spokenFor) {
          last = read;
          spokenFor = order;
        }

        return structuredClone(read.state);
      };
    },
  };
}
