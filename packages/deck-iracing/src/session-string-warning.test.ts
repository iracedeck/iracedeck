import { HEALTHY_SESSION_INFO } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { evaluateSessionStringWarning, SESSION_STRING_WARNING_ID } from "./session-string-warning.js";

describe("evaluateSessionStringWarning (#1916)", () => {
  it.each([
    ["a repaired string", { repairedKeys: ["DriverInfo.Drivers[].AbbrevName"], failed: null, legacyMode: true }],
    ["a string that did not parse", { repairedKeys: [], failed: "Unexpected token", legacyMode: true }],
  ])("warns about %s, naming the setting and the file", (_case, health) => {
    const warning = evaluateSessionStringWarning(health);

    expect(warning).toMatchObject({ id: SESSION_STRING_WARNING_ID, level: "warning" });
    expect(warning?.message).toContain("irsdkUTF8SessionStr=1");
    expect(warning?.message).toContain("Documents\\iRacing\\app.ini");
  });

  it("never names the setting for a string already in the newer format", () => {
    expect(evaluateSessionStringWarning({ repairedKeys: ["A.B"], failed: null, legacyMode: false })).toBeNull();

    const failed = evaluateSessionStringWarning({ repairedKeys: [], failed: "Unexpected token", legacyMode: false });

    expect(failed?.message).toContain("Take Snapshot");
    expect(failed?.message).not.toContain("app.ini");
  });

  it("says nothing about a string that needed nothing", () => {
    expect(evaluateSessionStringWarning(HEALTHY_SESSION_INFO)).toBeNull();
  });
});
