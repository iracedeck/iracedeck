import { silentLogger } from "@iracedeck/logger";
import type { CameraSwitchOptions } from "@iracedeck/replay-engine";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createCameraSenders } from "./camera-senders.js";
import { CAR_CYCLE_BINDING_KEY_LIST } from "./car-cycle-bindings.js";
import { _resetTrackOrderSteps } from "./car-picks/track-order-steps.js";
import { reportFailedPress } from "./command-progress.js";
import { IRACING_ROUTES } from "./intent-routes.js";

const { camera, dispatcher, replay, sim, waiter } = vi.hoisted(() => ({
  camera: {
    switchNum: vi.fn((_car: number, _group: number, _camera: number) => true),
    switchPos: vi.fn((_position: number, _group: number, _camera: number) => true),
    focusOnLeader: vi.fn(() => true),
    focusOnIncident: vi.fn(() => true),
    focusOnMostExciting: vi.fn(() => true),
    noteCarKeyTapped: vi.fn(),
    cycleCamera: vi.fn((_car: number, _group: number, _direction: number) => true),
    cycleDrivingCamera: vi.fn((_car: number, _group: number, _direction: number) => true),
  },
  dispatcher: {
    isConfigured: vi.fn((_binding: string) => true),
    tap: vi.fn(async (_binding: string, _isStillWanted?: () => boolean) => true),
  },
  replay: { isOnScreen: false, position: null as { seeking: boolean } | null },
  sim: { telemetry: null as object | null, session: null as object | null, order: null as number[] | null },
  /** What the engine's waiter was last given, and whether a jump holds it. */
  waiter: { isHeld: false, asked: [] as { send: () => unknown; options: CameraSwitchOptions }[] },
}));

vi.mock("./sdk-singleton.js", () => ({
  getCommands: () => ({ camera }),
  getController: () => ({ getCurrentTelemetry: () => sim.telemetry, getSessionInfo: () => sim.session }),
}));

vi.mock("@iracedeck/replay-engine", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/replay-engine")>()),
  createReplayMomentReader: () => () => ({
    telemetry: sim.telemetry,
    sessionInfo: sim.session,
    isOnScreen: replay.isOnScreen,
    isSavedReplay: false,
    position: replay.position,
  }),
  requestCameraSwitch: vi.fn(async (send: () => unknown, options: CameraSwitchOptions) => {
    waiter.asked.push({ send, options });

    if (waiter.isHeld) return;

    const sending = Promise.resolve(send());

    options.onSent?.(sending);
    await sending;
  }),
}));

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  getBindingDispatcher: () => dispatcher,
}));

vi.mock("./command-progress.js", () => ({ reportFailedPress: vi.fn() }));

const NEXT = "replayControlNextCar";
const origin = { contextId: "key-1" };
const { senders, guards } = createCameraSenders(silentLogger, { racePositions: () => sim.order });

