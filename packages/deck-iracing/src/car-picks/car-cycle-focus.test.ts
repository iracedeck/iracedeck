import { beforeEach, describe, expect, it, vi } from "vitest";

import { CAR_CYCLE_BINDING_KEYS } from "../car-cycle-bindings.js";
import { noteCameraKeyTap } from "./car-cycle-focus.js";

const { noteCarKeyTapped } = vi.hoisted(() => ({ noteCarKeyTapped: vi.fn() }));

vi.mock("../sdk-singleton.js", () => ({
  getCommands: () => ({ camera: { noteCarKeyTapped } }),
}));

describe("noteCameraKeyTap (#1656)", () => {
  beforeEach(() => {
    noteCarKeyTapped.mockClear();
  });

  it.each([
    ["Next Car", CAR_CYCLE_BINDING_KEYS.next],
    ["Previous Car", CAR_CYCLE_BINDING_KEYS.previous],
  ])("forgets the director focus for a %s tap", (_name, key) => {
    noteCameraKeyTap(key);

    expect(noteCarKeyTapped).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["Next Sub Camera, which keeps the car", "cameraControlsNextSubCamera"],
    ["Previous Sub Camera, which keeps the car", "cameraControlsPreviousSubCamera"],
    ["an unrelated key", "blackBoxLapTiming"],
    ["an empty key", ""],
  ])("leaves it for %s", (_name, key) => {
    noteCameraKeyTap(key);

    expect(noteCarKeyTapped).not.toHaveBeenCalled();
  });
});
