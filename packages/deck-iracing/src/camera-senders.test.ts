import { silentLogger } from "@iracedeck/logger";
import type { CameraSwitchOptions } from "@iracedeck/replay-engine";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createCameraSenders } from "./camera-senders.js";
import { CAR_CYCLE_BINDING_KEY_LIST } from "./car-cycle-bindings.js";
import { reportFailedPress } from "./command-progress.js";
import { IRACING_ROUTES } from "./intent-routes.js";

const { camera, sim, waiter } = vi.hoisted(() => ({
  camera: {
    switchNum: vi.fn((_car: number, _group: number, _camera: number) => true),
    switchPos: vi.fn((_position: number, _group: number, _camera: number) => true),
    focusOnLeader: vi.fn(() => true),
    focusOnIncident: vi.fn(() => true),
    focusOnMostExciting: vi.fn(() => true),
    noteCarKeyTapped: vi.fn(),
  },
  sim: { telemetry: null as object | null, session: null as object | null },
  /** What the engine's waiter was last given, and whether a jump holds it. */
  waiter: { isHeld: false, asked: [] as { send: () => unknown; options: CameraSwitchOptions }[] },
}));

vi.mock("./sdk-singleton.js", () => ({
  getCommands: () => ({ camera }),
  getController: () => ({ getCurrentTelemetry: () => sim.telemetry, getSessionInfo: () => sim.session }),
}));

vi.mock("@iracedeck/replay-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/replay-engine")>()),
  requestCameraSwitch: vi.fn(async (send: () => unknown, options: CameraSwitchOptions) => {
    waiter.asked.push({ send, options });

    if (!waiter.isHeld) options.onSent?.(Promise.resolve(send()));
  }),
}));

vi.mock("./command-progress.js", () => ({ reportFailedPress: vi.fn() }));

const origin = { contextId: "key-1" };
const { senders, guards } = createCameraSenders(silentLogger);

beforeEach(() => {
  vi.clearAllMocks();
  waiter.isHeld = false;
  waiter.asked = [];
  sim.telemetry = { CamCarIdx: 1, CamGroupNumber: 9, CamCameraNumber: 2 };
  sim.session = {
    DriverInfo: {
      DriverCarIdx: 2,
      Drivers: [
        { CarIdx: 1, CarNumber: "7", CarNumberRaw: 7 },
        { CarIdx: 2, CarNumber: "07", CarNumberRaw: 2007 },
        { CarIdx: 3, CarNumber: "12", CarNumberRaw: 12 },
      ],
    },
  };
});

