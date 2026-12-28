/**
 * How a driver's license, safety rating and iRating split into clips, shared
 * by every family that reads one out (issue #2110; the clips are #1199's).
 * Each function answers a `pool:` reference, or null for a value no clip says.
 */
import type { DriverRating, LicenseClass } from "@iracedeck/event-bus";

import { poolRef } from "../../dsl.js";
import type { VarDraw } from "../../interpreter.js";

export const DRIVER_RATING_GROUP = "driver-rating";
const SAFETY_RATING_GROUP = "safety-rating";
const IRATING_GROUP = "irating";

/** The highest safety rating there is a figure for, in tenths: iRacing's own ceiling is 4.99. */
const SAFETY_RATING_MAX_TENTHS = 49;

/** The highest iRating said as a figure, in hundreds; above it is "over ten K". */
const IRATING_MAX_HUNDREDS = 100;

const LICENSE_CLIPS: Record<LicenseClass, string> = {
  rookie: "license-r",
  d: "license-d",
  c: "license-c",
  b: "license-b",
  a: "license-a",
};

export const drawsOf = (group: string, bases: readonly string[]): readonly VarDraw[] =>
  bases.map((base) => ({ group, base }));

/** Every pool each readout can answer. */
export const LICENSE_DRAWS = drawsOf(DRIVER_RATING_GROUP, Object.values(LICENSE_CLIPS));
export const SAFETY_RATING_DRAWS = drawsOf(
  SAFETY_RATING_GROUP,
  Array.from({ length: SAFETY_RATING_MAX_TENTHS + 1 }, (_, i) => String(i)),
);
export const IRATING_DRAWS = drawsOf(IRATING_GROUP, [
  ...Array.from({ length: IRATING_MAX_HUNDREDS }, (_, i) => String(i + 1)),
  `over-${IRATING_MAX_HUNDREDS}`,
]);

/** The clip name of a safety rating: the rating in tenths, cut and not rounded; null above the scale. */
export function safetyRatingClip({ safetyRatingHundredths }: DriverRating): string | null {
  const tenths = Math.floor(safetyRatingHundredths / 10);

  return tenths <= SAFETY_RATING_MAX_TENTHS ? String(tenths) : null;
}

/**
 * The clip name of an iRating: the figure rounded to the nearest hundred, in
 * hundreds, or null when it rounds to nothing.
 */
export function iratingClip(irating: number): string | null {
  const hundreds = Math.floor((irating + 50) / 100);

  if (hundreds < 1) return null;

  return hundreds > IRATING_MAX_HUNDREDS ? `over-${IRATING_MAX_HUNDREDS}` : String(hundreds);
}

/** "B license," — null for a license that is none of the known classes. */
export function licenseRef(driver: DriverRating | null): string | null {
  return driver?.licenseClass ? poolRef(DRIVER_RATING_GROUP, LICENSE_CLIPS[driver.licenseClass]) : null;
}

/** "safety rating three point one." */
export function safetyRatingRef(driver: DriverRating | null): string | null {
  const clip = driver && safetyRatingClip(driver);

  return clip && poolRef(SAFETY_RATING_GROUP, clip);
}

/** "iRating four point four K." — null when the driver has none. */
export function iratingRef(driver: DriverRating | null): string | null {
  const clip = driver?.irating ? iratingClip(driver.irating) : null;

  return clip && poolRef(IRATING_GROUP, clip);
}
