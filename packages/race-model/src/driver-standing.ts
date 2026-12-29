/** One place among all cars, and one in the driver's class. `null` is a place there isn't. */
export type Places = {
  readonly overall: number | null;
  readonly class: number | null;
};

/** The places a sim can give, and where the driver is in the session. */
export type DriverStandingInput = {
  isRace: boolean;
  /**
   * The driver has begun their own first lap of the race: past the green flag
   * and across the line. The run from the flag to the line isn't it.
   */
  hasBegunRacing: boolean;
  /** The starting grid, or `null` when the sim has none. */
  grid: Places | null;
  /** The live order's place. */
  live: Places;
  /** The sim's own standings, which can lag the race. */
  official: Places;
  /** The official result, or `null` until the driver has finished. */
  result: Places | null;
};

/**
 * Where the driver stands, for showing. Never what to compare with another
 * car's place: that is the live order's.
 *
 * Until the driver's first lap the grid stands, through the run from the green
 * flag to the line too: the live order is ranked over the cars that have
 * crossed it, and shuffles until the whole field has (#647). Once the driver
 * has finished, only the official result counts, since a car behind them can
 * still pass them on the cool-down lap (#1278). A place that result can't give
 * yet comes from the official standings, never from the live order. While
 * racing, a driver the live order doesn't rank has no place, and never the
 * official one instead.
 */
export function driverStanding({ isRace, hasBegunRacing, grid, live, official, result }: DriverStandingInput): Places {
  if (!isRace) return official;

  if (result) return { overall: result.overall ?? official.overall, class: result.class ?? official.class };

  return hasBegunRacing ? live : (grid ?? official);
}