describe("the camera senders", () => {
  it("send each pick at once on a quiet replay", async () => {
    expect(await senders["camera.myCar"]({ origin })).toBe("sent");
    expect(camera.switchNum).toHaveBeenLastCalledWith(2007, 0, 0);
    expect(await senders["camera.nextCarNumber"]({ origin })).toBe("sent");
    expect(await senders["camera.previousCarNumber"]({ origin })).toBe("sent");
    expect(camera.switchNum).toHaveBeenCalledTimes(3);
    expect(await senders["camera.leader"]({ origin })).toBe("sent");
    expect(await senders["camera.incident"]({ origin })).toBe("sent");
    expect(await senders["camera.mostExciting"]({ origin })).toBe("sent");

    for (const focus of [camera.focusOnLeader, camera.focusOnIncident, camera.focusOnMostExciting]) {
      expect(focus).toHaveBeenCalledExactlyOnceWith(9, 2);
    }

    expect(await senders["camera.position"]({ origin, value: 3 })).toBe("sent");
    expect(camera.switchPos).toHaveBeenCalledWith(3, 9, 2);
    expect(await senders["camera.carNumber"]({ origin, value: "07" })).toBe("sent");
    expect(camera.switchNum).toHaveBeenLastCalledWith(2007, 9, 2);
  });

  it("answer not-sent for a pick iRacing did not take", async () => {
    camera.switchNum.mockReturnValueOnce(false);
    expect(await senders["camera.myCar"]({ origin })).toBe("not-sent");

    camera.focusOnLeader.mockReturnValueOnce(false);
    expect(await senders["camera.leader"]({ origin })).toBe("not-sent");
  });

  it("report a pick that finds no car once its wait is over", async () => {
    waiter.isHeld = true;
    expect(senders["camera.myCar"]({ origin })).toBe("waiting");

    sim.session = null;

    const { send, options } = waiter.asked[0];

    options.onSent?.(Promise.resolve(send()));
    await vi.waitFor(() => expect(reportFailedPress).toHaveBeenCalledExactlyOnceWith("key-1"));
    expect(camera.switchNum).not.toHaveBeenCalled();
  });

  it("answer waiting behind a jump, and ask then whether it is still wanted", () => {
    waiter.isHeld = true;

    let isStillWanted = true;

    expect(senders["camera.myCar"]({ origin, isStillWanted: () => isStillWanted })).toBe("waiting");
    expect(camera.switchNum).not.toHaveBeenCalled();

    const { stillValid } = waiter.asked[0].options;

    expect(stillValid()).toBe(true);
    isStillWanted = false;
    expect(stillValid()).toBe(false);
    isStillWanted = true;
    sim.telemetry = null;
    expect(stillValid()).toBe(false);
  });

  it("say who asked, so that the wait shows as that key's", () => {
    waiter.isHeld = true;
    void senders["camera.leader"]({ origin });

    expect(waiter.asked[0].options.origin).toBe("key-1");
  });

  it("ask nothing of the waiter with nothing to send", () => {
    expect(senders["camera.position"]({ origin, value: 40_000 })).toBe("not-sent");
    expect(senders["camera.carNumber"]({ origin, value: "0099" })).toBe("not-sent");

    sim.telemetry = null;
    expect(senders["camera.leader"]({ origin })).toBe("not-sent");
    expect(senders["camera.nextCarNumber"]({ origin })).toBe("not-sent");
    expect(senders["camera.position"]({ origin, value: 3 })).toBe("not-sent");
    expect(senders["camera.carNumber"]({ origin, value: "7" })).toBe("not-sent");

    sim.session = null;
    expect(senders["camera.myCar"]({ origin })).toBe("not-sent");
    expect(waiter.asked).toEqual([]);
  });
});

describe("iRacing's own next and previous car keys", () => {
  // Nothing else holds such a tap to the waiter: the camera policy's scan reads calls, and this one is the commander's.
  it("are guarded, as is every camera command a binding carries out", () => {
    const isCameraKey = (key: string): boolean => CAR_CYCLE_BINDING_KEY_LIST.some((carKey) => carKey === key);
    const tapping = Object.entries(IRACING_ROUTES).flatMap(([intent, route]) =>
      route.method === "binding" && (intent.startsWith("camera.") || isCameraKey(route.binding)) ? [intent] : [],
    );

    expect(tapping).toEqual(expect.arrayContaining(["camera.nextCar", "camera.previousCar"]));
    expect(Object.keys(guards).sort()).toEqual(tapping.sort());
  });

  it("are tapped by the waiter, the director focus ended just before", async () => {
    const press = vi.fn(async () => {
      expect(camera.noteCarKeyTapped).toHaveBeenCalledTimes(1);

      return "sent" as const;
    });

    expect(await guards["camera.nextCar"]({ origin }, { isBound: () => true, press })).toBe("sent");
    expect(press).toHaveBeenCalledTimes(1);
  });

  it("answer what the tap came to", async () => {
    const press = async () => "not-sent" as const;

    expect(await guards["camera.previousCar"]({ origin }, { isBound: () => true, press })).toBe("not-sent");
    // The answer has said so.
    expect(reportFailedPress).not.toHaveBeenCalled();
  });

  it("note nothing and tap nothing once the binding is gone", async () => {
    waiter.isHeld = true;

    const press = vi.fn(async () => "sent" as const);

    expect(await guards["camera.nextCar"]({ origin }, { isBound: () => false, press })).toBe("waiting");
    await waiter.asked[0].send();

    expect(press).not.toHaveBeenCalled();

    waiter.asked[0].options.onSent?.(Promise.resolve("not-sent"));
    await vi.waitFor(() => expect(reportFailedPress).toHaveBeenCalledExactlyOnceWith("key-1"));
    expect(camera.noteCarKeyTapped).not.toHaveBeenCalled();
  });
});
