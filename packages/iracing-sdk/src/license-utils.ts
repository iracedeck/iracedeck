/**
 * Each driver's license, safety rating and iRating, read from the session's
 * driver list (issue #1199). The one reading of these fields: a call about a
 * car near you, a briefing or a display must not parse them differently.
 * `DriverInfo.Drivers[]` is the only sign of how cleanly an opponent drives
 * that an official race exposes; their incident counts are hidden there.
 */

/** The license classes a driver list has been seen to carry. */
export type LicenseClass = "rookie" | "d" | "c" | "b" | "a";

/** A driver's ratings. The event bus carries a structurally identical type. */
export type DriverRating = {
  /** Null when the license is not one of the known letters: the rating still stands. */
  licenseClass: LicenseClass | null;
  /** The safety rating in hundredths: 291 is 2.91. Always positive. */
  safetyRatingHundredths: number;
  /** Null when the driver list carries none. */
  irating: number | null;
};

/**
 * The license's first token in `LicString`. What a Pro or Pro/WC license
 * prints there is unverified: no capture holds one.
 */
const LICENSE_CLASSES: ReadonlyMap<string, LicenseClass> = new Map([
  ["R", "rookie"],
  ["D", "d"],
  ["C", "c"],
  ["B", "b"],
  ["A", "a"],
]);

const NO_RATINGS: ReadonlyMap<number, DriverRating> = new Map();

/** One reading per session-info object: the controller hands out the same one until the YAML changes. */
const ratingsBySessionInfo = new WeakMap<object, ReadonlyMap<number, DriverRating>>();

/** The parts of one `LicString`, such as `"B 2.90"`; a part that cannot be read is null. */
export function parseLicenseString(value: unknown): {
  licenseClass: LicenseClass | null;
  safetyRatingHundredths: number | null;
} {
  // The YAML parser hands out a blank as null and a bare figure as a number,
  // which has lost its trailing zeros: 2.90 arrives as 2.9.
  const text = typeof value === "number" ? value.toFixed(2) : String(value ?? "").trim();
  const match = /^(?:(\S+)\s+)?(\d{1,2})\.(\d{2})$/.exec(text);

  if (!match) return { licenseClass: null, safetyRatingHundredths: null };

  return {
    licenseClass: LICENSE_CLASSES.get(match[1] ?? "") ?? null,
    safetyRatingHundredths: positiveInteger(Number(match[2]) * 100 + Number(match[3])),
  };
}

/**
 * Every rated driver by car index. The pace car, spectators and AI drivers
 * have none, nor has a driver whose safety rating is zero, missing, or given
 * as two different values.
 */
export function resolveDriverRatings(sessionInfo: Record<string, unknown> | null): ReadonlyMap<number, DriverRating> {
  if (!sessionInfo) return NO_RATINGS;

  const cached = ratingsBySessionInfo.get(sessionInfo);

  if (cached) return cached;

  const ratings = new Map<number, DriverRating>();
  const drivers = (sessionInfo.DriverInfo as Record<string, unknown> | undefined)?.Drivers;

  if (Array.isArray(drivers)) {
    for (const driver of drivers as Array<Record<string, unknown> | null>) {
      if (!driver || typeof driver.CarIdx !== "number") continue;

      // The roster's own flag: `DriverInfo.PaceCarIdx` can name another car.
      if (driver.CarIsPaceCar === 1 || driver.IsSpectator === 1 || driver.CarIsAI === 1) continue;

      const rating = readRating(driver);

      if (rating) ratings.set(driver.CarIdx, rating);
    }
  }

  ratingsBySessionInfo.set(sessionInfo, ratings);

  return ratings;
}

function readRating(driver: Record<string, unknown>): DriverRating | null {
  const { licenseClass, safetyRatingHundredths: printed } = parseLicenseString(driver.LicString);
  const level = positiveInteger(driver.LicSubLevel);

  // The two carry one figure, so a disagreement means neither can be trusted.
  if (printed !== null && level !== null && Math.abs(printed - level) > 1) return null;

  const safetyRatingHundredths = printed ?? level;

  if (safetyRatingHundredths === null) return null;

  return { licenseClass, safetyRatingHundredths, irating: positiveInteger(driver.IRating) };
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}
