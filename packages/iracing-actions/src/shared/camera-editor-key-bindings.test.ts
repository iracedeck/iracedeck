/** Which key each camera editor "+" and "-" sends by default, pinned to iRacing's own Camera tool. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
});
