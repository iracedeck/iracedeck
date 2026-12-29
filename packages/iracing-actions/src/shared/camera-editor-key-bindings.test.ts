/** Which key each camera editor "+" and "-" sends by default, pinned to iRacing's own Camera tool. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { CAMERA_EDITOR_SWAPPED_BINDING_DEFAULTS } from "../actions/camera-editor-adjustments/swapped-binding-defaults.js";

type BindingRow = { default?: string; setting: string };

const rows = (
  JSON.parse(readFileSync(new URL("../actions/data/key-bindings.json", import.meta.url), "utf8")) as Record<
    string,
    BindingRow[]
  >
).cameraEditorAdjustments;

function defaultOf(setting: string): string | undefined {
  return rows.find((row) => row.setting === setting)?.default;
}

describe("the camera editor defaults in key-bindings.json", () => {
  it.each([
    // Latitude's sign is ours: "+" is Move Right, as Yaw "+" is Look Right.
    ["camEditLatitude", "D", "A"],
    ["camEditLongitude", "W", "S"],
    ["camEditAltitude", "Alt+W", "Alt+S"],
    ["camEditYaw", "Ctrl+D", "Ctrl+A"],
    ["camEditPitch", "Ctrl+W", "Ctrl+S"],
    ["camEditFovZoom", "[", "]"],
    ["camEditKeyStep", "=", "-"],
    ["camEditVanishX", "Ctrl+X", "Alt+X"],
    ["camEditVanishY", "Ctrl+Y", "Alt+Y"],
    ["camEditBlimpRadius", "Ctrl+G", "Ctrl+H"],
    ["camEditBlimpVelocity", "Alt+G", "Alt+H"],
    ["camEditMicGain", "Alt+Up", "Alt+Down"],
    ["camEditFNumber", "Alt+I", "Alt+U"],
    ["camEditFocusDepth", "Ctrl+I", "Ctrl+U"],
  ])("%s: + sends %s and - sends %s", (setting, increase, decrease) => {
    expect(defaultOf(`${setting}Increase`)).toBe(increase);
    expect(defaultOf(`${setting}Decrease`)).toBe(decrease);
  });

  it("migrates exactly the pairs whose old defaults are today's the other way round (#2192)", () => {
    expect(CAMERA_EDITOR_SWAPPED_BINDING_DEFAULTS).toHaveLength(9);

    for (const { first, second } of CAMERA_EDITOR_SWAPPED_BINDING_DEFAULTS) {
      expect(first.setting).toMatch(/Increase$/);
      expect(second.setting).toBe(first.setting.replace(/Increase$/, "Decrease"));
      expect(defaultOf(first.setting), first.setting).toBe(second.oldDefault);
      expect(defaultOf(second.setting), second.setting).toBe(first.oldDefault);
    }
  });
});
