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
    getCommands: () => ({
      camera: group("camera"),
      videoCapture: group("videoCapture"),
      texture: group("texture"),
      telem: group("telem"),
    }),
    getController: () => ({ getCurrentTelemetry: () => sim.telemetry }),
  };
});

beforeEach(() => {
  sim.sent = [];
  sim.answer = true;
  sim.telemetry = null;
});

vi.mock("@iracedeck/deck-core", () => {
  const key =
    (what: string) =>
    async ({ code }: { code: string }) => {
      sim.sent.push(`${what} ${code}`);

      return sim.answer;
    };

  return {
    getKeyboard: () => ({
      sendKeyCombination: key("tap"),
      pressKeyCombination: key("press"),
      releaseKeyCombination: key("release"),
    }),
  };
});

describe("SIM_APP_SENDERS", () => {
  it("taps Escape, or holds it until it is let go", async () => {
    const escape = SIM_APP_SENDERS["interface.escape"];
    const origin = { contextId: "key" };

    expect(await escape({ origin })).toBe("sent");

    const hold = await escape({ origin, press: "hold" });

    expect(sim.sent).toEqual(["tap Escape", "press Escape"]);
    await (hold as { release: () => Promise<void> }).release();
    expect(sim.sent).toEqual(["tap Escape", "press Escape", "release Escape"]);
  });

  it("holds nothing when Escape could not be pressed", async () => {
    sim.answer = false;
    expect(await SIM_APP_SENDERS["interface.escape"]({ origin: { contextId: "key" }, press: "hold" })).toBe("not-sent");
  });

  it("has a sender for every intent of the program itself that no binding carries out", () => {
    const own = SIM_INTENTS.filter(
      (intent) => /^(interface|media|telemetry)\./.test(intent) && IRACING_ROUTES[intent].method !== "binding",
    );

    expect(Object.keys(SIM_APP_SENDERS).sort()).toEqual([...own].sort());
  });

  it.each([
    ["media.toggleVideo", "videoCapture.toggle"],
    ["media.toggleVideoTimer", "videoCapture.showTimer"],
    ["media.takeScreenshot", "videoCapture.screenshot"],
    ["media.reloadAllTextures", "texture.reloadAll"],
    ["media.reloadCarTextures", "texture.reloadCar 0"],
    ["telemetry.startRecording", "telem.start"],
    ["telemetry.stopRecording", "telem.stop"],
    ["telemetry.restartRecording", "telem.restart"],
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
