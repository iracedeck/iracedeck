import { describe, expect, it } from "vitest";

import * as barrel from "./index.js";
import * as testing from "./testing.js";
import { describeContext } from "./with-usage-counting.js";
import { WITHHELD_CALLOUTS } from "./withheld-callouts.js";

/**
 * The barrel is the production surface the plugin consumes, and
 * `@iracedeck/usage-data/testing` what only another package's test needs
 * (#1814, #1883). This file holds the two surfaces; that no production source
 * imports the entry is `scripts/testing-entries-test-only.test.mjs`'s.
 */
describe("usage-data's entries", () => {
  it("the barrel carries exactly the values the plugin consumes", () => {
    expect(Object.keys(barrel).sort()).toEqual(
      ["createUsageData", "resolveUsageDataPath", "usageKeyOf", "withUsageCounting"].sort(),
    );
  });

  it("the testing entry carries the modules' own describeContext and WITHHELD_CALLOUTS, and the barrel neither", () => {
    expect(Object.keys(testing).sort()).toEqual(["WITHHELD_CALLOUTS", "WITHHELD_EVENTS", "describeContext"]);
    expect(testing.describeContext).toBe(describeContext);
    expect(testing.WITHHELD_CALLOUTS).toBe(WITHHELD_CALLOUTS);
    expect(barrel).not.toHaveProperty("describeContext");
    expect(barrel).not.toHaveProperty("WITHHELD_CALLOUTS");
  });
});
