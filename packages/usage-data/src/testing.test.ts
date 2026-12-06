import { describe, expect, it } from "vitest";

import * as barrel from "./index.js";
import * as testing from "./testing.js";
import { describeContext } from "./with-usage-counting.js";

/**
 * The barrel is the production surface the plugin consumes, and
 * `@iracedeck/usage-data/testing` the one function another package's test
 * needs (#1814). This file holds the two surfaces; that no production source
 * imports the entry is `scripts/testing-entries-test-only.test.mjs`'s.
 */
describe("usage-data's entries", () => {
  it("the barrel carries exactly the values the plugin consumes", () => {
    expect(Object.keys(barrel).sort()).toEqual(
      ["createUsageData", "resolveUsageDataPath", "usageKeyOf", "withUsageCounting"].sort(),
    );
  });

  it("the testing entry carries describeContext, the module's own, and the barrel does not", () => {
    expect(Object.keys(testing)).toEqual(["describeContext"]);
    expect(testing.describeContext).toBe(describeContext);
    expect(barrel).not.toHaveProperty("describeContext");
  });
});
