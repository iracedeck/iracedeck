/** What the car has used per lap over its latest laps. */
export interface FuelUse {
  /** Liters per lap, or `null` with no lap to go by. */
  readonly average: number | null;
  /** The laps the average is over, fewer than asked for while the car hasn't driven them. */
  readonly laps: number;
}

/**
 * The average fuel use over the latest `windowLaps` of `usedPerLap` (liters per
 * lap, oldest first, only laps that count). Every key and callout that says an
 * average asks here, so the same laps always give the same figure (#2142). A
 * window below one lap, or no number, is one lap.
 */
export function averageFuelUse(usedPerLap: readonly number[], windowLaps: number): FuelUse {
  const window = Number.isFinite(windowLaps) ? Math.max(1, Math.floor(windowLaps)) : 1;
  const included = usedPerLap.slice(-window);

  if (included.length === 0) return { average: null, laps: 0 };

  return { average: included.reduce((sum, used) => sum + used, 0) / included.length, laps: included.length };
}
