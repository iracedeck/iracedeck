import { getGlobalSettings } from "@iracedeck/settings";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CameraControlsSettings,
  CameraGroupField,
  CameraGroupNameField,
  changeCameraGroupName,
  CycleIconModeField,
  getEnabledGroupNames,
  MAX_CAMERA_GROUP,
} from "./camera-controls-settings.js";
import { CAMERA_GROUPS_SETTING_KEY, CHANGE_CAMERA_GROUPS, DEFAULT_ENABLED_GROUPS } from "./camera-groups.js";

vi.mock("@iracedeck/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/settings")>()),
  getGlobalSettings: vi.fn(() => ({})),
}));

const store = (settings: Record<string, unknown>): void => {
  vi.mocked(getGlobalSettings).mockReturnValue(settings as never);
};

beforeEach(() => store({}));

describe("getEnabledGroupNames", () => {
  it("should use per-action setting when provided", () => {
    const result = getEnabledGroupNames(JSON.stringify({ groups: { Nose: true, TV1: true } }));
    expect(result).toContain("Nose");
    expect(result).toContain("TV1");
    expect(result).toHaveLength(2);
  });

  it("should fall back to legacy global setting when no per-action setting", () => {
    store({
      [CAMERA_GROUPS_SETTING_KEY]: { groups: { Cockpit: true, Chase: true } },
    });
    const result = getEnabledGroupNames(undefined);
    expect(result).toContain("Cockpit");
    expect(result).toContain("Chase");
    expect(result).toHaveLength(2);
  });

  it("should return DEFAULT_ENABLED_GROUPS when neither per-action nor global setting exists", () => {
    store({});
    expect(getEnabledGroupNames(undefined)).toEqual(DEFAULT_ENABLED_GROUPS);
  });

  it("should prefer per-action setting over global setting", () => {
    store({
      [CAMERA_GROUPS_SETTING_KEY]: { groups: { Cockpit: true } },
    });
    const result = getEnabledGroupNames(JSON.stringify({ groups: { TV1: true, TV2: true } }));
    expect(result).toContain("TV1");
    expect(result).toContain("TV2");
    expect(result).toHaveLength(2);
  });

  it("should return empty array when per-action setting has all groups disabled", () => {
    store({
      [CAMERA_GROUPS_SETTING_KEY]: { groups: { Cockpit: true } },
    });
    const result = getEnabledGroupNames(JSON.stringify({ groups: { Nose: false, TV1: false } }));
    expect(result).toEqual([]);
  });
});

describe("camera-group settings fields (#958, #959)", () => {
  it("bounds Change Camera by the map, so every mapped group is storable", () => {
    expect(MAX_CAMERA_GROUP).toBe(25);

    for (let group = 1; group <= 25; group++) {
      expect(CameraGroupField.parse(group)).toBe(group);
    }

    expect(CameraGroupField.parse("23")).toBe(23);
  });

  it("degrades an unknown Change Camera value to Cockpit instead of failing the parse", () => {
    for (const junk of [0, 26, 99, "abc", 2.5, null]) {
      expect(CameraGroupField.parse(junk)).toBe(9);
    }

    expect(CameraGroupField.parse(undefined)).toBe(9);
  });

  it("defaults Icon Shows to the next camera and degrades junk to it", () => {
    expect(CycleIconModeField.parse(undefined)).toBe("next");
    expect(CycleIconModeField.parse("current")).toBe("current");
    expect(CycleIconModeField.parse("name-only")).toBe("next");
  });

  it("keeps a key's mode, direction and subset when its Change Camera value is unknown", () => {
    const subset = JSON.stringify({ groups: { Spotter: true } });
    const parsed = CameraControlsSettings.parse({
      target: "cycle-camera",
      direction: "previous",
      cameraGroupSubset: subset,
      cameraGroup: 99,
    });

    expect(parsed).toMatchObject({
      target: "cycle-camera",
      direction: "previous",
      cameraGroupSubset: subset,
      cameraGroup: 9,
    });
  });

  it("parses Icon Shows through the action's fields: next by default, current kept, junk degraded", () => {
    expect(CameraControlsSettings.parse({}).cycleIconMode).toBe("next");
    expect(CameraControlsSettings.parse({ cycleIconMode: "current" }).cycleIconMode).toBe("current");
    expect(CameraControlsSettings.parse({ target: "cycle-camera", cycleIconMode: 7 })).toMatchObject({
      target: "cycle-camera",
      cycleIconMode: "next",
    });
  });
});

