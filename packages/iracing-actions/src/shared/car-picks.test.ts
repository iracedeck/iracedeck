import { requestProfileSwitch } from "@iracedeck/deck-core";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { NO_CAR_IDX } from "@iracedeck/replay-engine";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { MAX_SWITCH_POSITION } from "./car-pick-settings.js";
import {
  canAskFocusOn,
  canAskMyCar,
  canStepCarNumber,
  canSwitchByPosition,
  carNumberStepTarget,
  type CarPickReads,
  FOCUS_ON_SWITCH_NAMES,
  FOCUS_ON_TARGETS,
  isFocusOnTarget,
  pressFocusSelectCar,
  resolveMyCar,
  resolveSwitchCarNumberRaw,
  sendCarNumber,
  sendCarNumberStep,
  sendFocusOn,
  sendMyCar,
  sendSwitchByCarNumber,
  sendSwitchByPosition,
} from "./car-picks.js";
import {
  _resetSelectIntents,
  confirmSelectIntent,
  getSelectIntent,
  SELECT_INTENT_CONFIRM_MS,
} from "./car-select-intent.js";

const { camera } = vi.hoisted(() => ({
  camera: {
    switchNum: vi.fn<(carNumberRaw: number, group: number, cameraNum: number) => boolean>(() => true),
    switchPos: vi.fn<(position: number, group: number, cameraNum: number) => boolean>(() => true),
    focusOnLeader: vi.fn<(group: number, cameraNum: number) => boolean>(() => true),
    focusOnIncident: vi.fn<(group: number, cameraNum: number) => boolean>(() => true),
    focusOnMostExciting: vi.fn<(group: number, cameraNum: number) => boolean>(() => true),
    cycleCar: vi.fn<(carIdx: number, direction: number) => boolean>(() => true),
  },
}));

vi.mock("@iracedeck/deck-iracing", () => ({
  getCommands: () => ({ camera }),
}));

// deck-core as it is, the profile switch a spy: Focus Select Car's press
// (#1806) resolves its profile through the real device-profile rules and the
// generated `profiles.json`, and stops at the switch.
vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  requestProfileSwitch: vi.fn(async () => true),
}));

/**
 * A roster by ascending car number with carIdx deliberately out of that order,
 * so a step from car index 0 (car #10, mid-field) is told apart from entering the field
 * at an end (#1072). The pace car and a spectator are never stepped to; the
 * leading-zero cars carry `irsdk_padCarNum` raw numbers (#1353). The player
 * is car index 2, a different car from the one telemetry's `PlayerCarIdx`
 * names in the tests below, so a test can tell which source was read.
 */
const SESSION = {
  DriverInfo: {
    DriverCarIdx: 2,
    Drivers: [
      { CarIdx: 0, CarNumber: "10", CarNumberRaw: 10 },
      { CarIdx: 1, CarNumber: "7", CarNumberRaw: 7 },
      { CarIdx: 2, CarNumber: "07", CarNumberRaw: 2007 },
      { CarIdx: 3, CarNumber: "3", CarNumberRaw: 3 },
      { CarIdx: 4, CarNumber: "0", CarNumberRaw: 0, CarIsPaceCar: 1 },
      { CarIdx: 5, CarNumber: "99", CarNumberRaw: 99, IsSpectator: 1 },
      { CarIdx: 6, CarNumber: "42", CarNumberRaw: 42 },
    ],
  },
};

/** The step's field in car-number order: #3, #7, #07, #10, #42 (the pace car and spectator left out). */
const FIELD_ORDER = [3, 7, 2007, 10, 42];

function telemetry(fields: Partial<Record<string, number>>): TelemetryData {
  return { ...fields } as TelemetryData;
}

type LogFn = (message: string) => void;

/** A logger whose warnings a test can count. */
function makeLogger(): ILogger & { warn: Mock<LogFn> } {
  return { ...silentLogger, warn: vi.fn<LogFn>() };
}

function readsOf(
  t: TelemetryData | null,
  sessionInfo: unknown = SESSION,
): CarPickReads & { logger: ReturnType<typeof makeLogger> } {
  return { logger: makeLogger(), telemetry: () => t, sessionInfo: () => sessionInfo };
}

