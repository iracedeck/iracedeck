import { describe, expect, it } from "vitest";

import { foldCameraGroupName, normalizeCameraGroupName } from "./camera-group-name.js";

describe("normalizeCameraGroupName (#1653)", () => {
  it("maps the legacy Pit Lane2 spelling to Pit Lane 2", () => {
    expect(normalizeCameraGroupName("Pit Lane2")).toBe("Pit Lane 2");
  });

  it("returns every other name as it is, without trimming or case changes", () => {
    for (const name of ["Pit Lane 2", "DynamicTV", "dynamictv", " TV1 ", "constructor", "__proto__", "toString"]) {
      expect(normalizeCameraGroupName(name)).toBe(name);
    }
  });
});

describe("foldCameraGroupName (#1653)", () => {
  it("lower-cases a name and maps the legacy spelling in any case", () => {
    expect(foldCameraGroupName("DynamicTV")).toBe("dynamictv");
    expect(foldCameraGroupName("pit lane2")).toBe("pit lane 2");
    expect(foldCameraGroupName("PIT LANE 2")).toBe("pit lane 2");
  });

  it("answers own entries only, never a prototype member", () => {
    for (const name of ["constructor", "__proto__", "toString"])
      expect(foldCameraGroupName(name)).toBe(name.toLowerCase());
  });
});
