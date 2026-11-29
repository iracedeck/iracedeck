import { describe, expect, it } from "vitest";

import { isTypecheckProbe, PROBE_BASENAME } from "./typecheck-probe.mjs";

describe("isTypecheckProbe (#1655)", () => {
  it("matches the probe by its exact basename, with either separator or none", () => {
    expect(isTypecheckProbe(`packages/fetch-utils/src/${PROBE_BASENAME}`)).toBe(true);
    expect(isTypecheckProbe(`C:\\repo\\packages\\website\\src\\${PROBE_BASENAME}`)).toBe(true);
    expect(isTypecheckProbe(PROBE_BASENAME)).toBe(true);
  });

  it("never matches a real file whose name only contains the probe's", () => {
    for (const file of [
      `packages/fetch-utils/src/x${PROBE_BASENAME}`,
      `packages/fetch-utils/src/${PROBE_BASENAME}.bak`,
      `packages/fetch-utils/src/${PROBE_BASENAME}/index.ts`,
      "packages/fetch-utils/src/fetch-utils.test.ts",
      "packages/fetch-utils/src/__typecheck_coverage_probe__.ts",
    ]) {
      expect(isTypecheckProbe(file), file).toBe(false);
    }
  });
});