/** Every camera call the module made, by method. */
function cameraCalls(): Record<string, unknown[][]> {
  return Object.fromEntries(
    Object.entries(camera)
      .map(([name, fn]) => [name, fn.mock.calls as unknown[][]] as const)
      .filter(([, calls]) => calls.length > 0),
  );
}

describe("car-picks (#1806)", () => {
  beforeEach(() => {
    for (const fn of Object.values(camera)) fn.mockClear();
  });

  describe("the focus one-shots", () => {
    it("names each one-shot for the waiter's log", () => {
      expect(FOCUS_ON_TARGETS).toEqual(["focus-on-leader", "focus-on-incident", "focus-on-most-exciting"]);
      expect(FOCUS_ON_SWITCH_NAMES).toEqual({
        "focus-on-leader": "leader",
        "focus-on-incident": "incident",
        "focus-on-most-exciting": "most exciting car",
      });
    });

    it("tells a one-shot from any other mode", () => {
      for (const target of FOCUS_ON_TARGETS) expect(isFocusOnTarget(target)).toBe(true);

      expect(isFocusOnTarget("focus-your-car")).toBe(false);
      expect(isFocusOnTarget("focus-on-exiting")).toBe(false);
      expect(isFocusOnTarget("toString")).toBe(false);
    });

    it("may be asked for with telemetry, and is refused with a warning without it", () => {
      expect(canAskFocusOn(readsOf(telemetry({})))).toBe(true);

      const reads = readsOf(null);

      expect(canAskFocusOn(reads)).toBe(false);
      expect(reads.logger.warn).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["focus-on-leader", "focusOnLeader"],
      ["focus-on-incident", "focusOnIncident"],
      ["focus-on-most-exciting", "focusOnMostExciting"],
    ] as const)("sends %s as %s at the angle on screen", (target, method) => {
      sendFocusOn(target, readsOf(telemetry({ CamGroupNumber: 4, CamCameraNumber: 2 })));

      expect(cameraCalls()).toEqual({ [method]: [[4, 2]] });
    });

    it("sends group and camera 1 where telemetry has neither", () => {
      sendFocusOn("focus-on-leader", readsOf(telemetry({})));

      expect(camera.focusOnLeader).toHaveBeenCalledWith(1, 1);
    });

    it("sends nothing without telemetry, and warns", () => {
      const reads = readsOf(null);

      sendFocusOn("focus-on-incident", reads);

      expect(cameraCalls()).toEqual({});
      expect(reads.logger.warn).toHaveBeenCalledTimes(1);
    });
  });

  describe("my car", () => {
    it("is the session's DriverCarIdx, by raw and display number", () => {
      expect(resolveMyCar(SESSION)).toEqual({ carNumberRaw: 2007, carNumber: "07" });
    });

    it.each([
      ["a negative DriverCarIdx", { DriverInfo: { ...SESSION.DriverInfo, DriverCarIdx: -1 } }],
      ["no DriverCarIdx", { DriverInfo: { Drivers: SESSION.DriverInfo.Drivers } }],
      ["a DriverCarIdx that is not a number", { DriverInfo: { ...SESSION.DriverInfo, DriverCarIdx: "2" } }],
      ["no DriverInfo", {}],
      ["no session info", null],
      ["a car the roster does not list", { DriverInfo: { ...SESSION.DriverInfo, DriverCarIdx: 30 } }],
    ])("is a miss with %s", (_name, sessionInfo) => {
      expect(resolveMyCar(sessionInfo)).toEqual({ miss: expect.any(String) });
    });

    it("keeps the raw number when the roster spells no display number", () => {
      const sessionInfo = {
        DriverInfo: { DriverCarIdx: 0, Drivers: [{ CarIdx: 0, CarNumber: "", CarNumberRaw: 12 }] },
      };

      expect(resolveMyCar(sessionInfo)).toEqual({ carNumberRaw: 12, carNumber: null });
    });

    it("sends the player's car with group and camera kept, from the session info and not telemetry's PlayerCarIdx", () => {
      sendMyCar(readsOf(telemetry({ PlayerCarIdx: 1, CamGroupNumber: 4, CamCameraNumber: 2 })));

      expect(cameraCalls()).toEqual({ switchNum: [[2007, 0, 0]] });
    });

    it("needs no telemetry", () => {
      sendMyCar(readsOf(null));

      expect(cameraCalls()).toEqual({ switchNum: [[2007, 0, 0]] });
    });

    it("may be asked for with a player's car and no telemetry, and is refused with one warning without one", () => {
      const asked = readsOf(null);

      expect(canAskMyCar(asked)).toBe(true);
      expect(asked.logger.warn).not.toHaveBeenCalled();

      const reads = readsOf(telemetry({}), { DriverInfo: { ...SESSION.DriverInfo, DriverCarIdx: -1 } });

      expect(canAskMyCar(reads)).toBe(false);
      expect(reads.logger.warn).toHaveBeenCalledExactlyOnceWith("No player's car in the session info");
      expect(cameraCalls()).toEqual({});
    });

    it("sends nothing on a miss, and warns", () => {
      const reads = readsOf(null, { DriverInfo: { ...SESSION.DriverInfo, DriverCarIdx: -1 } });

      sendMyCar(reads);

      expect(cameraCalls()).toEqual({});
      expect(reads.logger.warn).toHaveBeenCalledTimes(1);
    });
  });

  describe("the car-number step", () => {
    it.each([
      [3, "next", { carNumberRaw: 7, carNumber: "7" }],
      [1, "next", { carNumberRaw: 2007, carNumber: "07" }],
      [2, "next", { carNumberRaw: 10, carNumber: "10" }],
      [0, "next", { carNumberRaw: 42, carNumber: "42" }],
      [6, "next", { carNumberRaw: 3, carNumber: "3" }],
      [3, "previous", { carNumberRaw: 42, carNumber: "42" }],
      [2, "previous", { carNumberRaw: 7, carNumber: "7" }],
    ] as const)("from car index %i steps %s by car number, wrapping at the ends", (carIdx, direction, target) => {
      expect(carNumberStepTarget(telemetry({ CamCarIdx: carIdx }), SESSION, direction)).toEqual(target);
    });

    it("visits every competitor once, never the pace car or a spectator", () => {
      const visited: number[] = [];
      let carIdx = 3;

      for (let step = 0; step < FIELD_ORDER.length; step++) {
        const target = carNumberStepTarget(telemetry({ CamCarIdx: carIdx }), SESSION, "next");

        if ("miss" in target) throw new Error(target.miss);

        visited.push(target.carNumberRaw);
        carIdx = SESSION.DriverInfo.Drivers.find((d) => d.CarNumberRaw === target.carNumberRaw)?.CarIdx ?? -1;
      }

      expect(visited).toEqual([7, 2007, 10, 42, 3]);
    });

    it("walks `steps` cars by number in one step, wrapping, and misses where it lands back on the camera's car (#1840)", () => {
      expect(carNumberStepTarget(telemetry({ CamCarIdx: 3 }), SESSION, "next", 2)).toEqual({
        carNumberRaw: 2007,
        carNumber: "07",
      });
      expect(carNumberStepTarget(telemetry({ CamCarIdx: 3 }), SESSION, "previous", 2)).toEqual({
        carNumberRaw: 10,
        carNumber: "10",
      });
      expect(carNumberStepTarget(telemetry({ CamCarIdx: 3 }), SESSION, "next", 6)).toEqual({
        carNumberRaw: 7,
        carNumber: "7",
      });
      expect(carNumberStepTarget(telemetry({ CamCarIdx: 3 }), SESSION, "next", 5)).toEqual({
        miss: expect.any(String),
      });
    });

    it.each([
      ["-1", { CamCarIdx: -1 }],
      ["the no-car index", { CamCarIdx: NO_CAR_IDX }],
      ["absent", {}],
      ["the pace car", { CamCarIdx: 4 }],
    ])("enters the field at an end from a camera car that is %s, never stepping from car index 0", (_name, fields) => {
      // Car index 0 is #10: a step from it would give #42 next and #07 previous.
      expect(carNumberStepTarget(telemetry(fields), SESSION, "next")).toEqual({ carNumberRaw: 3, carNumber: "3" });
      expect(carNumberStepTarget(telemetry(fields), SESSION, "previous")).toEqual({
        carNumberRaw: 42,
        carNumber: "42",
      });
    });

    it("is a miss without telemetry, since the camera's car is unknown", () => {
      expect(carNumberStepTarget(null, SESSION, "next")).toEqual({ miss: expect.any(String) });
    });

    it("is a miss with no car in the session, and with only the camera's", () => {
      const empty = carNumberStepTarget(telemetry({ CamCarIdx: 1 }), {}, "next");
      const alone = carNumberStepTarget(
        telemetry({ CamCarIdx: 1 }),
        { DriverInfo: { Drivers: [{ CarIdx: 1, CarNumber: "7", CarNumberRaw: 7 }] } },
        "next",
      );

      expect(empty).toEqual({ miss: expect.any(String) });
      expect(alone).toEqual({ miss: expect.any(String) });
      expect(empty).not.toEqual(alone);
    });

    it("sends the neighbour with group and camera kept", () => {
      sendCarNumberStep("next", readsOf(telemetry({ CamCarIdx: 3, CamGroupNumber: 4, CamCameraNumber: 2 })));

      expect(cameraCalls()).toEqual({ switchNum: [[7, 0, 0]] });
    });

    it.each([
      ["without telemetry", null, SESSION],
      ["out of session", telemetry({ CamCarIdx: 1 }), {}],
      [
        "with no other car",
        telemetry({ CamCarIdx: 1 }),
        { DriverInfo: { Drivers: [{ CarIdx: 1, CarNumber: "7", CarNumberRaw: 7 }] } },
      ],
    ])("sends nothing %s, never falling back to iRacing's car cycle, and warns", (_name, t, sessionInfo) => {
      const reads = readsOf(t, sessionInfo);

      sendCarNumberStep("previous", reads);

      expect(cameraCalls()).toEqual({});
      expect(reads.logger.warn).toHaveBeenCalledTimes(1);
    });

    describe("canStepCarNumber", () => {
      it.each([
        ["a camera car in the field", telemetry({ CamCarIdx: 3 }), SESSION],
        ["a camera on no car", telemetry({ CamCarIdx: NO_CAR_IDX }), SESSION],
        [
          "the one listed car while the camera is on another",
          telemetry({ CamCarIdx: 4 }),
          { DriverInfo: { Drivers: [{ CarIdx: 1, CarNumber: "7", CarNumberRaw: 7 }] } },
        ],
      ])("lets a press through with %s, and warns nothing", (_name, t, sessionInfo) => {
        const reads = readsOf(t, sessionInfo);

        expect(canStepCarNumber(reads)).toBe(true);
        expect(reads.logger.warn).not.toHaveBeenCalled();
      });

      it.each([
        ["without telemetry", null, SESSION],
        ["out of session", telemetry({ CamCarIdx: 1 }), {}],
        [
          "with no other car",
          telemetry({ CamCarIdx: 1 }),
          { DriverInfo: { Drivers: [{ CarIdx: 1, CarNumber: "7", CarNumberRaw: 7 }] } },
        ],
      ])("refuses a press %s, warning once and sending nothing", (_name, t, sessionInfo) => {
        const reads = readsOf(t, sessionInfo);

        expect(canStepCarNumber(reads)).toBe(false);
        expect(reads.logger.warn).toHaveBeenCalledTimes(1);
        expect(cameraCalls()).toEqual({});
      });
    });

    it("reads the camera's car when the send goes out, not before", () => {
      let camCarIdx = 3;
      const reads: CarPickReads = {
        logger: makeLogger(),
        telemetry: vi.fn(() => telemetry({ CamCarIdx: camCarIdx })),
        sessionInfo: vi.fn(() => SESSION),
      };

      camCarIdx = 2;
      sendCarNumberStep("next", reads);

      expect(camera.switchNum).toHaveBeenCalledWith(10, 0, 0);
    });
  });

  describe("a car by number", () => {
    it("sends the raw number with group and camera kept, returning the SDK's result", () => {
      camera.switchNum.mockReturnValueOnce(false);

      expect(sendCarNumber(2007)).toBe(false);
      expect(cameraCalls()).toEqual({ switchNum: [[2007, 0, 0]] });
    });
  });

  describe("Switch by Position", () => {
    it("sends iRacing's position at the angle on screen", () => {
      sendSwitchByPosition(3, readsOf(telemetry({ CamGroupNumber: 4, CamCameraNumber: 2 })));

      expect(cameraCalls()).toEqual({ switchPos: [[3, 4, 2]] });
    });

    it("keeps group and camera 1 for numbers telemetry lacks", () => {
      sendSwitchByPosition(2, readsOf(telemetry({})));

      expect(cameraCalls()).toEqual({ switchPos: [[2, 1, 1]] });
    });

    it("sends nothing without telemetry when it goes out, and warns", () => {
      const reads = readsOf(null);

      sendSwitchByPosition(1, reads);

      expect(cameraCalls()).toEqual({});
      expect(reads.logger.warn).toHaveBeenCalledTimes(1);
    });

    describe("the 16-bit limit of iRacing's broadcast (#1840)", () => {
      it("is the highest position a 16-bit signed word carries", () => {
        expect(MAX_SWITCH_POSITION).toBe(32_767);
      });

      it("lets every position up to it through, and sends the highest", () => {
        const reads = readsOf(telemetry({ CamGroupNumber: 4, CamCameraNumber: 2 }));

        expect(canSwitchByPosition(1, reads)).toBe(true);
        expect(canSwitchByPosition(MAX_SWITCH_POSITION, reads)).toBe(true);
        expect(reads.logger.warn).not.toHaveBeenCalled();

        sendSwitchByPosition(MAX_SWITCH_POSITION, reads);

        expect(cameraCalls()).toEqual({ switchPos: [[MAX_SWITCH_POSITION, 4, 2]] });
      });

      // 32768 arrives negative, where iRacing's director focus modes are; 65537 and 2^32 + 1 arrive as P1.
      it.each([MAX_SWITCH_POSITION + 1, 65_537, 4_294_967_297])(
        "refuses position %d at the press, and the send refuses it too: nothing goes out",
        (position) => {
          const reads = readsOf(telemetry({ CamGroupNumber: 4, CamCameraNumber: 2 }));

          expect(canSwitchByPosition(position, reads)).toBe(false);

          sendSwitchByPosition(position, reads);

          expect(cameraCalls()).toEqual({});
          expect(reads.logger.warn.mock.calls).toEqual([
            [
              `Switch by position refused: P${position} is above P${MAX_SWITCH_POSITION}, the highest iRacing's camera broadcast carries`,
            ],
            [
              `Switch by position refused: P${position} is above P${MAX_SWITCH_POSITION}, the highest iRacing's camera broadcast carries`,
            ],
          ]);
        },
      );
    });
  });

  describe("Switch by Car Number", () => {
    it("sends the resolved raw number at the angle on screen", () => {
      sendSwitchByCarNumber(2007, "07", readsOf(telemetry({ CamGroupNumber: 4, CamCameraNumber: 2 })));

      expect(cameraCalls()).toEqual({ switchNum: [[2007, 4, 2]] });
    });

    it("keeps group and camera 1 for numbers telemetry lacks", () => {
      sendSwitchByCarNumber(7, "7", readsOf(telemetry({})));

      expect(cameraCalls()).toEqual({ switchNum: [[7, 1, 1]] });
    });

    it("sends nothing without telemetry when it goes out, and warns", () => {
      const reads = readsOf(null);

      sendSwitchByCarNumber(7, "7", reads);

      expect(cameraCalls()).toEqual({});
      expect(reads.logger.warn).toHaveBeenCalledTimes(1);
    });

    describe("resolveSwitchCarNumberRaw (#1353)", () => {
      it("takes the roster's raw number, so 7, 07 and 42 are their own cars", () => {
        expect(resolveSwitchCarNumberRaw(SESSION, "7")).toBe(7);
        expect(resolveSwitchCarNumberRaw(SESSION, "07")).toBe(2007);
        expect(resolveSwitchCarNumberRaw(SESSION, "42")).toBe(42);
        expect(resolveSwitchCarNumberRaw(SESSION, "10")).toBe(10);
      });

      it("sends an unlisted number without a leading zero as the integer it is, up to four digits", () => {
        expect(resolveSwitchCarNumberRaw(SESSION, "12")).toBe(12);
        expect(resolveSwitchCarNumberRaw(null, "9999")).toBe(9999);
        expect(resolveSwitchCarNumberRaw(null, "0")).toBe(0);
        expect(resolveSwitchCarNumberRaw(null, "10000")).toBeNull();
      });

      it("sends nothing for an unlisted number with a leading zero", () => {
        expect(resolveSwitchCarNumberRaw(SESSION, "007")).toBeNull();
        expect(resolveSwitchCarNumberRaw(null, "07")).toBeNull();
      });
    });
  });

  it("never sends iRacing's own car cycle, which takes a car index for a race position", () => {
    sendCarNumberStep("next", readsOf(null, {}));
    sendCarNumberStep("next", readsOf(telemetry({ CamCarIdx: -1 }), {}));
    sendMyCar(readsOf(null, {}));

    expect(camera.cycleCar).not.toHaveBeenCalled();
  });
});