describe("Change Camera's stored group name (#1653)", () => {
  it("parses a missing or empty name to empty, and trims a typed one", () => {
    expect(CameraGroupNameField.parse(undefined)).toBe("");
    expect(CameraGroupNameField.parse("")).toBe("");
    expect(CameraGroupNameField.parse("   ")).toBe("");
    expect(CameraGroupNameField.parse("  DynamicTV  ")).toBe("DynamicTV");
  });

  it("degrades a junk name to empty without resetting the key", () => {
    for (const junk of [7, null, {}, ["TV1"], true]) {
      expect(CameraGroupNameField.parse(junk)).toBe("");
    }

    expect(
      CameraControlsSettings.parse({ target: "change-camera", cameraGroup: 17, cameraGroupName: 42 }),
    ).toMatchObject({
      target: "change-camera",
      cameraGroup: 17,
      cameraGroupName: "",
    });
  });

  it("resolves a key saved with only a number exactly as before", () => {
    for (const [num, group] of Object.entries(CHANGE_CAMERA_GROUPS)) {
      const parsed = CameraControlsSettings.parse({ target: "change-camera", cameraGroup: Number(num) });

      expect(parsed.cameraGroupName).toBe("");
      expect(changeCameraGroupName(parsed)).toBe(group);
    }

    expect(changeCameraGroupName(CameraControlsSettings.parse({ target: "change-camera" }))).toBe("Cockpit");
  });

  it("lets a stored name win over the number, and reads a blank one as no name", () => {
    expect(changeCameraGroupName({ cameraGroup: 9, cameraGroupName: "TV1" })).toBe("TV1");
    expect(changeCameraGroupName({ cameraGroup: 9, cameraGroupName: "DynamicTV" })).toBe("DynamicTV");
    expect(changeCameraGroupName({ cameraGroup: 17, cameraGroupName: "   " })).toBe("TV1");
    expect(changeCameraGroupName({ cameraGroup: 17 })).toBe("TV1");
  });

  it("canonicalises a stored Pit Lane2", () => {
    expect(changeCameraGroupName({ cameraGroup: 9, cameraGroupName: "Pit Lane2" })).toBe("Pit Lane 2");
  });
});

describe("settings", () => {
  it("defaults to In order with no list stored, which reads as TV1, TV2 and TV3", () => {
    const parsed = CameraControlsSettings.parse({ target: "auto-group" });

    expect(parsed.autoGroupPick).toBe("in-order");
    expect(parsed.autoGroupSubset).toBeUndefined();
  });

  it("keeps the key's mode when either field holds junk", () => {
    const parsed = CameraControlsSettings.parse({
      target: "auto-group",
      autoGroupSubset: 42,
      autoGroupPick: "sideways",
    });

    expect(parsed.target).toBe("auto-group");
    expect(parsed.autoGroupPick).toBe("in-order");
    expect(parsed.autoGroupSubset).toBeUndefined();
  });

  it("keeps a stored list and Random", () => {
    const subset = { groups: { Chase: true } };
    const parsed = CameraControlsSettings.parse({
      target: "auto-group",
      autoGroupSubset: subset,
      autoGroupPick: "random",
    });

    expect(parsed.autoGroupSubset).toEqual(subset);
    expect(parsed.autoGroupPick).toBe("random");
  });
});
