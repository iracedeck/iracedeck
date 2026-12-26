/**
 * What the session's driver list says about the cars on the road (issues
 * #1515, #1981): which are spectators or the pace car, and who drives each.
 * One reading per session-info object, shared by the track-order gaps and the
 * cars-around-you step.
 */

/** The driver list as the road diffs read it. */
export type RoadRoster = {
  /** Car indices marked as spectators (`IsSpectator === 1`). */
  readonly spectators: ReadonlySet<number>;
  /** Car indices marked as the pace car (`CarIsPaceCar === 1`), which can disagree with `DriverInfo.PaceCarIdx`. */
  readonly paceCars: ReadonlySet<number>;
  /** Each car's `UserID`, where it is a positive number: it changes when a team swaps drivers. */
  readonly userIds: ReadonlyMap<number, number>;
};

const EMPTY_ROSTER: RoadRoster = { spectators: new Set(), paceCars: new Set(), userIds: new Map() };

/**
 * Rosters by session-info object. The controller hands out one parsed object
 * until the YAML changes, so each is built once per update rather than every
 * tick; a WeakMap lets a replaced object go.
 */
const rosterBySessionInfo = new WeakMap<object, RoadRoster>();

/** The session's roster; empty without session info or a driver list. */
export function resolveRoadRoster(sessionInfo: Record<string, unknown> | null): RoadRoster {
  if (!sessionInfo) return EMPTY_ROSTER;

  const cached = rosterBySessionInfo.get(sessionInfo);

  if (cached) return cached;

  const spectators = new Set<number>();
  const paceCars = new Set<number>();
  const userIds = new Map<number, number>();
  const drivers = (sessionInfo.DriverInfo as Record<string, unknown> | undefined)?.Drivers;

  if (Array.isArray(drivers)) {
    for (const driver of drivers as Array<Record<string, unknown> | null>) {
      const carIdx = driver?.CarIdx;

      if (!driver || typeof carIdx !== "number") continue;

      if (driver.IsSpectator === 1) spectators.add(carIdx);

      if (driver.CarIsPaceCar === 1) paceCars.add(carIdx);

      if (typeof driver.UserID === "number" && driver.UserID > 0) userIds.set(carIdx, driver.UserID);
    }
  }

  const roster = { spectators, paceCars, userIds };

  rosterBySessionInfo.set(sessionInfo, roster);

  return roster;
}
