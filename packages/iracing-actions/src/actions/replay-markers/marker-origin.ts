/**
 * Where a replay marker came from (#1854), and how the two surfaces say it:
 * the dial's caption (`INCIDENT 2x` / `MANUAL`) and what the coloured band on a
 * key draws. Which marker each speaks of is `replay-markers-ops.ts`'s: the one
 * being reviewed on the dial (`reviewedMarkerOrigin`), the one the press acts
 * on for a key.
 *
 * Pure and free of the action class, so the website's icon gallery fills its
 * sample keys through the same function the device does.
 */
import { hexToGrayscale } from "@iracedeck/icon-composer";

import { type SwitchValueFrame, switchValueTemplateValues } from "../../shared/switch-target-value.js";

/**
 * A marker added at the driver's own incident, with the incident's total when
 * it was added (null when the file carries none that reads), or one placed by
 * hand.
 */
export type MarkerOrigin = { kind: "incident"; count: number | null } | { kind: "manual" };

/** The dial's caption for the marker being reviewed. */
export function markerOriginCaption(origin: MarkerOrigin): string {
  if (origin.kind === "manual") return "MANUAL";

  return origin.count === null ? "INCIDENT" : `INCIDENT ${origin.count}x`;
}

/**
 * The frame the incident icons give the count, in their own viewBox units:
 * the band across the marker (y 9 to 36) —
 * `packages/icons/replay-markers/{next,previous,delete}-incident.svg`.
 */
const COUNT_FRAME: SwitchValueFrame = { maxWidth: 30, cap: 23, centerY: 22.5 };

/** The dark ink for a light band. */
const DARK_INK = "#1a1a1a";
const LIGHT_INK = "#ffffff";

/** The perceived brightness (0 to 255) from which a band takes dark ink. */
const LIGHT_BAND_FROM = 150;

/**
 * The ink that reads on a band of `bandColor`. The band is the key's Graphic 2
 * slot, which the user can set to anything, so the count and the hand cannot
 * keep one fixed colour. A colour that is not a hex one takes light ink.
 */
function bandInk(bandColor: string | undefined): string {
  const grey = /^#([0-9a-f]{2})\1\1$/i.exec(hexToGrayscale(bandColor ?? ""))?.[1];

  return grey !== undefined && parseInt(grey, 16) >= LIGHT_BAND_FROM ? DARK_INK : LIGHT_INK;
}

/**
 * The `templateValues` an origin icon draws on its band: the ink, and on an
 * incident icon the count, fitted into the band (`INC` when it has none).
 * `bandColor` is the resolved Graphic 2 colour.
 */
export function originBadgeTemplateValues(origin: MarkerOrigin, bandColor: string | undefined): Record<string, string> {
  const ink = { bandTextColor: bandInk(bandColor) };

  if (origin.kind === "manual") return ink;

  return { ...ink, ...switchValueTemplateValues(COUNT_FRAME, origin.count === null ? "INC" : `${origin.count}x`) };
}
