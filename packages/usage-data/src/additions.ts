/**
 * What was added to the collected data after usage data shipped in 3.11.0
 * (#1980). The user's yes covers one purpose and four kinds of data, so an
 * addition within them is never asked about, but always told: the Privacy
 * page lists every one, and the Usage data card those newer than the yes.
 *
 * `scripts/usage-data-additions.test.mjs` holds this list to the report
 * schemas (a field 3.11.0 did not have must be named by an entry) and to the
 * Privacy page's "What has been added" section, line for line.
 */
import type { UsageDataAdditionNotice } from "@iracedeck/app-constants";

import { isNewerVersion } from "./version.js";

export interface UsageDataAddition extends UsageDataAdditionNotice {
  /** The release that first collects it, `X.Y.Z` with no pre-release. */
  readonly version: string;
  /** One plain sentence for users: no Markdown, since the page and the card both show it as it is. */
  readonly text: string;
  /**
   * The envelope's key paths it covers, as `schemaKeyPaths` spells them, such
   * as `sessionReports.raceEvents`; a new object is named with every key in it.
   */
  readonly fields: readonly string[];
}

/** Every addition, newest first: the order both places show them in. */
export const USAGE_DATA_ADDITIONS: readonly UsageDataAddition[] = Object.freeze([
  {
    version: "3.12.0",
    text: "For races, the session note says how many stops took fuel, how many changed tires, and roughly how many 1x, 2x and 4x incidents you had.",
    fields: [
      "sessionReports.raceEvents",
      "sessionReports.raceEvents.refuelStops",
      "sessionReports.raceEvents.tireStops",
      "sessionReports.raceEvents.incidents1x",
      "sessionReports.raceEvents.incidents2x",
      "sessionReports.raceEvents.incidents4x",
    ],
  },
]);

/**
 * The additions newer than `askedVersion`, the version the user last answered
 * in. All of them when that is not a version: telling too much is harmless,
 * and leaving one out would break the promise that each is told.
 */
export function additionsSince(
  additions: readonly UsageDataAddition[],
  askedVersion: unknown,
): readonly UsageDataAdditionNotice[] {
  return additions
    .filter(({ version }) => typeof askedVersion !== "string" || isNewerVersion(version, askedVersion))
    .map(({ version, text }) => ({ version, text }));
}
