/**
 * Pure wind math, sim-neutral (#947, #2142): the wind relative to the car,
 * compass names, and speeds in the unit a driver picks.
 *
 * A bearing here is degrees clockwise from north. The wind's bearing is where
 * it blows FROM, the meteorological convention; the car's is where its nose
 * points. Both turn the same way, which is what makes subtracting them
 * meaningful. A speed is m/s. Turning a sim's own angles into these is the
 * sim package's work.
 */

/** Wind speed units offered to the user. `ms` is the internal unit. */
export type WindSpeedUnit = "ms" | "kmh" | "mph";

/** Metres per second → kilometres per hour. */
const MPS_TO_KMH = 3.6;

/** Metres per second → miles per hour. */
const MPS_TO_MPH = 2.23694;

/** Display suffix per unit. */
const WIND_SPEED_UNIT_LABELS: Record<WindSpeedUnit, string> = {
  ms: "m/s",
  kmh: "km/h",
  mph: "mph",
};

/**
 * The 16-point compass, indexed clockwise from north. Index maps to a bearing
 * of `index * 22.5` degrees.
 */
export const COMPASS_POINTS = [
  "N",
  "NNE",
  "NE",
  "ENE",
  "E",
  "ESE",
  "SE",
  "SSE",
  "S",
  "SSW",
  "SW",
  "WSW",
  "W",
  "WNW",
  "NW",
  "NNW",
] as const;

export type CompassPoint = (typeof COMPASS_POINTS)[number];

/** Normalizes any degree value into `[0, 360)`. */
export function normalizeDegrees(degrees: number): number {
  return ((degrees % 360) + 360) % 360;
}

/** Normalizes any degree value into `(-180, 180]`. */
export function normalizeSignedDegrees(degrees: number): number {
  const wrapped = normalizeDegrees(degrees);

  return wrapped > 180 ? wrapped - 360 : wrapped;
}

/** True when an angle or a speed is a usable reading. */
function isUsable(value: number | null): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * The direction the wind PUSHES the car, as a signed angle in degrees relative
 * to the car's nose — the quantity a driver-facing arrow should point at.
 *
 * - `0` — the wind pushes the car forward (tailwind)
 * - `±180` — the wind pushes the car backward (headwind)
 * - `+90` — the wind pushes the car to its right (blowing in from the left)
 * - `-90` — the wind pushes the car to its left (blowing in from the right)
 *
 * Derived by taking the wind SOURCE bearing relative to the nose
 * (valid because both are clockwise bearings) and
 * rotating it by 180° to convert "where it comes from" into "where it pushes".
 *
 * Returns `null` when either is not available — the caller
 * renders a blank rather than a misleading zero.
 *
 * @param windBearing - Degrees clockwise from north the wind blows from
 * @param heading - Degrees clockwise from north the car's nose points
 */
export function relativeWindAngle(windBearing: number | null, heading: number | null): number | null {
  if (!isUsable(windBearing) || !isUsable(heading)) return null;

  return normalizeSignedDegrees(windBearing - heading + 180);
}

/**
 * The 16-point compass name for a bearing in degrees ("N", "ESE", …).
 * Returns `null` for a missing or non-finite bearing.
 */
export function compassPoint(bearing: number | null): CompassPoint | null {
  if (!isUsable(bearing)) return null;

  const index = Math.round(normalizeDegrees(bearing) / 22.5) % COMPASS_POINTS.length;

  return COMPASS_POINTS[index] ?? null;
}

/**
 * Converts a wind speed from m/s into the requested unit.
 * Returns `null` when the input is missing or non-finite.
 */
export function convertWindSpeed(speed: number | null, unit: WindSpeedUnit): number | null {
  if (!isUsable(speed)) return null;

  if (unit === "kmh") return speed * MPS_TO_KMH;

  if (unit === "mph") return speed * MPS_TO_MPH;

  return speed;
}

/** The display suffix for a wind speed unit ("m/s", "km/h", "mph"). */
export function windSpeedUnitLabel(unit: WindSpeedUnit): string {
  return WIND_SPEED_UNIT_LABELS[unit];
}

/**
 * A wind speed formatted for display with its suffix (e.g. `"11 km/h"`).
 *
 * m/s always keeps one decimal: it is the finest-grained of the three units,
 * so whole-number rounding would collapse a light breeze to `"0 m/s"` and lose
 * the distinction between a calm and a gusty session. km/h and mph are coarse
 * enough that a decimal adds width without adding information, so they round
 * to whole units.
 *
 * Returns `null` when the speed is unavailable, so the caller can blank the
 * key rather than print a placeholder number.
 */
export function formatWindSpeed(speed: number | null, unit: WindSpeedUnit): string | null {
  const converted = convertWindSpeed(speed, unit);

  if (converted === null) return null;

  const rounded = unit === "ms" ? converted.toFixed(1) : String(Math.round(converted));

  return `${rounded} ${windSpeedUnitLabel(unit)}`;
}

/**
 * True when the wind rounds away to nothing at the display precision of
 * `unit` — i.e. {@link formatWindSpeed} would read "0 km/h" / "0.0 m/s".
 *
 * A direction is meaningless at that point, so callers should suppress the
 * arrow rather than draw a confident heading over a zero reading. Note the
 * threshold is unit-dependent: 0.1 m/s is calm in km/h (0.36 → "0 km/h") but
 * not in m/s ("0.1 m/s").
 */
export function isCalmWind(speed: number | null, unit: WindSpeedUnit): boolean {
  const converted = convertWindSpeed(speed, unit);

  if (converted === null) return false;

  return unit === "ms" ? Number(converted.toFixed(1)) === 0 : Math.round(converted) === 0;
}
