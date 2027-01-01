import { describe, expect, it } from "vitest";

import { matchCameraGroup, resolveCameraGroups, stepCameraGroup } from "./camera-groups.js";

const GROUPS = ["Nose", "Cockpit", "TV1", "DynamicTV", "Pit Lane 2", "Chase"];

describe("matchCameraGroup", () => {
  it.each([
    ["Cockpit", 1],
    ["cockpit", 1],
    ["dynamictv", 3],
    ["Pit Lane2", 4],
    ["PIT LANE2", 4],
  ])("finds %s", (name, index) => {
    expect(matchCameraGroup(GROUPS, name)).toEqual({ kind: "found", index });
  });

  it("finds the group a name stored with its accented letters lost names (#1916)", () => {
    const groups = ["Caméra", "Gründe", "Grande"];

    expect(matchCameraGroup(groups, "Cam\ufffdra")).toEqual({ kind: "found", index: 0 });
    expect(matchCameraGroup(groups, "Gr\ufffdnde")).toEqual({ kind: "found", index: 1 });
    expect(matchCameraGroup(groups, "Cam\ufffdras")).toEqual({ kind: "absent" });
  });

  it("finds nothing for a group the session lacks", () => {
    expect(matchCameraGroup(GROUPS, "TV4")).toEqual({ kind: "absent" });
  });

  it("chooses between groups that differ only in case by the exact name alone", () => {
    const groups = ["Drone", "DRONE"];

    expect(matchCameraGroup(groups, "DRONE")).toEqual({ kind: "found", index: 1 });
    expect(matchCameraGroup(groups, "drone")).toEqual({ kind: "ambiguous", indexes: [0, 1] });
  });
});

describe("resolveCameraGroups", () => {
  it("gives each group once, in the session's order, and says which names it could not choose for", () => {
    expect(resolveCameraGroups([...GROUPS, "chase"], ["TV1", "nose", "Nose", "TV4", "CHASE"])).toEqual({
      indexes: [0, 2],
      ambiguous: ["CHASE"],
    });
  });
});

describe("stepCameraGroup", () => {
  const step = (current: string | null, direction: "next" | "previous", names = ["Cockpit", "TV1", "Chase"]) => {
    const index = stepCameraGroup(GROUPS, current === null ? -1 : GROUPS.indexOf(current), names, direction);

    return index === null ? null : GROUPS[index];
  };

  it("steps either way and round at the ends", () => {
    expect(step("Cockpit", "next")).toBe("TV1");
    expect(step("Cockpit", "previous")).toBe("Chase");
    expect(step("Chase", "next")).toBe("Cockpit");
  });

  it("goes to the nearest from a group that is not among them", () => {
    expect(step("DynamicTV", "next")).toBe("Chase");
    expect(step("DynamicTV", "previous")).toBe("TV1");
  });

  it("starts at the end it comes from when the current group isn't known", () => {
    expect(step(null, "next")).toBe("Cockpit");
    expect(step(null, "previous")).toBe("Chase");
  });

  it("stays on the only group there is, and leads nowhere with none", () => {
    expect(step("TV1", "next", ["TV1"])).toBe("TV1");
    expect(step("TV1", "next", ["TV4"])).toBeNull();
    expect(step("TV1", "next", [])).toBeNull();
  });
});
