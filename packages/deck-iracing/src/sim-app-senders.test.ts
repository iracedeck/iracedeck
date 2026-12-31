import { CameraState } from "@iracedeck/iracing-sdk";
import { SIM_INTENTS } from "@iracedeck/sim-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { IRACING_ROUTES } from "./intent-routes.js";
import { SIM_APP_SENDERS } from "./sim-app-senders.js";

const sim = vi.hoisted(() => ({
  sent: [] as string[],
  answer: true,
  telemetry: null as { CamCameraState?: number } | null,
}));

vi.mock("./sdk-singleton.js", () => {
  const group = (name: string) =>
    new Proxy(
      {},
      {
        get: (_, command) => (value?: number) => {
          sim.sent.push([`${name}.${String(command)}`, value].filter((part) => part !== undefined).join(" "));

          return sim.answer;
        },
      },
    );

  return {
    getCommands: () => ({ camera: group("camera"), videoCapture: group("videoCapture"), texture: group("texture") }),
    getController: () => ({ getCurrentTelemetry: () => sim.telemetry }),
  };
});

beforeEach(() => {
  sim.sent = [];
  sim.answer = true;
  sim.telemetry = null;
});

describe("SIM_APP_SENDERS", () => {
  it("has a sender for every intent of the program itself that no binding carries out", () => {
    const own = SIM_INTENTS.filter(
      (intent) => /^(interface|media)\./.test(intent) && IRACING_ROUTES[intent].method === "api",
    );

    expect(Object.keys(SIM_APP_SENDERS).sort()).toEqual([...own].sort());
  });

  it.each([
    ["media.toggleVideo", "videoCapture.toggle"],
    ["media.toggleVideoTimer", "videoCapture.showTimer"],
    ["media.takeScreenshot", "videoCapture.screenshot"],
    ["media.reloadAllTextures", "texture.reloadAll"],
    ["media.reloadCarTextures", "texture.reloadCar 0"],
  ] as const)("sends %s as %s", (intent, command) => {
    expect(SIM_APP_SENDERS[intent]()).toBe("sent");
    expect(sim.sent).toEqual([command]);

    sim.answer = false;
    expect(SIM_APP_SENDERS[intent]()).toBe("not-sent");
  });

  describe("the replay controls", () => {
    const { ["interface.toggleReplayControls"]: toggle } = SIM_APP_SENDERS;
    const other = CameraState.IsSessionScreen;

    it("are hidden and shown again, the other camera flags as they are", () => {
      sim.telemetry = { CamCameraState: other };
      expect(toggle()).toBe("sent");

      sim.telemetry = { CamCameraState: other | CameraState.UIHidden };
      expect(toggle()).toBe("sent");

      expect(sim.sent).toEqual([`camera.hideUI ${other}`, `camera.showUI ${other | CameraState.UIHidden}`]);
    });

    it("are left alone while nobody knows the camera's flags", () => {
      expect(toggle()).toBe("not-sent");

      sim.telemetry = {};
      expect(toggle()).toBe("not-sent");
      expect(sim.sent).toEqual([]);
    });
  });
});
