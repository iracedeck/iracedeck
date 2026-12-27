/**
 * Which cars are pace cars.
 *
 * A multi-class rolling start has one pace car per class: the 2026-12-27
 * capture (`__fixtures__/rolling-start-multiclass-20261227.json`) lists four,
 * car indices 64 to 67, and `DriverInfo.PaceCarIdx` names only one of them. So
 * a reader that leaves the pace car out leaves out this whole set; which one
 * the player follows is `start-pace-car.ts`'s question.
 */
/**
 * Resolve the pace car's `CarIdx` from session YAML (issue #773). Prefers the
 * direct `DriverInfo.PaceCarIdx` field, falls back to scanning
 * `DriverInfo.Drivers` for `CarIsPaceCar === 1`, and returns `null` when
 * neither resolves — the caller then tracks the player instead.
 *
 * @internal Exported for testing.
 */
export function resolvePaceCarIdx(sessionInfo: Record<string, unknown> | null): number | null {
  const driverInfo = sessionInfo?.DriverInfo as Record<string, unknown> | undefined;

  const direct = driverInfo?.PaceCarIdx;

  if (typeof direct === "number" && Number.isInteger(direct) && direct >= 0) return direct;

  const drivers = driverInfo?.Drivers;

  if (Array.isArray(drivers)) {
    for (const driver of drivers as Array<Record<string, unknown> | null>) {
      if (driver?.CarIsPaceCar === 1 && typeof driver.CarIdx === "number" && driver.CarIdx >= 0) {
        return driver.CarIdx;
      }
    }
  }

  return null;
}

const NO_PACE_CARS: ReadonlySet<number> = new Set();

/** By session-info object, as the roster is, so the per-tick read builds nothing. */
const paceCarsBySessionInfo = new WeakMap<object, ReadonlySet<number>>();

/**
 * Every pace car of the session: the cars marked `CarIsPaceCar`, and
 * `DriverInfo.PaceCarIdx`, which can disagree with the marks. Empty when
 * session info names none.
 */
export function resolvePaceCars(sessionInfo: Record<string, unknown> | null): ReadonlySet<number> {
  if (!sessionInfo) return NO_PACE_CARS;

  const cached = paceCarsBySessionInfo.get(sessionInfo);

  if (cached) return cached;

  const paceCars = new Set<number>();
  const drivers = (sessionInfo.DriverInfo as Record<string, unknown> | undefined)?.Drivers;

  // Read here rather than off the roster, which reads every field of every
  // row: one odd row would then cost each reader its pace cars.
  if (Array.isArray(drivers)) {
    for (const driver of drivers as Array<Record<string, unknown> | null>) {
      if (driver?.CarIsPaceCar === 1 && typeof driver.CarIdx === "number" && driver.CarIdx >= 0) {
        paceCars.add(driver.CarIdx);
      }
    }
  }

  const named = resolvePaceCarIdx(sessionInfo);

  if (named !== null) paceCars.add(named);

  paceCarsBySessionInfo.set(sessionInfo, paceCars);

  return paceCars;
}
