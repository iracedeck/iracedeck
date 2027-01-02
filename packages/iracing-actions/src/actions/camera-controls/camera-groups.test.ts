import { describe, expect, it } from "vitest";

import {
  CAMERA_GROUPS_SETTING_KEY,
  CHANGE_CAMERA_GROUPS,
  DEFAULT_CAMERA_GROUPS,
  DEFAULT_ENABLED_GROUPS,
  normalizeSessionGroups,
  parseGroupSubset,
  resolveSessionGroups,
} from "./camera-groups.js";

/** A session's groups, numbered in an order of the sim's own. */
const session = (...names: string[]) => names.map((groupName, at) => ({ groupNum: at + 4, groupName }));

describe("the camera groups the settings offer", () => {
  it("should have correct setting key", () => {
    expect(CAMERA_GROUPS_SETTING_KEY).toBe("cameraGroupSubset");
  });

  it("should have default camera groups", () => {
    expect(DEFAULT_CAMERA_GROUPS).toContain("Nose");
    expect(DEFAULT_CAMERA_GROUPS).toContain("TV1");
    expect(DEFAULT_CAMERA_GROUPS).toContain("Chase");
    expect(DEFAULT_CAMERA_GROUPS.length).toBeGreaterThan(10);
  });

  it("should have default enabled groups as subset of all groups", () => {
    for (const group of DEFAULT_ENABLED_GROUPS) {
      expect(DEFAULT_CAMERA_GROUPS).toContain(group);
    }
  });

  it("maps every camera group exactly once, numbered 1 to the group count", () => {
    expect(Object.keys(CHANGE_CAMERA_GROUPS).map(Number)).toEqual(
      Array.from({ length: DEFAULT_CAMERA_GROUPS.length }, (_, i) => i + 1),
    );
    expect(new Set(Object.values(CHANGE_CAMERA_GROUPS))).toEqual(new Set(DEFAULT_CAMERA_GROUPS));
  });

  it("appends the five groups added in #958 at 21-25 without renumbering the first twenty", () => {
    expect(CHANGE_CAMERA_GROUPS[21]).toBe("TV Static");
    expect(CHANGE_CAMERA_GROUPS[22]).toBe("TV Mixed");
    expect(CHANGE_CAMERA_GROUPS[23]).toBe("TV4");
    expect(CHANGE_CAMERA_GROUPS[24]).toBe("Spotter");
    expect(CHANGE_CAMERA_GROUPS[25]).toBe("Spectator");
    expect(CHANGE_CAMERA_GROUPS[16]).toBe("Pit Lane 2");
  });

  it("leaves the five groups added in #958 out of the default cycle subset", () => {
    for (const name of ["TV Static", "TV Mixed", "TV4", "Spotter", "Spectator"]) {
      expect(DEFAULT_CAMERA_GROUPS).toContain(name);
      expect(DEFAULT_ENABLED_GROUPS).not.toContain(name);
    }
  });

  it("should have correct names for known groups", () => {
    expect(CHANGE_CAMERA_GROUPS[1]).toBe("Nose");
    expect(CHANGE_CAMERA_GROUPS[9]).toBe("Cockpit");
    expect(CHANGE_CAMERA_GROUPS[17]).toBe("TV1");
    expect(CHANGE_CAMERA_GROUPS[20]).toBe("Scenic");
  });
});

describe("parseGroupSubset", () => {
  it("returns the enabled names from a JSON string", () => {
    expect(parseGroupSubset(JSON.stringify({ groups: { Nose: true, Cockpit: false, Chase: true } }))).toEqual([
      "Nose",
      "Chase",
    ]);
  });

  it("returns undefined for a missing / unparseable value", () => {
    expect(parseGroupSubset(undefined)).toBeUndefined();
    expect(parseGroupSubset("not json")).toBeUndefined();
    expect(parseGroupSubset({})).toBeUndefined();
  });

  it("rejects malformed groups shapes instead of reading them as valid subsets", () => {
    // A string would otherwise yield numeric character keys via Object.entries,
    // silently disabling every camera instead of falling back.
    expect(parseGroupSubset({ groups: "Nose" })).toBeUndefined();
    expect(parseGroupSubset({ groups: ["Nose", "Chase"] })).toBeUndefined();
    expect(parseGroupSubset({ groups: 5 })).toBeUndefined();
    expect(parseGroupSubset(JSON.stringify({ groups: "Nose" }))).toBeUndefined();
  });

  it("only counts strict-true values as enabled", () => {
    expect(parseGroupSubset({ groups: { Nose: true, Cockpit: "true", Chase: 1, TV1: false } })).toEqual(["Nose"]);
  });

  it("keeps an all-disabled map distinct from a malformed one", () => {
    // {} and all-false are VALID subsets (nothing enabled) — not a fallback.
    expect(parseGroupSubset({ groups: {} })).toEqual([]);
    expect(parseGroupSubset({ groups: { Nose: false } })).toEqual([]);
  });
});

describe("a session's groups", () => {
  it("get the names the settings use, and keep the sim's numbers (#958)", () => {
    expect(normalizeSessionGroups(session("Pit Lane", "Pit Lane2"))).toEqual(session("Pit Lane", "Pit Lane 2"));
  });

  it("are the ones a list names in any case, each once and in the session's order (#1653)", () => {
    const groups = session("Nose", "DynamicTV", "Chase");

    expect(resolveSessionGroups(["chase", "dynamictv", "DynamicTV"], groups)).toEqual({
      groups: [groups[1], groups[2]],
      missing: [],
      ambiguous: [],
    });
  });

  it("tells the names it lacks from the ones it can't tell apart", () => {
    const groups = session("Pit", "PIT", "TV1");

    expect(resolveSessionGroups(["pit", "PIT", "Blimp"], groups)).toEqual({
      groups: [groups[1]],
      missing: ["Blimp"],
      ambiguous: ["pit"],
    });
  });
});
