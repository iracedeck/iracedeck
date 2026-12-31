import type { CameraState } from "@iracedeck/sim-contract";
import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it, vi } from "vitest";

import { keyNeeds, showKey } from "./camera-controls-key.js";
import { CameraControlsSettings } from "./camera-controls-settings.js";

vi.mock("@iracedeck/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/settings")>()),
  getGlobalSettings: () => ({}),
}));

const GROUPS = ["Nose", "Cockpit", "TV1", "Pit Lane2", "Drone"];

const shown = (settings: Record<string, unknown>, camera: Partial<CameraState> | null, runsAutoGroup = false) =>
  showKey(camera && simState({ camera }), CameraControlsSettings.parse(settings), { runsAutoGroup });

const subset = (...names: string[]) => ({ groups: Object.fromEntries(names.map((name) => [name, true])) });

describe("Change Camera", () => {
  const change = (settings: Record<string, unknown>, groups: readonly string[] | null = GROUPS) =>
    shown({ target: "change-camera", ...settings }, { groups }).isUnavailable;

  it("is greyed when the session has no such group, custom or not (#1653)", () => {
    expect(change({ cameraGroupName: "Blimp" })).toBe(true);
    expect(change({ cameraGroup: 9 })).toBe(false);
    expect(change({ cameraGroup: 9 }, ["Nose"])).toBe(true);
  });

  it("takes a name in any case, and iRacing's own spelling of Pit Lane 2", () => {
    expect(change({ cameraGroupName: "drone" })).toBe(false);
    expect(change({ cameraGroupName: "Pit Lane 2" })).toBe(false);
  });

  it("is greyed for a name that fits several groups but for its case", () => {
    expect(change({ cameraGroupName: "DRONE" }, ["Drone", "drone"])).toBe(true);
    expect(change({ cameraGroupName: "drone" }, ["Drone", "drone"])).toBe(false);
  });

  it("is never greyed while the groups aren't known", () => {
    expect(change({ cameraGroupName: "Blimp" }, null)).toBe(false);
    expect(shown({ target: "change-camera", cameraGroupName: "Blimp" }, null).isUnavailable).toBe(false);
  });
});

describe("Cycle Camera (#959)", () => {
  const cycle = (settings: Record<string, unknown>, camera: Partial<CameraState> | null) =>
    shown({ target: "cycle-camera", cameraGroupSubset: subset("Nose", "TV1", "drone"), ...settings }, camera);

  it("shows the group its press leads to, either way", () => {
    expect(cycle({}, { group: "TV1", groups: GROUPS }).group).toBe("Drone");
    expect(cycle({ direction: "previous" }, { group: "TV1", groups: GROUPS }).group).toBe("Nose");
    // From a group it doesn't go through itself.
    expect(cycle({}, { group: "Cockpit", groups: GROUPS }).group).toBe("TV1");
  });

  it("shows its grid when it can't tell, and is not greyed", () => {
    const grid = { group: null, isUnavailable: false };

    expect(cycle({}, null)).toMatchObject(grid);
    expect(cycle({}, { group: "TV1", groups: null })).toMatchObject(grid);
    expect(cycle({}, { group: "Cockpit", groups: ["Cockpit"] })).toMatchObject(grid);
  });

  describe("showing the current camera", () => {
    const current = (camera: Partial<CameraState>, settings: Record<string, unknown> = {}) =>
      cycle({ cycleIconMode: "current", ...settings }, camera);

    it("shows the group in use, also one it doesn't go through", () => {
      expect(current({ group: "Cockpit", groups: GROUPS })).toMatchObject({ group: "Cockpit", isUnavailable: false });
      expect(current({ group: null, groups: GROUPS }).group).toBeNull();
    });

    it("is greyed when the session has none it goes through (#1653)", () => {
      expect(current({ group: "Cockpit", groups: ["Cockpit"] }).isUnavailable).toBe(true);
      expect(current({ group: "Cockpit", groups: null }).isUnavailable).toBe(false);
    });

    it("is not greyed with nothing ticked: there is no group the session could lack", () => {
      const camera = { group: "Cockpit", groups: ["Cockpit"] };

      expect(current(camera, { cameraGroupSubset: { groups: { Nose: false } } }).isUnavailable).toBe(false);
    });
  });
});

describe("Auto Group on Car Change (#1656)", () => {
  const auto = (camera: Partial<CameraState> | null, runsAutoGroup: boolean, names = ["TV1"]) =>
    shown({ target: "auto-group", autoGroupSubset: subset(...names) }, camera, runsAutoGroup).autoGroup;

  it("is on for the key that runs it", () => {
    expect(auto(null, true)).toBe("on");
    expect(auto(null, false)).toBe("off");
    expect(auto({ groups: GROUPS }, true)).toBe("on");
  });

  it("is N/A in a session with none of its groups, for the key that runs it too", () => {
    expect(auto({ groups: ["Nose"] }, true)).toBe("na");
    expect(auto({ groups: ["Nose"] }, false)).toBe("na");
  });
});

describe("what a key needs of the sim", () => {
  it("is nothing for the one that opens a profile of the deck, and one way for the rest", () => {
    expect(keyNeeds({ target: "focus-select-car" })).toBeNull();
    expect(keyNeeds({ target: "focus-your-car" })).not.toBeNull();
  });

  it("shows nothing of it on a key that only asks", () => {
    expect(shown({ target: "focus-your-car" }, { group: "Nose", groups: GROUPS })).toMatchObject({
      group: null,
      isUnavailable: false,
    });
  });
});
