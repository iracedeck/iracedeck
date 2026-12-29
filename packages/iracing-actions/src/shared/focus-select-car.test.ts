import { requestProfileSwitch } from "@iracedeck/deck-core";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import {
  _resetSelectIntents,
  confirmSelectIntent,
  getSelectIntent,
  SELECT_INTENT_CONFIRM_MS,
} from "./car-select-intent.js";
import { pressFocusSelectCar } from "./focus-select-car.js";

// deck-core as it is, the profile switch a spy: the press resolves its profile
// through the real device-profile rules and the generated `profiles.json`, and
// stops at the switch.
vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  requestProfileSwitch: vi.fn(async () => true),
}));

type LogFn = (message: string) => void;

/** A logger whose warnings a test can count. */
function makeLogger(): ILogger & { warn: Mock<LogFn> } {
  return { ...silentLogger, warn: vi.fn<LogFn>() };
}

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