beforeEach(() => {
  vi.clearAllMocks();
  waiter.isHeld = false;
  waiter.asked = [];
  _resetTrackOrderSteps();
  replay.isOnScreen = false;
  replay.position = null;
  sim.order = null;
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

describe("a step through the race order", () => {
  beforeEach(() => {
    // By car index: car 1 is second, car 2 first and car 3 third.
    sim.order = [0, 2, 1, 3];
  });

  it("goes to the car so many places on, by its number", async () => {
    expect(await senders["camera.nextPosition"]({ origin })).toBe("sent");
    expect(camera.switchNum).toHaveBeenLastCalledWith(12, 0, 0);
    expect(await senders["camera.previousPosition"]({ origin })).toBe("sent");
    expect(camera.switchNum).toHaveBeenLastCalledWith(2007, 0, 0);
    expect(await senders["camera.nextPosition"]({ origin, steps: 2 })).toBe("sent");
    expect(camera.switchNum).toHaveBeenLastCalledWith(2007, 0, 0);
  });

  it("asks nothing of the waiter with no other place to go to", () => {
    expect(senders["camera.nextPosition"]({ origin, steps: 3 })).toBe("not-sent");

    // Scrubbed back inside a live session: the order is the live field's.
    replay.isOnScreen = true;
    replay.position = { seeking: false };
    expect(senders["camera.nextPosition"]({ origin })).toBe("not-sent");
    expect(waiter.asked).toEqual([]);
  });

  it("is judged where the replay lands while it is moving", async () => {
    replay.isOnScreen = true;
    replay.position = { seeking: true };
    waiter.isHeld = true;
    expect(senders["camera.nextPosition"]({ origin })).toBe("waiting");

    expect(waiter.asked[0].send()).toBe(false);

    sim.telemetry = { ...sim.telemetry, ReplayFrameNumEnd: 0 };
    expect(waiter.asked[0].send()).toBe(true);
    expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(12, 0, 0);
  });
});

describe("a dial", () => {
  const turned = { contextId: "dial-1", isDial: true, isRepeat: true };

  it("steps as many cars by number as it turned, in one switch", async () => {
    expect(await senders["camera.nextCarNumber"]({ origin: turned, steps: 2 })).toBe("sent");
    // 7, 07 and 12: two on from 7.
    expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(12, 0, 0);
    expect(senders["camera.nextCarNumber"]({ origin: turned, steps: 3 })).toBe("not-sent");
  });

  it("shows nothing of a wait, nor of one that came to nothing", async () => {
    waiter.isHeld = true;
    void senders["camera.myCar"]({ origin: { contextId: "dial-1", isDial: true } });

    const { options } = waiter.asked[0];

    expect(options.origin).toBeUndefined();
    options.onSent?.(Promise.resolve(false));
    await Promise.resolve();
    await Promise.resolve();
    expect(reportFailedPress).not.toHaveBeenCalled();
  });

  it("taps iRacing's car key once per detent, the director focus ended before each", async () => {
    const press = vi.fn(async () => "sent" as const);

    expect(await guards["camera.nextCar"]({ origin: turned, steps: 3 }, { isBound: () => true, press })).toBe(
      "waiting",
    );
    await vi.waitFor(() => expect(dispatcher.tap).toHaveBeenCalledTimes(3));
    expect(dispatcher.tap.mock.calls.map(([binding]) => binding)).toEqual(Array(3).fill(NEXT));
    expect(camera.noteCarKeyTapped).toHaveBeenCalledTimes(3);
    // The steps are the turns', not the press of one binding.
    expect(press).not.toHaveBeenCalled();
  });

  it("taps nothing for a key that is unset, but takes back steps owed the other way", async () => {
    const press = vi.fn(async () => "sent" as const);
    let letGo = (): void => {};

    dispatcher.tap.mockImplementationOnce(() => new Promise((resolve) => (letGo = () => resolve(true))));
    void guards["camera.nextCar"]({ origin: turned, steps: 4 }, { isBound: () => true, press });
    expect(await guards["camera.previousCar"]({ origin: turned, steps: 2 }, { isBound: () => false, press })).toBe(
      "not-sent",
    );
    letGo();
    await vi.waitFor(() => expect(dispatcher.tap).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve));
    expect(dispatcher.tap.mock.calls.map(([binding]) => binding)).toEqual([NEXT, NEXT]);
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

  it("ask nothing of the waiter when unset", async () => {
    const press = vi.fn(async () => "not-sent" as const);

    expect(await guards["camera.nextCar"]({ origin }, { isBound: () => false, press })).toBe("not-sent");
    expect(press).toHaveBeenCalledTimes(1);
    expect(waiter.asked).toEqual([]);
  });

  it("note nothing and tap nothing once the binding is gone", async () => {
    waiter.isHeld = true;

    let isBound = true;
    const press = vi.fn(async () => "sent" as const);

    expect(await guards["camera.nextCar"]({ origin }, { isBound: () => isBound, press })).toBe("waiting");
    isBound = false;
    await waiter.asked[0].send();

    expect(press).not.toHaveBeenCalled();

    waiter.asked[0].options.onSent?.(Promise.resolve("not-sent"));
    await vi.waitFor(() => expect(reportFailedPress).toHaveBeenCalledExactlyOnceWith("key-1"));
    expect(camera.noteCarKeyTapped).not.toHaveBeenCalled();
  });
});

describe("the senders that keep the car", () => {
  const withGroups = (...names: string[]) => {
    sim.session = {
      ...sim.session,
      // Out of order, as a camera file may list them.
      CameraInfo: { Groups: names.map((GroupName, at) => ({ GroupNum: at + 5, GroupName })).reverse() },
    };
  };
  /** Group 5 on camera of 5 to 8. */
  const withUsualGroups = () => {
    withGroups("Cockpit", "TV1", "Pit Lane2", "Chase");
    sim.telemetry = { CamCarIdx: 1, CamGroupNumber: 5, CamCameraNumber: 2 };
  };

  beforeEach(withUsualGroups);

  it("switch to a group by its name in this session, and leave a search through the laps alone", async () => {
    expect(await senders["camera.group"]({ origin, value: "chase" })).toBe("sent");
    expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(7, 8, 0);
    expect(waiter.asked[0].options).toMatchObject({ interruptsWalks: false, origin: "key-1" });

    await senders["camera.leader"]({ origin });
    expect(waiter.asked[1].options.interruptsWalks).toBe(true);
  });

  it("ask the waiter nothing for a group the session lacks, or has twice", () => {
    expect(senders["camera.group"]({ origin, value: "TV4" })).toBe("not-sent");
    withGroups("Drone", "DRONE");
    expect(senders["camera.group"]({ origin, value: "drone" })).toBe("not-sent");
    expect(waiter.asked).toEqual([]);
  });

  it("use a standard group's usual number while the list can't be read, and no number for another", async () => {
    sim.session = { ...sim.session, CameraInfo: {} };

    expect(await senders["camera.group"]({ origin, value: "Cockpit" })).toBe("sent");
    expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(7, 9, 0);
    expect(senders["camera.group"]({ origin, value: "Drone" })).toBe("not-sent");
  });

  it("ask nothing with no car on camera", () => {
    for (const telemetry of [null, { CamCarIdx: -1, CamGroupNumber: 5 }]) {
      sim.telemetry = telemetry;
      expect(senders["camera.group"]({ origin, value: "TV1" })).toBe("not-sent");
      expect(senders["camera.nextGroup"]({ origin, value: ["TV1"] })).toBe("not-sent");
      expect(senders["camera.nextDrivingCamera"]({ origin })).toBe("not-sent");
    }

    expect(waiter.asked).toEqual([]);
  });

  it("step among the chosen groups, several at once and round at the end", async () => {
    const value = ["Chase", "TV1", "Cockpit"];

    await senders["camera.nextGroup"]({ origin, value });
    await senders["camera.previousGroup"]({ origin, value });
    await senders["camera.nextGroup"]({ origin, value, steps: 2 });
    expect(camera.switchNum.mock.calls).toEqual([
      [7, 6, 0],
      [7, 8, 0],
      [7, 8, 0],
    ]);
  });

  it("step nowhere when the session has none of them, and leave it to iRacing while the list can't be read", async () => {
    expect(senders["camera.nextGroup"]({ origin, value: ["TV4"] })).toBe("not-sent");
    expect(waiter.asked).toEqual([]);

    sim.session = { ...sim.session, CameraInfo: {} };
    expect(await senders["camera.previousGroup"]({ origin, value: ["TV4"] })).toBe("sent");
    expect(camera.cycleCamera).toHaveBeenCalledExactlyOnceWith(1, 5, -1);
  });

  it("work the target out when the switch goes out, from the camera then", async () => {
    waiter.isHeld = true;
    expect(senders["camera.nextGroup"]({ origin, value: ["Cockpit", "TV1", "Chase"] })).toBe("waiting");

    sim.telemetry = { CamCarIdx: 3, CamGroupNumber: 6, CamCameraNumber: 1 };
    expect(waiter.asked[0].send()).toBe(true);
    expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(12, 8, 0);

    sim.telemetry = { CamCarIdx: -1, CamGroupNumber: 6, CamCameraNumber: 1 };
    expect(waiter.asked[0].send()).toBe(false);
  });

  it("send nothing for a car without a number", async () => {
    sim.telemetry = { CamCarIdx: 40, CamGroupNumber: 5, CamCameraNumber: 2 };

    expect(await senders["camera.group"]({ origin, value: "TV1" })).toBe("not-sent");
    expect(camera.switchNum).not.toHaveBeenCalled();
  });

  it("step the driving cameras by number, and by iRacing's own step for a car without one", async () => {
    await senders["camera.nextDrivingCamera"]({ origin });
    await senders["camera.previousDrivingCamera"]({ origin });
    expect(camera.switchNum.mock.calls).toEqual([
      [7, 6, 0],
      [7, 4, 0],
    ]);

    sim.telemetry = { CamCarIdx: 40, CamGroupNumber: 5, CamCameraNumber: 2 };
    await senders["camera.nextDrivingCamera"]({ origin });
    expect(camera.cycleDrivingCamera).toHaveBeenCalledExactlyOnceWith(40, 5, 1);
  });

  it("press the sub-camera key once the replay is quiet, and at once when it is unset", async () => {
    const press = vi.fn(async () => "sent" as const);

    waiter.isHeld = true;
    expect(guards["camera.nextSubCamera"]({ origin }, { isBound: () => true, press })).toBe("waiting");
    expect(press).not.toHaveBeenCalled();
    expect(waiter.asked[0].options.interruptsWalks).toBe(false);

    await guards["camera.previousSubCamera"]({ origin }, { isBound: () => false, press });
    expect(press).toHaveBeenCalledOnce();
    expect(waiter.asked).toHaveLength(1);
  });
});
