/**
 * What iRacing's session info says about the driver's own car (#2145): the
 * model, its tank and the tires there are for it.
 */

export interface PlayerCar {
  /** iRacing's name for the model's folder, such as `mx5 mx52016`. */
  readonly path: string | null;
  /** The litres the tank may hold, the series' limit on the fill taken in. */
  readonly tankCapacity: number | null;
  /** kg per litre. */
  readonly fuelDensity: number | null;
  readonly tires: readonly PlayerCarTire[];
}

export interface PlayerCarTire {
  /** What the telemetry and the pit commands name the tires by. */
  readonly index: number;
  readonly name: string;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positiveOrNull(value: unknown): number | null {
  const number = numberOrNull(value);

  return number !== null && number > 0 ? number : null;
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function recordsOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    : [];
}

function readTires(value: unknown): PlayerCarTire[] {
  return recordsOf(value).flatMap((tire) => {
    const index = numberOrNull(tire.TireIndex);
    const name = textOrNull(tire.TireCompoundType);

    return index === null || name === null ? [] : [{ index, name }];
  });
}

export function readPlayerCar(sessionInfo: unknown): PlayerCar {
  const driverInfo = ((sessionInfo as Record<string, unknown> | null)?.DriverInfo ?? {}) as Record<string, unknown>;
  const carIdx = numberOrNull(driverInfo.DriverCarIdx);
  const player = carIdx === null ? undefined : recordsOf(driverInfo.Drivers).find((driver) => driver.CarIdx === carIdx);
  const tankSize = positiveOrNull(driverInfo.DriverCarFuelMaxLtr);

  return {
    path: textOrNull(player?.CarPath),
    tankCapacity: tankSize === null ? null : tankSize * (positiveOrNull(driverInfo.DriverCarMaxFuelPct) ?? 1),
    fuelDensity: positiveOrNull(driverInfo.DriverCarFuelKgPerLtr),
    tires: readTires(driverInfo.DriverTires),
  };
}

/** The name of the tires a telemetry variable gives the index of. */
export function tireNameOf(car: PlayerCar, index: unknown): string | null {
  return car.tires.find((tire) => tire.index === index)?.name ?? null;
}

/** The index iRacing knows tires of that name by, or `null` when the car has none. */
export function tireIndexOf(sessionInfo: unknown, name: string): number | null {
  return readPlayerCar(sessionInfo).tires.find((tire) => tire.name === name)?.index ?? null;
}