describe("pressFocusSelectCar (#790, #1806)", () => {
  /** An XL, whose bundled profiles include the Car Selector XL. */
  const XL = { deviceId: "dev-1", deviceType: 2 };

  beforeEach(() => {
    vi.mocked(requestProfileSwitch).mockClear();
    _resetSelectIntents();
  });

  it("opens the bundled Car Selector for the device on its first page when the key names none", async () => {
    await pressFocusSelectCar(XL, "  ", makeLogger());

    expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
    expect(requestProfileSwitch).toHaveBeenCalledExactlyOnceWith("dev-1", "iRaceDeck Car Selector XL", 0);
  });

  it("opens the key's own selector grid, resolved for this device", async () => {
    // Suffixed for another device, and the pre-#790 name of the grid: both are the Car Selector on this XL.
    for (const stored of ["iRaceDeck Car Selector SD", "iRaceDeck Race Admin Cars", "iRaceDeck Race Admin Cars Plus"]) {
      vi.mocked(requestProfileSwitch).mockClear();

      await pressFocusSelectCar(XL, stored, makeLogger());

      expect(requestProfileSwitch, stored).toHaveBeenCalledExactlyOnceWith("dev-1", "iRaceDeck Car Selector XL", 0);
    }
  });

  it("opens the Car Selector for a stored profile that is not a selector grid, and says so (#1840)", async () => {
    // Before #1840 the dropdown offered every bundled profile, so a key may
    // store one with no select-car key on it; the stored value is left as it is.
    for (const stored of ["iRaceDeck Replay", "iRaceDeck Default XL", "iRaceDeck Race Admin Per Car SD"]) {
      vi.mocked(requestProfileSwitch).mockClear();
      _resetSelectIntents();
      const logger = { ...makeLogger(), info: vi.fn<LogFn>() };

      await pressFocusSelectCar(XL, stored, logger);

      expect(requestProfileSwitch, stored).toHaveBeenCalledExactlyOnceWith("dev-1", "iRaceDeck Car Selector XL", 0);
      expect(getSelectIntent("dev-1"), stored).toEqual({ action: "focus-camera" });
      expect(logger.info).toHaveBeenCalledWith(
        `Focus car selector: "${stored}" is not a selector grid; opening the Car Selector`,
      );
    }
  });

  it("falls back to the Car Selector when the key's profile has no variant on this device", async () => {
    await pressFocusSelectCar(XL, "Someone's Own Grid", makeLogger());

    expect(requestProfileSwitch).toHaveBeenCalledExactlyOnceWith("dev-1", "iRaceDeck Car Selector XL", 0);
  });

  it("arms no intent and switches nothing on a device with no bundled profiles, and warns", async () => {
    const logger = makeLogger();

    await pressFocusSelectCar({ deviceId: "dev-2", deviceType: 999 }, "", logger);

    expect(getSelectIntent("dev-2")).toBeUndefined();
    expect(requestProfileSwitch).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledOnce();
  });

  it("arms the intent before it asks for the switch, so the grid's first press finds it", async () => {
    let armedAtSwitch: unknown;

    vi.mocked(requestProfileSwitch).mockImplementationOnce(async () => {
      armedAtSwitch = getSelectIntent("dev-1");

      return true;
    });

    await pressFocusSelectCar(XL, "", makeLogger());

    expect(armedAtSwitch).toEqual({ action: "focus-camera" });
  });

  it("sends nothing to iRacing's camera", async () => {
    await pressFocusSelectCar(XL, "", makeLogger());

    for (const send of Object.values(camera)) expect(send).not.toHaveBeenCalled();
  });

  describe("a switch that is not sent (#1840)", () => {
    /** A logger whose info and warn lines a test reads. */
    function recordingLogger(): ILogger & { info: Mock<LogFn>; warn: Mock<LogFn> } {
      return { ...silentLogger, info: vi.fn<LogFn>(), warn: vi.fn<LogFn>() };
    }

    /** Holds the next switch until the test settles it. */
    function holdNextSwitch(): { resolve: (sent: boolean) => void; reject: (error: unknown) => void } {
      let resolve!: (sent: boolean) => void;
      let reject!: (error: unknown) => void;

      vi.mocked(requestProfileSwitch).mockImplementationOnce(
        () =>
          new Promise<boolean>((res, rej) => {
            resolve = res;
            reject = rej;
          }),
      );

      return { resolve: (sent) => resolve(sent), reject: (error) => reject(error) };
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      _resetSelectIntents();
      vi.useRealTimers();
    });

    it("drops the intent and warns when no switch is sent", async () => {
      const logger = recordingLogger();
      vi.mocked(requestProfileSwitch).mockResolvedValueOnce(false);

      await pressFocusSelectCar(XL, "", logger);

      expect(getSelectIntent("dev-1")).toBeUndefined();
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        "Focus car selector not opened: no profile switch for device dev-1",
      );
      expect(logger.info).not.toHaveBeenCalledWith("Focus car selector opened");
      expect(vi.getTimerCount()).toBe(0);
    });

    it("drops the intent and rejects with the same error when the send fails", async () => {
      const error = new Error("socket closed");
      vi.mocked(requestProfileSwitch).mockRejectedValueOnce(error);

      await expect(pressFocusSelectCar(XL, "", recordingLogger())).rejects.toBe(error);

      expect(getSelectIntent("dev-1")).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      ["rejects", (held: ReturnType<typeof holdNextSwitch>) => held.reject(new Error("socket closed"))],
      ["is not sent", (held: ReturnType<typeof holdNextSwitch>) => held.resolve(false)],
    ])("keeps a later press's intent when an earlier press's switch %s", async (_, settle) => {
      const held = holdNextSwitch();
      const pressA = pressFocusSelectCar(XL, "", recordingLogger());

      await pressFocusSelectCar(XL, "", recordingLogger());
      settle(held);
      await pressA.catch(() => undefined);

      expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
      // Still B's own pending arming: it expires on B's schedule.
      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS);
      expect(getSelectIntent("dev-1")).toBeUndefined();
    });

    it.each([
      ["rejects", (held: ReturnType<typeof holdNextSwitch>) => held.reject(new Error("socket closed"))],
      ["is not sent", (held: ReturnType<typeof holdNextSwitch>) => held.resolve(false)],
    ])("keeps an intent the grid already confirmed when the switch %s", async (_, settle) => {
      const held = holdNextSwitch();
      const pressA = pressFocusSelectCar(XL, "", recordingLogger());

      confirmSelectIntent("dev-1");
      settle(held);
      await pressA.catch(() => undefined);

      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS * 2);
      expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
    });

    it("leaves a sent switch's intent pending: set at once, gone after the window unless confirmed", async () => {
      const logger = recordingLogger();

      await pressFocusSelectCar(XL, "", logger);

      expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
      expect(logger.info).toHaveBeenCalledWith("Focus car selector opened");
      expect(logger.warn).not.toHaveBeenCalled();

      vi.advanceTimersByTime(SELECT_INTENT_CONFIRM_MS - 1);
      expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });

      vi.advanceTimersByTime(1);
      expect(getSelectIntent("dev-1")).toBeUndefined();
    });
  });
});
